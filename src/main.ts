import "./style.css";
import { db, ensureDefaultProfile, ensureDefaultRoom, getMeta, setMeta } from "./db";
import { ensureIdentity, getAppId, saveStoredIdentity } from "./identity";
import { exportBackup, downloadBlob, importBackup } from "./backup";
import { connectRoom, type RoomHandle } from "./p2p";
import type { ChatMessage, Contact, PeerPresence, Profile, RoomRecord } from "./types";

const app = document.querySelector<HTMLDivElement>("#app")!;
const MAX_MSG_LEN = 2000;

let identityKey: unknown = null;
let selfUserId = "";
let profile: Profile;
let currentRoomId = "sala-general";
let roomHandle: RoomHandle | null = null;
let roomHandles = new Map<string, RoomHandle>();
let peers = new Map<string, PeerPresence>();
let peersByRoom = new Map<string, Map<string, PeerPresence>>();
let unreadByRoom = new Map<string, number>();
let messages: ChatMessage[] = [];
let rooms: RoomRecord[] = [];
let contacts: Contact[] = [];
let logs: string[] = [];

let showSettings = false;
let settingsTab: "perfil" | "voz" | "apariencia" | "notificaciones" | "backup" = "perfil";
let showJoinDialog = false;
let mobileNav = false;
let mobileMembers = false;
let profileModalUserId: string | null = null;
let typingUsers = new Map<string, { nombre: string; until: number }>();
let lastTypingSentAt = 0;
let newMsgSeparatorBeforeId: number | null = null;
let joinSeq = 0;
let selfUpdateInProgress = false;
const invitedAt = new Map<string, number>();

const SYSTEM = {
  DEFAULT_ROOM: "sala-general",
  MAX_USERS: 20,
  placaFor: (userId: string) => (userId || "anon0000").slice(0, 8),
} as const;

function normalizeProfile(p: Profile, uid: string): Profile {
  const userId = uid || p.userId;
  return {
    ...p,
    userId,
    nombre: (p.nombre || "Anon").slice(0, 40),
    placa: SYSTEM.placaFor(userId),
    bio: (p.bio || "").slice(0, 280),
    configuracion: {
      ...p.configuracion,
      defaultRoom: SYSTEM.DEFAULT_ROOM,
      maxUsers: SYSTEM.MAX_USERS,
      turnEnabled: !!p.configuracion?.turnEnabled,
      turnUrls: p.configuracion?.turnUrls || "",
      turnUsername: p.configuracion?.turnUsername || "",
      turnCredential: p.configuracion?.turnCredential || "",
      theme: (["dark", "light", "midnight", "contrast", "custom"].includes(p.configuracion?.theme as any) ? p.configuracion?.theme : "dark") as Profile["configuracion"]["theme"],
      fontSize: (["normal", "large", "xlarge"].includes(p.configuracion?.fontSize as any) ? p.configuracion?.fontSize : "normal") as Profile["configuracion"]["fontSize"],
      reduceMotion: !!p.configuracion?.reduceMotion,
      customBgDataUrl: p.configuracion?.customBgDataUrl || undefined,
      customBgOverlay: Math.min(0.85, Math.max(0.2, Number(p.configuracion?.customBgOverlay ?? 0.55))),
    },
  };
}

function applyAppearance() {
  const c = profile?.configuracion;
  const theme = c?.theme || "dark";
  const fontSize = c?.fontSize || "normal";
  const reduceMotion = !!c?.reduceMotion;
  const customBg = c?.customBgDataUrl || "";
  const overlay = Math.min(0.85, Math.max(0.2, Number(c?.customBgOverlay ?? 0.55)));
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.fontSize = fontSize === "large" ? "17px" : fontSize === "xlarge" ? "19px" : "16px";
  document.documentElement.classList.toggle("reduce-motion", reduceMotion);
  document.documentElement.style.setProperty("--app-bg-image", customBg ? `url("${customBg}")` : "none");
  document.documentElement.style.setProperty("--app-bg-overlay", String(overlay));
}

function log(msg: string) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  logs = [line, ...logs].slice(0, 60);
  console.log(line);
}

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function slugRoom(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function hasRealName(name?: string): boolean {
  const value = String(name || "").trim();
  return !!value && value.toLowerCase() !== "anon";
}

function pickName(...names: (string | undefined)[]): string {
  return names.find((name) => hasRealName(name)) || "Anon";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isDmRoom(salaId: string): boolean {
  return rooms.find((room) => room.salaId === salaId)?.kind === "dm";
}

function dmRoomId(placaA: string, placaB: string): string {
  const a = slugRoom(placaA || "anon").slice(0, 12) || "anon";
  const b = slugRoom(placaB || "anon").slice(0, 12) || "anon";
  const [first, second] = [a, b].sort();
  return `md-${first}-${second}`.slice(0, 70);
}

function updateUnreadBadges() {
  document.querySelectorAll<HTMLElement>("[data-unread-room]").forEach((el) => {
    const salaId = el.getAttribute("data-unread-room") || "";
    const count = unreadByRoom.get(salaId) || 0;
    el.textContent = count > 99 ? "99+" : count > 0 ? String(count) : "";
    el.classList.toggle("has-unread", count > 0);
  });
}

function updateUnreadTitle() {
  const total = Array.from(unreadByRoom.values()).reduce((sum, count) => sum + count, 0);
  document.title = total > 0 ? `(${total}) Kuraizu` : "Kuraizu";
}

function showToast(title: string, body: string, salaId: string) {
  if (document.hidden) return;
  document.querySelectorAll(".kz-toast").forEach((el) => el.remove());
  const el = document.createElement("button");
  el.type = "button";
  el.className = "kz-toast";
  const strong = document.createElement("strong");
  strong.textContent = title;
  const span = document.createElement("span");
  span.textContent = body.slice(0, 140);
  el.append(strong, span);
  el.addEventListener("click", () => {
    el.remove();
    void joinSala(salaId);
  });
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

function browserNotify(title: string, body: string, salaId: string) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const notification = new Notification(title, {
      body: body.slice(0, 160),
      icon: "/kuraizu.jpeg",
      tag: `kuraizu-${salaId}`,
    });
    notification.onclick = () => {
      window.focus();
      void joinSala(salaId);
      notification.close();
    };
  } catch {
    // Some mobile browsers expose Notification but do not allow direct construction.
  }
}

function isMentioned(text: string): boolean {
  const aliases = [profile.placa, profile.nombre].filter((alias) => hasRealName(alias));
  const lower = text.toLowerCase();
  return aliases.some((alias) => {
    const needle = `@${alias.toLowerCase()}`;
    let index = lower.indexOf(needle);
    while (index !== -1) {
      const after = lower[index + needle.length] || "";
      if (!/[a-z0-9_-]/i.test(after)) return true;
      index = lower.indexOf(needle, index + 1);
    }
    return false;
  });
}

function nextOverflowRoom(salaId: string): string {
  const m = salaId.match(/^(.*)-(\d+)$/);
  if (m) {
    const base = m[1] || "sala";
    const n = Number(m[2]);
    if (Number.isFinite(n) && n >= 2) return `${base}-${n + 1}`;
  }
  return `${salaId}-2`;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] ?? "?";
  const b = parts.length > 1 ? parts[parts.length - 1][0] : parts[0]?.[1] ?? "";
  return (a + b).toUpperCase().slice(0, 2);
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function fmtDate(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" }) + " " + fmtTime(ts);
}

function fmtMessageDate(ts: number): string {
  if (window.matchMedia("(max-width: 760px)").matches) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return fmtTime(ts);
    return d.toLocaleDateString([], { day: "2-digit", month: "2-digit" }) + " " + fmtTime(ts);
  }
  return fmtDate(ts);
}

async function refreshRooms() {
  rooms = (await db.salas.toArray()).sort((a, b) => {
    if (a.salaId === SYSTEM.DEFAULT_ROOM) return -1;
    if (b.salaId === SYSTEM.DEFAULT_ROOM) return 1;
    const createdA = a.createdAt ?? a.lastJoinedAt ?? 0;
    const createdB = b.createdAt ?? b.lastJoinedAt ?? 0;
    return createdA - createdB || a.salaId.localeCompare(b.salaId);
  });
}
async function refreshContacts() { contacts = (await db.contactos.toArray()).sort((a, b) => b.ultimaVezVisto - a.ultimaVezVisto); }
async function loadMessages(salaId: string) {
  const rows = await db.mensajes.where("salaId").equals(salaId).sortBy("timestamp");
  messages = rows.slice(-200);
}

function avatarHTML(src: string | undefined, name: string, cls = ""): string {
  if (src) return `<div class="avatar ${cls}"><img src="${esc(src)}" alt="${esc(name)}" /></div>`;
  return `<div class="avatar ${cls}">${esc(initials(name))}</div>`;
}

function gearIcon() {
  return `<svg viewBox="0 0 24 24"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg>`;
}
function usersIcon() {
  return `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M14.5 8a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm-5 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm0 2c-2.33 0-7 1.17-7 3.5V16h14v-2.5c0-2.33-4.67-3.5-7-3.5zm5 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V16h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>`;
}
function menuIcon() {
  return `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z"/></svg>`;
}

function getProfileView(userId: string) {
  if (userId === selfUserId || userId === profile.userId) {
    return { userId: selfUserId || profile.userId, nombre: profile.nombre, placa: profile.placa, avatarDataUrl: profile.avatarDataUrl, bannerDataUrl: profile.bannerDataUrl, bio: profile.bio, online: !!roomHandle };
  }
  const p = Array.from(peers.values()).find((x) => x.userId === userId);
  const c = contacts.find((x) => x.userId === userId);
  if (p) {
    return {
      userId: p.userId,
      nombre: pickName(p.nombre, c?.nombre),
      placa: p.placa || c?.placa || p.userId.slice(0, 8),
      avatarDataUrl: p.avatarDataUrl || c?.avatarDataUrl,
      bannerDataUrl: p.bannerDataUrl || c?.bannerDataUrl,
      bio: p.bio || c?.bio || "",
      online: true,
    };
  }
  if (c) {
    return { userId: c.userId, nombre: pickName(c.nombre), placa: c.placa, avatarDataUrl: c.avatarDataUrl, bannerDataUrl: c.bannerDataUrl, bio: c.bio || "", online: false };
  }
  return null;
}

function renderProfileModal(): string {
  if (!profileModalUserId) return "";
  const u = getProfileView(profileModalUserId);
  if (!u) { profileModalUserId = null; return ""; }
  const isSelf = u.userId === (selfUserId || profile.userId);
  const bannerStyle = u.bannerDataUrl ? `style="background-image:url('${esc(u.bannerDataUrl)}');background-size:cover;background-position:center;"` : "";
  return `
  <div class="modal-overlay" data-action="close-profile">
    <article class="profile-card" onclick="event.stopPropagation()">
      <div class="profile-banner" ${bannerStyle}></div>
      <div class="profile-body">
        <div class="profile-avatar">${avatarHTML(u.avatarDataUrl, u.nombre, "xl")}</div>
        <div class="profile-actions">
          ${isSelf
            ? `<button class="btn btn-primary" data-action="settings" data-from-profile="1">Editar perfil</button>`
            : `<button class="btn btn-primary" data-action="dm" data-user-id="${esc(u.userId)}">Mensaje directo</button><button class="btn btn-secondary" data-action="copy-placa" data-placa="${esc(u.placa)}">Copiar placa</button>`}
          <button class="icon-btn" data-action="close-profile" title="Cerrar" style="font-size:18px">✕</button>
        </div>
        <h2 class="profile-name">${esc(u.nombre)} <span>#${esc(u.placa)}</span></h2>
        <div class="profile-status">${u.online ? '<span style="color:var(--green)">● En línea</span>' : '<span style="color:var(--text-muted)">○ Desconectado</span>'}</div>
        <div class="divider"></div>
        <section class="field" style="margin-bottom:0">
          <label>Sobre mí</label>
          <div style="color:var(--text-normal);white-space:pre-wrap;word-break:break-word">${esc(u.bio || "Este usuario no ha escrito una bio.")}</div>
        </section>
        <div class="divider"></div>
        <section class="field" style="margin-bottom:0">
          <label>Identificador</label>
          <div><code style="background:var(--bg-tertiary);padding:2px 6px;border-radius:4px">#${esc(u.placa)}</code> <small class="muted">asignado por el sistema</small></div>
        </section>
      </div>
    </article>
  </div>`;
}

function renderTypingIndicator(): string {
  const now = Date.now();
  const active = Array.from(typingUsers.values()).filter((t) => t.until > now);
  if (active.length === 0) return "";
  const names = active.slice(0, 2).map((t) => esc(t.nombre));
  const text = names.length === 1 ? `${names[0]} está escribiendo...` : `${names.join(", ")} están escribiendo...`;
  return `<div class="typing-indicator">${text}</div>`;
}

function render() {
  const peerList = Array.from(peers.values());
  const onlineIds = new Set(peerList.map((p) => p.userId));
  const offlineContacts = contacts.filter((c) => c.userId !== selfUserId && !onlineIds.has(c.userId));
  const currentRoom = rooms.find((r) => r.salaId === currentRoomId);

  const oldInput = document.querySelector<HTMLInputElement>("#msgInput");
  const inputValue = oldInput?.value ?? "";
  const inputFocused = !!oldInput && document.activeElement === oldInput;
  const inputSelectionStart = oldInput?.selectionStart ?? null;
  const inputSelectionEnd = oldInput?.selectionEnd ?? null;
  const oldMessages = document.querySelector<HTMLElement>("#messages");
  const wasNearBottom = !oldMessages || oldMessages.scrollHeight - oldMessages.scrollTop - oldMessages.clientHeight < 100;

  const roomBadge = (salaId: string) => {
    const count = unreadByRoom.get(salaId) || 0;
    return `<span class="guild-badge" data-unread-room="${esc(salaId)}">${count > 99 ? "99+" : count > 0 ? String(count) : ""}</span>`;
  };

  app.innerHTML = `
  <div class="layout">
    <nav class="guilds ${mobileNav ? "open" : ""}" aria-label="Salas">
      <button class="guild home ${currentRoomId ? "" : "active"}" data-action="home" title="Inicio">
        <img src="/kuraizu.jpeg" alt="Kuraizu" class="guild-logo" />
        <span class="tooltip">Kuraizu</span>
      </button>
      <div class="guild-sep"></div>
      ${rooms.map((r) => `
        <button class="guild ${r.salaId === currentRoomId ? "active" : ""} ${r.kind === "dm" ? "dm" : ""}" data-room="${esc(r.salaId)}" title="${esc(r.nombre || r.salaId)}">
          ${r.kind === "dm" ? "@" : esc(initials(r.nombre || r.salaId))}
          ${roomBadge(r.salaId)}
          <span class="tooltip">${esc(r.nombre || r.salaId)}</span>
        </button>`).join("")}
      <button class="guild add" data-action="join-dialog" title="Crear o unirse a una sala">+<span class="tooltip">Añadir una sala</span></button>
    </nav>

    <aside class="sidebar ${mobileNav ? "open" : ""}">
      <div class="sidebar-header" data-action="room-menu">
        <span>${esc(currentRoom?.nombre || currentRoomId)}</span>
        <span class="sidebar-header-actions">
          <span style="color:var(--text-muted)">⌄</span>
          <button class="icon-btn mobile-toggle" data-action="close-mobile" title="Cerrar menú" aria-label="Cerrar menú">✕</button>
        </span>
      </div>
      <div class="sidebar-scroll">
        <div class="section-label"><span>Canales de texto</span></div>
        ${rooms.map((r) => {
          const count = unreadByRoom.get(r.salaId) || 0;
          return `
          <div class="channel ${r.salaId === currentRoomId ? "active" : ""} ${r.kind === "dm" ? "dm" : ""}" data-room="${esc(r.salaId)}" role="button" tabindex="0">
            <span class="hash">${r.kind === "dm" ? "@" : "#"}</span>
            <span class="name">${esc(r.nombre || r.salaId)}</span>
            <span class="unread-badge" data-unread-room="${esc(r.salaId)}">${count > 99 ? "99+" : count > 0 ? String(count) : ""}</span>
            ${r.salaId !== SYSTEM.DEFAULT_ROOM ? `<button class="channel-del" data-delete-room="${esc(r.salaId)}" title="Eliminar sala">✕</button>` : ""}
          </div>`;
        }).join("")}
        <div class="section-label"><span>Información</span></div>
        <div style="padding:8px;color:var(--text-muted);font-size:13px;line-height:1.5">
          <div>Sala P2P: <span style="color:var(--text-normal)">${esc(currentRoomId)}</span></div>
          <div>Límite: ${currentRoom?.maxUsers || profile.configuracion.maxUsers} personas</div>
          <div>Conectados: ${peerList.length + (roomHandle ? 1 : 0)}</div>
          <div style="margin-top:8px;color:var(--text-dim)">${currentRoom?.kind === "dm" ? "Los mensajes directos solo se entregan cuando ambos están conectados." : "Los mensajes solo llegan a pares en línea. El historial queda en este dispositivo."}</div>
        </div>
      </div>
      <div class="user-panel">
        <button class="avatar-btn" data-profile-id="${esc(selfUserId || profile.userId)}">${avatarHTML(profile.avatarDataUrl, profile.nombre)}</button>
        <button class="user-info" data-profile-id="${esc(selfUserId || profile.userId)}" style="background:none;border:none;padding:0;text-align:left;cursor:pointer">
          <div class="name">${esc(profile.nombre)}</div>
          <div class="tag">#${esc(profile.placa)}</div>
        </button>
        <button class="icon-btn" data-action="settings" title="Ajustes de usuario">${gearIcon()}</button>
      </div>
    </aside>

    <main class="main">
      <header class="chat-header">
        <button class="icon-btn mobile-toggle" data-action="mobile-nav" title="Menú">${menuIcon()}</button>
        <span class="hash">${currentRoom?.kind === "dm" ? "@" : "#"}</span>
        <span class="title">${esc(currentRoom?.nombre || currentRoomId)}</span>
        <div class="divider"></div>
        <span class="topic">${currentRoom?.kind === "dm" ? "Mensaje directo" : "Sala P2P descentralizada"} · ${roomHandle ? "conectado" : "desconectado"}</span>
        <div class="actions">
          <button class="icon-btn" data-action="copy-room" title="Copiar ID/enlace de sala">⎘</button>
          <button class="icon-btn mobile-toggle ${mobileMembers ? "active" : ""}" data-action="mobile-members" title="Miembros">${usersIcon()}</button>
          <button class="icon-btn" data-action="settings" title="Ajustes">${gearIcon()}</button>
        </div>
      </header>

      <div class="messages" id="messages">
        ${messages.length === 0 ? `
          <div class="empty-state">
            <h2>Bienvenido a ${currentRoom?.kind === "dm" ? "@" : "#"}${esc(currentRoom?.nombre || currentRoomId)}</h2>
            <p>${currentRoom?.kind === "dm" ? "Este es el inicio de tu conversación directa. Solo se entrega cuando ambos están conectados." : `Este es el inicio de la sala <strong>#${esc(currentRoomId)}</strong>. Los mensajes se comparten por P2P con quienes estén conectados ahora.`}</p>
          </div>` : messages.map((m) => {
            const sep = newMsgSeparatorBeforeId && m.id === newMsgSeparatorBeforeId ? `<div class="msg-sep"><span>Nuevos mensajes</span></div>` : "";
            return sep + renderMsg(m);
          }).join("")}
      </div>

      <div class="composer">
        ${renderTypingIndicator()}
        <div class="composer-inner">
          <button class="attach" data-action="join-dialog" title="Crear/unirse a sala">+</button>
          <input id="msgInput" maxlength="${MAX_MSG_LEN}" placeholder="Enviar mensaje a ${currentRoom?.kind === "dm" ? "@" : "#"}${esc(currentRoom?.nombre || currentRoomId)}" ${roomHandle ? "" : "disabled"} autocomplete="off" />
          <div class="composer-actions">
            <button data-action="send" title="Enviar">➤</button>
          </div>
        </div>
        <div class="composer-hint">${roomHandle ? "Enter para enviar. Los mensajes se guardan localmente." : "Únete a una sala para enviar mensajes."}</div>
      </div>
    </main>

    <aside class="members ${mobileMembers ? "open" : ""}">
      <div class="members-header">En línea — ${peerList.length + (roomHandle ? 1 : 0)}<button class="icon-btn mobile-toggle" data-action="close-mobile" title="Cerrar miembros" aria-label="Cerrar miembros">✕</button></div>
      <div class="members-list">
        <button class="member online" data-profile-id="${esc(selfUserId || profile.userId)}">
          <div class="status-dot">${avatarHTML(profile.avatarDataUrl, profile.nombre)}</div>
          <div style="min-width:0;text-align:left"><div class="name">${esc(profile.nombre)}</div><div class="sub">tú · #${esc(profile.placa)}</div></div>
        </button>
        ${peerList.map((p) => `
        <button class="member online" data-profile-id="${esc(p.userId)}">
          <div class="status-dot">${avatarHTML(p.avatarDataUrl, p.nombre)}</div>
          <div style="min-width:0;text-align:left"><div class="name">${esc(p.nombre)}</div><div class="sub">#${esc(p.placa)}</div></div>
        </button>`).join("")}
        ${offlineContacts.length ? `<div class="members-header" style="padding-top:16px">Desconectados — ${offlineContacts.length}</div>` : ""}
        ${offlineContacts.slice(0, 30).map((c) => `
        <button class="member offline" data-profile-id="${esc(c.userId)}">
          <div class="status-dot">${avatarHTML(c.avatarDataUrl, c.nombre)}</div>
          <div style="min-width:0;text-align:left"><div class="name">${esc(c.nombre)}</div><div class="sub">#${esc(c.placa)}</div></div>
        </button>`).join("")}
      </div>
    </aside>
  </div>
  <div class="mobile-overlay ${mobileNav || mobileMembers ? "open" : ""}" data-action="close-mobile"></div>
  ${showSettings ? renderSettings() : ""}
  ${showJoinDialog ? renderJoinDialog() : ""}
  ${renderProfileModal()}
  `;

  bindEvents();

  const newInput = document.querySelector<HTMLInputElement>("#msgInput");
  if (newInput) {
    if (inputValue) newInput.value = inputValue;
    if (inputFocused) {
      newInput.focus();
      if (inputSelectionStart !== null && inputSelectionEnd !== null) {
        try { newInput.setSelectionRange(inputSelectionStart, inputSelectionEnd); } catch { /* ignore */ }
      }
    }
  }
  if (wasNearBottom) scrollMessagesToBottom();
}

function formatMsgContent(text: string): string {
  const aliases = new Map<string, { userId: string; alias: string }>();
  const addAliases = (userId: string, ...names: (string | undefined)[]) => {
    if (!userId) return;
    for (const name of names) {
      const alias = String(name || "").trim();
      if (alias.length < 2 || !hasRealName(alias)) continue;
      const key = alias.toLowerCase();
      if (!aliases.has(key)) aliases.set(key, { userId, alias });
    }
  };

  addAliases(selfUserId || profile.userId, profile.placa, profile.nombre);
  for (const peer of peers.values()) addAliases(peer.userId, peer.placa, peer.nombre);
  for (const contact of contacts) addAliases(contact.userId, contact.placa, contact.nombre);

  const ordered = Array.from(aliases.values()).sort((a, b) => b.alias.length - a.alias.length);
  if (ordered.length === 0) return esc(text);

  const pattern = new RegExp(`(^|[\\s(])@(${ordered.map((item) => escapeRegExp(item.alias)).join("|")})(?![\\w-])`, "gi");
  let output = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const prefix = match[1] || "";
    const alias = match[2];
    const atIndex = match.index + prefix.length;
    output += esc(text.slice(lastIndex, atIndex));
    const entry = aliases.get(alias.toLowerCase());
    output += `<span class="mention"${entry ? ` data-profile-id="${esc(entry.userId)}"` : ""}>@${esc(alias)}</span>`;
    lastIndex = atIndex + 1 + alias.length;
    pattern.lastIndex = lastIndex;
  }
  output += esc(text.slice(lastIndex));
  return output;
}

function renderMsg(m: ChatMessage): string {
  if (m.tipo === "sistema") return `<div class="msg-system">${esc(m.contenido)} · ${fmtTime(m.timestamp)}</div>`;
  const mine = m.autorId === selfUserId || m.autorId === profile.userId;
  const uid = mine ? (selfUserId || profile.userId) : m.autorId;
  const peer = !mine ? Array.from(peers.values()).find((p) => p.userId === uid) : undefined;
  const contact = !mine ? contacts.find((c) => c.userId === uid) : undefined;
  const name = mine ? profile.nombre : pickName(peer?.nombre, contact?.nombre, m.autorNombre);
  const av = mine ? profile.avatarDataUrl : (peer?.avatarDataUrl || contact?.avatarDataUrl);
  return `
    <div class="msg-group">
      <button class="avatar-btn" data-profile-id="${esc(uid)}">${avatarHTML(av, name)}</button>
      <div class="msg-body">
        <div class="msg-head">
          <button class="msg-author" data-profile-id="${esc(uid)}" style="${mine ? "color:#c9cdfb" : ""}">${esc(name)}</button>
          <span class="msg-time">${fmtMessageDate(m.timestamp)}</span>
        </div>
        <div class="msg-content">${formatMsgContent(m.contenido)}</div>
      </div>
    </div>`;
}

function renderSettings(): string {
  return `
  <div class="modal-overlay" data-action="settings-bg">
    <div class="modal" onclick="event.stopPropagation()">
      <nav class="settings-nav">
        <div class="settings-nav-inner">
          <h3>Ajustes de usuario</h3>
          <button class="settings-nav-item ${settingsTab === "perfil" ? "active" : ""}" data-settings="perfil">Mi cuenta</button>
          <button class="settings-nav-item ${settingsTab === "voz" ? "active" : ""}" data-settings="voz">Voz y red</button>
          <button class="settings-nav-item ${settingsTab === "apariencia" ? "active" : ""}" data-settings="apariencia">Apariencia</button>
          <button class="settings-nav-item ${settingsTab === "notificaciones" ? "active" : ""}" data-settings="notificaciones">Notificaciones</button>
          <button class="settings-nav-item ${settingsTab === "backup" ? "active" : ""}" data-settings="backup">Datos y backup</button>
          <div class="divider"></div>
          <button class="settings-nav-item danger" data-action="close-settings">Cerrar</button>
        </div>
      </nav>
      <div class="settings-content">
        <button class="settings-close" data-action="close-settings"><div class="x">✕</div><span>ESC</span></button>
        ${settingsTab === "perfil" ? renderSettingsPerfil() : settingsTab === "voz" ? renderSettingsVoz() : settingsTab === "apariencia" ? renderSettingsApariencia() : settingsTab === "notificaciones" ? renderSettingsNotificaciones() : renderSettingsBackup()}
      </div>
    </div>
  </div>`;
}

function renderSettingsPerfil(): string {
  const bannerStyle = profile.bannerDataUrl
    ? `style="background-image:url('${esc(profile.bannerDataUrl)}');background-size:cover;background-position:center;"`
    : "";
  return `
    <h2>Mi cuenta</h2>
    <div class="settings-card">
      <div class="settings-card-banner" ${bannerStyle}></div>
      <div class="settings-card-body">
        ${avatarHTML(profile.avatarDataUrl, profile.nombre, "xl")}
        <div class="card-name">${esc(profile.nombre)} <span style="color:var(--text-muted);font-size:16px">#${esc(profile.placa)}</span></div>
      </div>
    </div>
    <div class="field"><label>Nombre visible</label><input id="set-nombre" maxlength="40" value="${esc(profile.nombre)}" /></div>
    <div class="field"><label>Placa / identificador</label><input value="${esc(profile.placa)}" disabled /><div class="hint">Identificador asignado por el sistema. No es modificable.</div></div>
    <div class="field"><label>Bio</label><textarea id="set-bio" rows="3" maxlength="280">${esc(profile.bio)}</textarea></div>
    <div class="field"><label>Avatar</label><input id="set-avatar" type="file" accept="image/*" /><div class="hint">Se comprime automáticamente para ahorrar espacio local.</div></div>
    <div class="field"><label>Banner del perfil</label><input id="set-banner" type="file" accept="image/*" /><div class="hint">Se comprime automáticamente antes de guardar.</div></div>
    <div class="btn-row"><button class="btn btn-primary" id="saveProfileBtn">Guardar cambios</button></div>
    <div class="divider"></div>
    <div class="notice notice-info"><strong>ID de usuario:</strong> <code style="font-size:12px">${esc(selfUserId || profile.userId)}</code><br><strong>Sala por defecto:</strong> ${esc(profile.configuracion.defaultRoom)} · <strong>Límite de sala:</strong> ${profile.configuracion.maxUsers} (definido por el sistema)<br><small>La identidad criptográfica se incluye en el backup.</small></div>
  `;
}

function renderSettingsVoz(): string {
  const c = profile.configuracion;
  return `
    <h2>Voz y red</h2>
    <div class="notice notice-info">
      <strong>¿Qué es TURN?</strong> Es un servidor de retransmisión que ayuda cuando dos dispositivos no pueden conectarse directo por P2P (redes distintas, NAT estricto, datos móviles, Wi‑Fi corporativo).<br><br>
      <strong>¿Cuándo hace falta?</strong> Si tú y otro usuario están en la misma sala, ambos online, pero no se ven o no llegan mensajes.<br><br>
      <strong>¿Es obligatorio?</strong> No. Es opcional: actívalo solo si lo necesitas.<br><br>
      <strong>¿Cómo conseguir uno?</strong> Puedes usar tu propio Coturn, Metered, Cloudflare u otro proveedor. Cada usuario puede configurar el suyo en esta pantalla. Para proyectos pequeños de solo texto, el consumo suele ser bajo; aun así, no compartas credenciales públicas en un frontend si no quieres que las abusen.
    </div>
    <div class="field">
      <label><input id="set-turnEnabled" type="checkbox" ${c.turnEnabled ? "checked" : ""} style="width:auto;margin-right:8px;vertical-align:middle" />Habilitar TURN</label>
    </div>
    <div class="field"><label>TURN URLs</label><textarea id="set-turnUrls" rows="3" placeholder="turn:global.relay.metered.ca:80&#10;turn:global.relay.metered.ca:443?transport=tcp&#10;turns:global.relay.metered.ca:443?transport=tcp">${esc(c.turnUrls)}</textarea><div class="hint">Una URL por línea o separadas por comas. Ejemplos: Metered, Cloudflare, o tu Coturn.</div></div>
    <div class="field"><label>TURN Username</label><input id="set-turnUsername" value="${esc(c.turnUsername)}" autocomplete="off" /></div>
    <div class="field"><label>TURN Credential</label><input id="set-turnCredential" type="password" value="${esc(c.turnCredential)}" autocomplete="off" /><div class="hint">Se guarda localmente en tu navegador y en el backup exportado. No lo compartas.</div></div>
    <div class="btn-row"><button class="btn btn-primary" id="saveProfileBtn">Guardar cambios</button></div>
  `;
}

function renderSettingsApariencia(): string {
  const c = profile.configuracion;
  const themeOpt = (val: string, label: string, desc: string) => `
    <label class="theme-opt ${c.theme === val ? "active" : ""}">
      <input type="radio" name="theme" value="${val}" ${c.theme === val ? "checked" : ""} style="width:auto;margin-right:10px" />
      <div><div><strong>${label}</strong></div><div class="hint" style="margin:2px 0 0">${desc}</div></div>
    </label>`;
  return `
    <h2>Apariencia</h2>
    <div class="notice notice-info">Elige un tema predefinido. Los cambios se aplican al guardar.</div>
    <div class="field">
      <label>Tema</label>
      <div class="theme-list">
        ${themeOpt("dark", "Oscuro", "Estilo Discord oscuro, por defecto.")}
        ${themeOpt("light", "Claro", "Fondo claro para entornos iluminados.")}
        ${themeOpt("midnight", "Medianoche", "Azulado oscuro, menor contraste que oscuro.")}
        ${themeOpt("contrast", "Alto contraste", "Máxima legibilidad, bordes y texto más marcados.")}
        ${themeOpt("custom", "Personalizado", "Usa una imagen de fondo con capa oscura para mantener legibilidad.")}
      </div>
    </div>
    <div class="field">
      <label>Imagen de fondo (tema Personalizado)</label>
      <input id="set-customBg" type="file" accept="image/*" />
      <div class="hint">Se guarda localmente. Se recomienda imagen grande; se aplicará con capa semitransparente para no afectar la lectura.</div>
      ${c.customBgDataUrl ? `<div class="btn-row" style="margin-top:8px"><button class="btn btn-secondary" id="clearCustomBgBtn">Quitar imagen de fondo</button></div>` : ""}
    </div>
    <div class="field">
      <label>Oscurecer fondo personalizado: ${Math.round(c.customBgOverlay * 100)}%</label>
      <input id="set-customBgOverlay" type="range" min="20" max="85" value="${Math.round(c.customBgOverlay * 100)}" />
      <div class="hint">Más alto = más legible el texto sobre la imagen.</div>
    </div>
    <div class="divider"></div>
    <div class="field">
      <label>Tamaño de texto</label>
      <select id="set-fontSize">
        <option value="normal" ${c.fontSize === "normal" ? "selected" : ""}>Normal</option>
        <option value="large" ${c.fontSize === "large" ? "selected" : ""}>Grande</option>
        <option value="xlarge" ${c.fontSize === "xlarge" ? "selected" : ""}>Muy grande</option>
      </select>
      <div class="hint">Accesibilidad: aumenta el tamaño base de la interfaz.</div>
    </div>
    <div class="field">
      <label><input id="set-reduceMotion" type="checkbox" ${c.reduceMotion ? "checked" : ""} style="width:auto;margin-right:8px;vertical-align:middle" />Reducir movimiento</label>
      <div class="hint">Accesibilidad: minimiza animaciones/transiciones.</div>
    </div>
    <div class="btn-row"><button class="btn btn-primary" id="saveProfileBtn">Guardar cambios</button></div>
  `;
}

function renderSettingsNotificaciones(): string {
  const supported = "Notification" in window;
  const permission = supported ? Notification.permission : "unsupported";
  const status = permission === "granted"
    ? "Activadas"
    : permission === "denied"
      ? "Bloqueadas por el navegador"
      : permission === "default"
        ? "Sin decidir"
        : "No compatibles";
  return `
    <h2>Notificaciones</h2>
    <div class="notice notice-info">
      Kuraizu solo te avisa cuando te mencionan con <code>@${esc(profile.placa)}</code> o <code>@${esc(profile.nombre)}</code>, o cuando recibes un <strong>mensaje directo</strong>. No envía notificaciones por mensajes normales de sala.
    </div>
    <div class="field">
      <label>Estado</label>
      <div>${status}</div>
      <div class="hint">Las notificaciones aparecen cuando la pestaña está en segundo plano o cuando el mensaje llega a otra sala.</div>
    </div>
    <div class="btn-row">
      ${supported && permission !== "granted" ? `<button class="btn btn-primary" id="enableNotificationsBtn">Activar notificaciones</button>` : ""}
      ${supported && permission === "granted" ? `<button class="btn btn-secondary" id="testNotificationBtn">Enviar prueba</button>` : ""}
    </div>
    ${!supported ? `<div class="notice notice-warning">Tu navegador no soporta notificaciones del sistema. Aun así verás los avisos dentro de Kuraizu cuando estés en otra sala.</div>` : ""}
    <div class="divider"></div>
    <div class="field">
      <label>Cómo mencionar</label>
      <div class="hint">Escribe <code>@${esc(profile.placa)}</code> o <code>@${esc(profile.nombre)}</code> en un mensaje. Las menciones se resaltan y, si la pestaña está en segundo plano, disparan una notificación.</div>
    </div>
  `;
}

function renderSettingsBackup(): string {
  return `
    <h2>Datos y backup</h2>
    <div class="notice notice-danger"><strong>Advertencia:</strong> el archivo exportado contiene tu <strong>clave de identidad</strong> y tus datos locales. No lo compartas con nadie. Quien tenga ese archivo puede hacerse pasar por ti.</div>
    <div class="notice notice-warning">Si borras los datos del navegador y no tienes backup, pierdes tu identidad, perfil, historial y contactos locales. No hay recuperación central.</div>
    <div class="field">
      <label>Exportar</label>
      <div class="hint">Descarga un JSON con identidad + IndexedDB.</div>
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-primary" id="exportBtn">Exportar backup JSON</button></div>
    </div>
    <div class="divider"></div>
    <div class="field">
      <label>Importar</label>
      <div class="hint">Restaura identidad y datos desde un backup. Reemplaza los datos locales actuales y recarga la página.</div>
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-danger" id="importBtn">Importar backup JSON</button></div>
      <input id="importFile" type="file" accept="application/json,.json" style="display:none" />
    </div>
    <div class="divider"></div>
    <div class="field">
      <label>Estado local</label>
      <div class="hint">Usuario: ${esc(selfUserId)}<br>Salas guardadas: ${rooms.length}<br>Contactos: ${contacts.length}<br>Mensajes en sala actual: ${messages.length}<br>appId: ${esc(getAppId())}</div>
    </div>
    <div class="divider"></div>
    <div class="field">
      <label>Log</label>
      <div style="background:var(--bg-tertiary);border-radius:8px;padding:12px;font-family:monospace;font-size:12px;color:var(--text-muted);max-height:180px;overflow:auto;white-space:pre-wrap">${esc(logs.join("\n") || "Sin eventos.")}</div>
    </div>
  `;
}

function renderJoinDialog(): string {
  return `
  <div class="dialog-overlay" data-action="close-join">
    <div class="dialog" onclick="event.stopPropagation()">
      <h2>Crea o únete a una sala</h2>
      <p>Las salas son espacios P2P. Si la sala ya tiene pares conectados, te unirás a ellos; si no, la crearás efectivamente al entrar.</p>
      <div class="field"><label>Nombre o ID de sala</label><input id="joinRoomInput" maxlength="40" value="${esc(currentRoomId)}" placeholder="ej. sala-general" /></div>
      <div class="notice notice-info" style="margin:0">El límite de personas lo define el sistema.</div>
      <div class="dialog-actions">
        <button class="btn btn-secondary" data-action="close-join">Cancelar</button>
        <button class="btn btn-primary" id="confirmJoin">Entrar</button>
      </div>
    </div>
  </div>`;
}

function scrollMessagesToBottom() {
  const el = document.querySelector<HTMLElement>("#messages");
  if (el) el.scrollTop = el.scrollHeight;
}

function bindEvents() {
  // guilds/rooms
  document.querySelectorAll<HTMLElement>("[data-room]").forEach((btn) => {
    btn.addEventListener("click", () => { const id = btn.getAttribute("data-room"); if (id) { mobileNav=false; mobileMembers=false; void joinSala(id); } });
    btn.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      const id = btn.getAttribute("data-room");
      if (id) { mobileNav = false; mobileMembers = false; void joinSala(id); }
    });
  });
  document.querySelectorAll<HTMLElement>('[data-action="home"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      mobileNav = false;
      mobileMembers = false;
      void joinSala(SYSTEM.DEFAULT_ROOM);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-delete-room]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = btn.getAttribute("data-delete-room");
      if (id) void deleteRoom(id);
    });
  });
  document.querySelectorAll<HTMLElement>('[data-action="join-dialog"]').forEach((btn) => btn.addEventListener("click", () => { showJoinDialog = true; render(); setTimeout(()=>document.querySelector<HTMLInputElement>('#joinRoomInput')?.focus(),0); }));
  document.querySelectorAll<HTMLElement>('[data-action="close-join"]').forEach((btn) => btn.addEventListener("click", (e) => { if (e.target === e.currentTarget) { showJoinDialog = false; render(); } }));
  document.querySelector<HTMLButtonElement>("#confirmJoin")?.addEventListener("click", () => {
    const raw = document.querySelector<HTMLInputElement>("#joinRoomInput")?.value || currentRoomId;
    showJoinDialog = false;
    mobileNav = false; mobileMembers = false;
    void joinSala(raw);
  });

  // settings
  document.querySelectorAll<HTMLElement>('[data-action="settings"]').forEach((btn) => btn.addEventListener("click", () => { showSettings = true; settingsTab = "perfil"; profileModalUserId = null; render(); }));
  document.querySelectorAll<HTMLElement>('[data-action="close-settings"]').forEach((btn) => btn.addEventListener("click", () => { showSettings = false; render(); }));
  document.querySelector<HTMLElement>('[data-action="settings-bg"]')?.addEventListener("click", (e) => { if (e.target === e.currentTarget) { showSettings = false; render(); } });
  document.querySelectorAll<HTMLElement>("[data-settings]").forEach((btn) => btn.addEventListener("click", () => { settingsTab = (btn.getAttribute("data-settings") as any) || "perfil"; render(); }));

  // mobile
  document.querySelectorAll<HTMLElement>('[data-action="mobile-nav"]').forEach((b)=>b.addEventListener("click",()=>{ mobileNav=!mobileNav; mobileMembers=false; render(); }));
  document.querySelectorAll<HTMLElement>('[data-action="mobile-members"]').forEach((b)=>b.addEventListener("click",()=>{ mobileMembers=!mobileMembers; mobileNav=false; render(); }));
  document.querySelectorAll<HTMLElement>('[data-action="close-mobile"]').forEach((b)=>b.addEventListener("click",()=>{ mobileNav=false; mobileMembers=false; render(); }));

  // profile save
  document.querySelectorAll<HTMLButtonElement>("#saveProfileBtn").forEach((btn) => btn.addEventListener("click", async () => {
    const nombre = (document.querySelector<HTMLInputElement>("#set-nombre")?.value || profile.nombre).trim() || "Anon";
    const bio = (document.querySelector<HTMLTextAreaElement>("#set-bio")?.value ?? profile.bio).trim().slice(0, 280);
    const turnEnabled = document.querySelector<HTMLInputElement>("#set-turnEnabled")?.checked ?? profile.configuracion.turnEnabled;
    const turnUrls = (document.querySelector<HTMLTextAreaElement>("#set-turnUrls")?.value ?? profile.configuracion.turnUrls).trim();
    const turnUsername = (document.querySelector<HTMLInputElement>("#set-turnUsername")?.value ?? profile.configuracion.turnUsername).trim();
    const turnCredential = (document.querySelector<HTMLInputElement>("#set-turnCredential")?.value ?? profile.configuracion.turnCredential).trim();
    const theme = (document.querySelector<HTMLInputElement>('input[name="theme"]:checked')?.value ?? profile.configuracion.theme) as Profile["configuracion"]["theme"];
    const fontSize = (document.querySelector<HTMLSelectElement>("#set-fontSize")?.value ?? profile.configuracion.fontSize) as Profile["configuracion"]["fontSize"];
    const reduceMotion = document.querySelector<HTMLInputElement>("#set-reduceMotion")?.checked ?? profile.configuracion.reduceMotion;
    const customBgOverlay = Math.min(0.85, Math.max(0.2, Number(document.querySelector<HTMLInputElement>("#set-customBgOverlay")?.value ?? profile.configuracion.customBgOverlay * 100) / 100));
    profile = normalizeProfile({ ...profile, nombre, bio, configuracion: { ...profile.configuracion, turnEnabled, turnUrls, turnUsername, turnCredential, theme, fontSize, reduceMotion, customBgOverlay } }, selfUserId);
    await persistProfile();
    applyAppearance();
    log("Perfil guardado.");
    for (const handle of roomHandles.values()) void handle.sendProfile().catch(() => {});
    render();
  }));

  document.querySelector<HTMLInputElement>("#set-avatar")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) { alert("Imagen demasiado grande (máx 8MB antes de comprimir)."); return; }
    const dataUrl = await compressImage(file, 256, 256, 0.82);
    profile.avatarDataUrl = dataUrl;
    await persistProfile();
    for (const handle of roomHandles.values()) void handle.sendProfile().catch(() => {});
    render();
  });

  document.querySelector<HTMLInputElement>("#set-banner")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) { alert("Imagen demasiado grande (máx 8MB antes de comprimir)."); return; }
    const dataUrl = await compressImage(file, 1200, 400, 0.8);
    profile.bannerDataUrl = dataUrl;
    await persistProfile();
    for (const handle of roomHandles.values()) void handle.sendProfile().catch(() => {});
    render();
  });

  document.querySelector<HTMLInputElement>("#set-customBg")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 10_000_000) { alert("Imagen demasiado grande (máx 10MB antes de comprimir)."); return; }
    const dataUrl = await compressImage(file, 1600, 900, 0.78);
    profile.configuracion.customBgDataUrl = dataUrl;
    profile.configuracion.theme = "custom";
    await persistProfile();
    applyAppearance();
    render();
  });
  document.querySelector<HTMLButtonElement>("#clearCustomBgBtn")?.addEventListener("click", async () => {
    profile.configuracion.customBgDataUrl = undefined;
    await persistProfile();
    applyAppearance();
    render();
  });

  // chat
  document.querySelector<HTMLButtonElement>('[data-action="send"]')?.addEventListener("click", () => { void sendFromInput(); });
  document.querySelector<HTMLInputElement>("#msgInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendFromInput(); }
  });
  document.querySelector<HTMLInputElement>("#msgInput")?.addEventListener("input", () => {
    const now = Date.now();
    if (now - lastTypingSentAt > 2000 && roomHandle) {
      lastTypingSentAt = now;
      void roomHandle.sendTyping().catch(() => {});
    }
  });

  // profile modal
  document.querySelectorAll<HTMLElement>("[data-profile-id]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = el.getAttribute("data-profile-id");
      if (id) { profileModalUserId = id; render(); }
    });
  });
  document.querySelectorAll<HTMLElement>('[data-action="close-profile"]').forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target === e.currentTarget || el.getAttribute("data-action") === "close-profile") {
        e.preventDefault();
        profileModalUserId = null;
        render();
      }
    });
  });
  document.querySelectorAll<HTMLElement>('[data-action="copy-placa"]').forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.preventDefault();
      const placa = el.getAttribute("data-placa") || "";
      try { await navigator.clipboard.writeText(placa); log("Placa copiada."); } catch { log("No se pudo copiar la placa."); }
    });
  });
  document.querySelectorAll<HTMLElement>('[data-action="copy-room"]').forEach((el) => {
    el.addEventListener("click", async (e) => {
      e.preventDefault();
      const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(currentRoomId)}`;
      try { await navigator.clipboard.writeText(url); log(`Enlace de sala copiado: ${url}`); } catch { log("No se pudo copiar el enlace de sala."); }
    });
  });
  document.querySelectorAll<HTMLElement>('[data-action="dm"]').forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const userId = el.getAttribute("data-user-id");
      if (userId) void openDmForUser(userId);
    });
  });

  // notifications settings
  document.querySelector<HTMLButtonElement>("#enableNotificationsBtn")?.addEventListener("click", async () => {
    if (!("Notification" in window)) return;
    try {
      const permission = await Notification.requestPermission();
      log(`Notificaciones: ${permission}`);
    } catch (err) {
      log(`No se pudo pedir permiso de notificaciones: ${String(err)}`);
    }
    render();
  });
  document.querySelector<HTMLButtonElement>("#testNotificationBtn")?.addEventListener("click", () => {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try { new Notification("Kuraizu", { body: "Esta es una notificación de prueba.", icon: "/kuraizu.jpeg" }); } catch { /* ignore */ }
  });

  // backup
  document.querySelector<HTMLButtonElement>("#exportBtn")?.addEventListener("click", async () => {
    try {
      const blob = await exportBackup();
      downloadBlob(blob, `kuraizu-backup-${Date.now()}.json`);
      log("Backup exportado.");
    } catch (err) { log(`Error exportando: ${String(err)}`); alert(String(err)); }
  });
  document.querySelector<HTMLButtonElement>("#importBtn")?.addEventListener("click", () => document.querySelector<HTMLInputElement>("#importFile")?.click());
  document.querySelector<HTMLInputElement>("#importFile")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const ok = confirm("Importar reemplazará tus datos locales e identidad en este navegador y recargará la página. ¿Continuar?");
    if (!ok) return;
    try { await importBackup(file); location.reload(); }
    catch (err) { log(`Error importando: ${String(err)}`); alert(`Error importando backup: ${String(err)}`); }
  });

  // esc to close settings
  document.onkeydown = (e) => {
    if (e.key === "Escape") {
      if (profileModalUserId) { profileModalUserId = null; render(); return; }
      if (showJoinDialog) { showJoinDialog = false; render(); return; }
      if (showSettings) { showSettings = false; render(); return; }
      if (mobileNav || mobileMembers) { mobileNav = false; mobileMembers = false; render(); }
    }
  };

  document.onvisibilitychange = () => {
    if (document.hidden) return;
    if (unreadByRoom.delete(currentRoomId)) {
      updateUnreadBadges();
      updateUnreadTitle();
    }
    scrollMessagesToBottom();
  };
}

async function persistProfile() {
  profile.updatedAt = new Date().toISOString();
  await db.perfil.put(profile);
}

async function addSystemMessage(salaId: string, contenido: string) {
  const msg: ChatMessage = { salaId, autorId: "system", autorNombre: "sistema", autorPlaca: "", contenido, timestamp: Date.now(), tipo: "sistema" };
  await db.mensajes.add(msg);
  if (salaId === currentRoomId) { messages = [...messages, msg].slice(-200); render(); }
}

async function pruneRoomMessages(salaId: string, keep = 300) {
  const count = await db.mensajes.where("salaId").equals(salaId).count();
  if (count <= keep) return;
  const old = await db.mensajes.where("salaId").equals(salaId).sortBy("timestamp");
  const toDelete = old.slice(0, Math.max(0, old.length - keep));
  const ids = toDelete.map((m) => m.id).filter((id): id is number => typeof id === "number");
  if (ids.length) await db.mensajes.bulkDelete(ids);
}

async function refreshDmRoomNames() {
  let changed = false;
  for (const room of rooms) {
    if (room.kind !== "dm" || !room.dmPeerId) continue;
    const peer = Array.from(peers.values()).find((item) => item.userId === room.dmPeerId)
      || Array.from(peersByRoom.get(room.salaId)?.values() || []).find((item) => item.userId === room.dmPeerId);
    const contact = contacts.find((item) => item.userId === room.dmPeerId);
    const name = pickName(peer?.nombre, contact?.nombre);
    if (name === "Anon") continue;
    const nextName = `MD · ${name}`;
    if (room.nombre !== nextName) {
      room.nombre = nextName;
      room.dmPeerNombre = name;
      await db.salas.put(room);
      changed = true;
    }
  }
  if (changed) {
    await refreshRooms();
    render();
  }
}

async function upsertContactsFromPresence(peersMap: Map<string, PeerPresence>) {
  for (const peer of peersMap.values()) {
    const prev = await db.contactos.get(peer.userId);
    await db.contactos.put({
      userId: peer.userId,
      nombre: pickName(peer.nombre, prev?.nombre),
      placa: peer.placa || prev?.placa || peer.userId.slice(0, 8),
      avatarDataUrl: peer.avatarDataUrl || prev?.avatarDataUrl,
      bannerDataUrl: peer.bannerDataUrl || prev?.bannerDataUrl,
      bio: peer.bio || prev?.bio || "",
      ultimaVezVisto: Date.now(),
    });
  }
  await refreshContacts();
}

async function addChatMessage(msg: ChatMessage) {
  await db.mensajes.add(msg);
  void pruneRoomMessages(msg.salaId).catch(() => {});
  if (msg.autorId && msg.autorId !== "system" && msg.autorId !== selfUserId && msg.autorId !== profile.userId) {
    const prev = await db.contactos.get(msg.autorId);
    await db.contactos.put({
      userId: msg.autorId,
      nombre: pickName(msg.autorNombre, prev?.nombre),
      placa: msg.autorPlaca || prev?.placa || msg.autorId.slice(0, 8),
      avatarDataUrl: prev?.avatarDataUrl,
      bannerDataUrl: prev?.bannerDataUrl,
      bio: prev?.bio,
      ultimaVezVisto: Date.now(),
    });
    await refreshContacts();
    void refreshDmRoomNames().catch(() => {});
  }

  const isCurrent = msg.salaId === currentRoomId;
  if (isCurrent) {
    messages = [...messages, msg].slice(-200);
    typingUsers.delete(msg.autorId);
    await setMeta(`lastSeen:${currentRoomId}`, Date.now());
  }
  if (!msg.local && (!isCurrent || document.hidden)) {
    unreadByRoom.set(msg.salaId, (unreadByRoom.get(msg.salaId) || 0) + 1);
    updateUnreadBadges();
    updateUnreadTitle();
  }
  if (isCurrent) render();
}

async function handleIncomingMessage(msg: ChatMessage) {
  const mentioned = isMentioned(msg.contenido);
  const dm = isDmRoom(msg.salaId);
  await addChatMessage(msg);

  if (!mentioned && !dm) return;
  if (!document.hidden && msg.salaId === currentRoomId) return;

  const title = dm
    ? `Mensaje directo de ${pickName(msg.autorNombre, "Alguien")}`
    : `${pickName(msg.autorNombre, "Alguien")} te mencionó`;
  if (document.hidden) browserNotify(title, msg.contenido, msg.salaId);
  else showToast(title, msg.contenido, msg.salaId);
}

async function handleSelfId(id: string) {
  const nextId = String(id || "").trim();
  if (!nextId || selfUpdateInProgress) return;
  if (selfUserId === nextId && profile.userId === nextId) return;

  selfUpdateInProgress = true;
  try {
    const prevId = profile.userId;
    selfUserId = nextId;
    if (prevId !== nextId) {
      const existing = await db.perfil.get(nextId);
      if (existing) {
        profile = normalizeProfile({
          ...existing,
          nombre: hasRealName(existing.nombre) ? existing.nombre : (hasRealName(profile.nombre) ? profile.nombre : existing.nombre),
          avatarDataUrl: existing.avatarDataUrl || profile.avatarDataUrl,
          bannerDataUrl: existing.bannerDataUrl || profile.bannerDataUrl,
          bio: existing.bio || profile.bio,
        }, nextId);
      } else {
        profile = normalizeProfile({ ...profile, userId: nextId }, nextId);
      }
      await db.perfil.put(profile);
      if (prevId && prevId !== nextId) await db.perfil.delete(prevId);
      try { await saveStoredIdentity(identityKey as any, nextId); } catch { /* ignore */ }
    } else if (profile.userId !== nextId) {
      profile.userId = nextId;
      await persistProfile();
    }
    applyAppearance();
    render();
  } finally {
    selfUpdateInProgress = false;
  }
}

function maybeSendDmInvites(peerId: string, peer: PeerPresence) {
  if (!roomHandle) return;
  for (const room of rooms) {
    if (room.kind !== "dm" || room.dmPeerId !== peer.userId) continue;
    const key = `${peerId}:${room.salaId}`;
    if (Date.now() - (invitedAt.get(key) || 0) < 60_000) continue;
    invitedAt.set(key, Date.now());
    void roomHandle.sendDmInvite(peerId, room.salaId, {
      userId: selfUserId || profile.userId,
      nombre: profile.nombre,
      placa: profile.placa,
    }).catch(() => {});
  }
}

function connectToRoom(salaId: string, overflowAttempt = 0): RoomHandle {
  const existing = roomHandles.get(salaId);
  if (existing) return existing;

  const handle = connectRoom(salaId, () => profile, identityKey, {
    onSelf: (id) => { void handleSelfId(id); },
    onPeerJoin: (peerId) => {
      if (salaId === currentRoomId) log(`Peer conectado: ${peerId.slice(0, 8)}...`);
    },
    onPeerLeave: (peerId) => {
      if (salaId === currentRoomId) log(`Peer desconectado: ${peerId.slice(0, 8)}...`);
    },
    onTyping: (userId, nombre) => {
      if (salaId !== currentRoomId || !userId || userId === selfUserId) return;
      typingUsers.set(userId, { nombre, until: Date.now() + 2500 });
      render();
      setTimeout(() => {
        const entry = typingUsers.get(userId);
        if (entry && entry.until <= Date.now()) { typingUsers.delete(userId); render(); }
      }, 2600);
    },
    onPresence: (presence) => {
      peersByRoom.set(salaId, presence);
      if (salaId === currentRoomId) {
        peers = presence;
        render();
        for (const [peerId, peer] of presence) maybeSendDmInvites(peerId, peer);
      }
      void upsertContactsFromPresence(presence)
        .then(() => refreshDmRoomNames())
        .then(() => { if (salaId === currentRoomId) render(); })
        .catch(() => {});
    },
    onMessage: (msg) => { void handleIncomingMessage({ ...msg, salaId }); },
    onDmInvite: (invite) => { void handleDmInvite(invite); },
    onRoomFull: () => {
      log(`Sala llena: ${salaId}`);
      const fullHandle = roomHandles.get(salaId);
      fullHandle?.leave();
      roomHandles.delete(salaId);
      peersByRoom.delete(salaId);
      if (salaId !== currentRoomId) return;

      roomHandle = null;
      peers = new Map();
      const next = nextOverflowRoom(salaId);
      if (overflowAttempt < 10) {
        void addSystemMessage(salaId, `La sala está llena. Moviéndote a #${next}...`);
        setTimeout(() => { void joinSala(next, overflowAttempt + 1); }, 250);
      } else {
        void addSystemMessage(salaId, "La sala está llena y no se encontró una sala disponible. Intenta más tarde.");
      }
      render();
    },
    onError: (err) => { log(`Error sala: ${String((err as any)?.code || err)}`); },
  });

  roomHandles.set(salaId, handle);
  return handle;
}

async function joinSala(salaIdRaw: string, attempt = 0) {
  const salaId = slugRoom(salaIdRaw);
  if (!salaId) return;

  const seq = ++joinSeq;
  currentRoomId = salaId;
  unreadByRoom.delete(salaId);
  updateUnreadBadges();
  updateUnreadTitle();
  typingUsers = new Map();
  await setMeta("lastRoom", salaId);

  const existing = await db.salas.get(salaId);
  const isDm = existing?.kind === "dm" || salaId.startsWith("md-");
  const roomRec: RoomRecord = {
    salaId,
    nombre: existing?.nombre || (isDm ? "Mensaje directo" : salaId),
    descripcion: existing?.descripcion || (isDm ? "Mensaje directo" : "Sala P2P"),
    maxUsers: profile.configuracion.maxUsers || 20,
    lastJoinedAt: Date.now(),
    createdAt: existing?.createdAt ?? existing?.lastJoinedAt ?? Date.now(),
    kind: isDm ? "dm" : "normal",
    dmPeerId: existing?.dmPeerId,
    dmPeerNombre: existing?.dmPeerNombre,
  };
  await db.salas.put(roomRec);
  await refreshRooms();
  if (seq !== joinSeq) return;

  const lastSeen = (await getMeta<number>(`lastSeen:${salaId}`)) || 0;
  await loadMessages(salaId);
  if (seq !== joinSeq) return;

  const firstNew = messages.find((m) => m.timestamp > lastSeen && m.autorId !== selfUserId && m.autorId !== profile.userId);
  newMsgSeparatorBeforeId = firstNew?.id ?? null;
  peers = peersByRoom.get(salaId) || new Map();
  roomHandle = roomHandles.get(salaId) || connectToRoom(salaId, attempt);
  render();
  await setMeta(`lastSeen:${salaId}`, Date.now());
  log(`Uniéndose a sala ${salaId}...`);

  // Keep DM rooms connected in the background; normal rooms are left behind.
  for (const [id, handle] of Array.from(roomHandles.entries())) {
    if (id === salaId) continue;
    const rec = rooms.find((room) => room.salaId === id);
    if (rec?.kind === "dm") continue;
    handle.leave();
    roomHandles.delete(id);
    peersByRoom.delete(id);
    for (const key of Array.from(invitedAt.keys())) {
      if (key.endsWith(`:${id}`)) invitedAt.delete(key);
    }
  }

  setTimeout(() => { void roomHandle?.sendProfile().catch(() => {}); }, 400);
  await addSystemMessage(salaId, `Te uniste a ${isDm ? "@" : "#"}${roomRec.nombre || salaId}.`);
}

async function connectBackgroundDmRooms() {
  await refreshRooms();
  const dmRooms = rooms
    .filter((room) => room.kind === "dm" && room.salaId !== currentRoomId && !roomHandles.has(room.salaId))
    .slice(-20);
  for (const room of dmRooms) connectToRoom(room.salaId);
}

async function handleDmInvite(invite: { roomId: string; userId: string; nombre: string; placa: string }) {
  const roomId = slugRoom(invite.roomId);
  if (!roomId.startsWith("md-")) return;

  const existing = await db.salas.get(roomId);
  const otherName = pickName(invite.nombre);
  const roomRec: RoomRecord = {
    salaId: roomId,
    nombre: `MD · ${otherName === "Anon" ? (invite.placa || "usuario") : otherName}`,
    descripcion: "Mensaje directo",
    maxUsers: profile.configuracion.maxUsers || 20,
    lastJoinedAt: existing?.lastJoinedAt ?? Date.now(),
    createdAt: existing?.createdAt ?? existing?.lastJoinedAt ?? Date.now(),
    kind: "dm",
    dmPeerId: existing?.dmPeerId || invite.userId,
    dmPeerNombre: existing?.dmPeerNombre || (otherName === "Anon" ? undefined : otherName),
  };
  const changed = !existing || existing.nombre !== roomRec.nombre;
  await db.salas.put(roomRec);
  await refreshRooms();
  if (!roomHandles.has(roomId) && roomId !== currentRoomId) connectToRoom(roomId);
  if (changed) render();
  if (!existing) log(`Invitación a mensaje directo: ${roomRec.nombre}`);
}

async function openDmForUser(userId: string) {
  const user = getProfileView(userId);
  if (!user || user.userId === (selfUserId || profile.userId)) return;

  const myPlaca = profile.placa || (selfUserId || profile.userId).slice(0, 8);
  const otherPlaca = user.placa || user.userId.slice(0, 8);
  const roomId = dmRoomId(myPlaca, otherPlaca);
  const existing = await db.salas.get(roomId);
  const roomRec: RoomRecord = {
    salaId: roomId,
    nombre: `MD · ${pickName(user.nombre, otherPlaca)}`,
    descripcion: "Mensaje directo",
    maxUsers: profile.configuracion.maxUsers || 20,
    lastJoinedAt: Date.now(),
    createdAt: existing?.createdAt ?? existing?.lastJoinedAt ?? Date.now(),
    kind: "dm",
    dmPeerId: user.userId,
    dmPeerNombre: user.nombre,
  };
  await db.salas.put(roomRec);
  await refreshRooms();

  const peerEntry = Array.from(peers.entries()).find(([, presence]) => presence.userId === user.userId);
  if (peerEntry && roomHandle) {
    try {
      await roomHandle.sendDmInvite(peerEntry[0], roomId, {
        userId: selfUserId || profile.userId,
        nombre: profile.nombre,
        placa: profile.placa,
      });
    } catch { /* ignore */ }
  }

  profileModalUserId = null;
  await joinSala(roomId);
}

async function deleteRoom(salaId: string) {
  if (salaId === SYSTEM.DEFAULT_ROOM) return;
  const room = rooms.find((item) => item.salaId === salaId);
  if (!room) return;
  const label = room.nombre || salaId;
  if (!confirm(`¿Eliminar "${label}" de este dispositivo? Se borrará también su historial local.`)) return;

  const handle = roomHandles.get(salaId);
  if (handle) {
    handle.leave();
    roomHandles.delete(salaId);
    peersByRoom.delete(salaId);
  }
  await db.salas.delete(salaId);
  await db.mensajes.where("salaId").equals(salaId).delete();
  unreadByRoom.delete(salaId);
  await refreshRooms();
  for (const key of Array.from(invitedAt.keys())) {
    if (key.endsWith(`:${salaId}`)) invitedAt.delete(key);
  }

  if (currentRoomId === salaId) {
    roomHandle = null;
    peers = new Map();
    await joinSala(SYSTEM.DEFAULT_ROOM);
  } else {
    render();
  }
  updateUnreadBadges();
  updateUnreadTitle();
  log(`Sala eliminada: ${salaId}`);
}

async function sendFromInput() {
  const input = document.querySelector<HTMLInputElement>("#msgInput");
  const text = (input?.value || "").trim();
  if (!text || !roomHandle) return;
  input!.value = "";
  const msg: ChatMessage = {
    salaId: currentRoomId,
    autorId: selfUserId || profile.userId,
    autorNombre: profile.nombre,
    autorPlaca: profile.placa,
    contenido: text.slice(0, MAX_MSG_LEN),
    timestamp: Date.now(),
    tipo: "texto",
    local: true,
  };
  await addChatMessage(msg);
  try { await roomHandle.sendMessage(text); }
  catch (err) { log(`No se pudo enviar por P2P: ${String(err)}`); }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function compressImage(file: File, maxW: number, maxH: number, quality = 0.82): Promise<string> {
  const dataUrl = await fileToDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = dataUrl;
  });
  let { width, height } = img;
  const ratio = Math.min(1, maxW / width, maxH / height);
  width = Math.max(1, Math.round(width * ratio));
  height = Math.max(1, Math.round(height * ratio));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", quality);
}

async function requestPersistence() {
  if (navigator.storage?.persist) {
    try { const granted = await navigator.storage.persist(); log(granted ? "Almacenamiento persistente concedido." : "Almacenamiento persistente no concedido."); } catch {}
  }
}

async function cleanupLegacySalaRoom() {
  if (await getMeta<boolean>("cleanup:legacy-sala")) return;
  const legacy = await db.salas.get("sala");
  if (legacy) {
    const rows = await db.mensajes.where("salaId").equals("sala").toArray();
    const hasChat = rows.some((message) => message.tipo !== "sistema" && message.autorId !== "system");
    if (!hasChat) {
      await db.salas.delete("sala");
      await db.mensajes.where("salaId").equals("sala").delete();
      if ((await getMeta<string>("lastRoom")) === "sala") await setMeta("lastRoom", SYSTEM.DEFAULT_ROOM);
      log("Sala duplicada 'sala' eliminada automáticamente.");
    }
  }
  await setMeta("cleanup:legacy-sala", true);
}

async function boot() {
  app.innerHTML = `<div style="height:100vh;display:flex;align-items:center;justify-content:center;background:#313338;color:#dbdee1;font-family:system-ui">Cargando Kuraizu...</div>`;
  await ensureDefaultRoom();
  await cleanupLegacySalaRoom();
  const { identity, stored } = await ensureIdentity();
  identityKey = identity;
  selfUserId = stored.userId || identity.userId || "";
  if (!selfUserId) {
    const all = await db.perfil.toArray();
    const best = all.sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))[0];
    if (best?.userId) selfUserId = best.userId;
  }
  profile = normalizeProfile(await ensureDefaultProfile(selfUserId), selfUserId);
  if (!hasRealName(profile.nombre)) {
    const all = await db.perfil.toArray();
    const best = all
      .filter((item) => item.userId !== profile.userId && hasRealName(item.nombre))
      .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))[0];
    if (best) {
      profile = normalizeProfile({
        ...profile,
        nombre: best.nombre,
        avatarDataUrl: profile.avatarDataUrl || best.avatarDataUrl,
        bannerDataUrl: profile.bannerDataUrl || best.bannerDataUrl,
        bio: profile.bio || best.bio,
      }, selfUserId);
    }
  }
  await persistProfile();
  applyAppearance();
  await refreshRooms();
  await refreshContacts();

  const rawRoom = (new URLSearchParams(location.search).get("room") || "").trim();
  const roomParam = rawRoom ? slugRoom(rawRoom) : "";
  const lastRoom = await getMeta<string>("lastRoom");
  const lastRoomSlug = lastRoom ? slugRoom(lastRoom) : "";
  currentRoomId = roomParam || lastRoomSlug || slugRoom(profile.configuracion.defaultRoom) || SYSTEM.DEFAULT_ROOM;
  await loadMessages(currentRoomId);
  render();
  await requestPersistence();
  log(`Identidad lista: ${selfUserId.slice(0, 12)}...`);
  await joinSala(currentRoomId);
  await connectBackgroundDmRooms();
}

boot().catch((err) => {
  console.error(err);
  app.innerHTML = `<div style="padding:24px;background:#313338;color:#f23f42;height:100vh"><h2>Error al iniciar</h2><pre>${esc(String(err))}</pre></div>`;
});
