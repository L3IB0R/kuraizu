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
let peers = new Map<string, PeerPresence>();
let messages: ChatMessage[] = [];
let rooms: RoomRecord[] = [];
let contacts: Contact[] = [];
let logs: string[] = [];

let showSettings = false;
let settingsTab: "perfil" | "voz" | "apariencia" | "backup" = "perfil";
let showJoinDialog = false;
let mobileNav = false;
let mobileMembers = false;
let profileModalUserId: string | null = null;
let typingUsers = new Map<string, { nombre: string; until: number }>();
let lastTypingSentAt = 0;
let newMsgSeparatorBeforeId: number | null = null;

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
    .slice(0, 40) || "sala";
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

async function refreshRooms() { rooms = (await db.salas.toArray()).sort((a, b) => b.lastJoinedAt - a.lastJoinedAt); }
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
  if (p) return { userId: p.userId, nombre: p.nombre, placa: p.placa, avatarDataUrl: p.avatarDataUrl, bannerDataUrl: p.bannerDataUrl, bio: p.bio || "", online: true };
  const c = contacts.find((x) => x.userId === userId);
  if (c) return { userId: c.userId, nombre: c.nombre, placa: c.placa, avatarDataUrl: c.avatarDataUrl, bannerDataUrl: c.bannerDataUrl, bio: c.bio || "", online: false };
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
          ${isSelf ? `<button class="btn btn-primary" data-action="settings" data-from-profile="1">Editar perfil</button>` : `<button class="btn btn-secondary" data-action="copy-placa" data-placa="${esc(u.placa)}">Copiar placa</button>`}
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

  app.innerHTML = `
  <div class="layout">
    <nav class="guilds ${mobileNav ? "open" : ""}" aria-label="Salas">
      <button class="guild home ${currentRoomId ? "" : "active"}" data-action="home" title="Inicio">
        <img src="/kuraizu.jpeg" alt="Kuraizu" class="guild-logo" />
        <span class="tooltip">Kuraizu</span>
      </button>
      <div class="guild-sep"></div>
      ${rooms.map((r) => `
        <button class="guild ${r.salaId === currentRoomId ? "active" : ""}" data-room="${esc(r.salaId)}" title="${esc(r.nombre || r.salaId)}">
          ${esc(initials(r.nombre || r.salaId))}
          <span class="tooltip">${esc(r.nombre || r.salaId)}</span>
        </button>`).join("")}
      <button class="guild add" data-action="join-dialog" title="Crear o unirse a una sala">+<span class="tooltip">Añadir una sala</span></button>
    </nav>

    <aside class="sidebar ${mobileNav ? "open" : ""}">
      <div class="sidebar-header" data-action="room-menu">
        <span>${esc(currentRoom?.nombre || currentRoomId)}</span>
        <span style="color:var(--text-muted)">⌄</span>
      </div>
      <div class="sidebar-scroll">
        <div class="section-label"><span>Canales de texto</span></div>
        <div class="channel active">
          <span class="hash">#</span>
          <span class="name">${esc(currentRoomId)}</span>
        </div>
        <div class="section-label"><span>Información</span></div>
        <div style="padding:8px;color:var(--text-muted);font-size:13px;line-height:1.5">
          <div>Sala P2P: <span style="color:var(--text-normal)">${esc(currentRoomId)}</span></div>
          <div>Límite: ${currentRoom?.maxUsers || profile.configuracion.maxUsers} personas</div>
          <div>Conectados: ${peerList.length + (roomHandle ? 1 : 0)}</div>
          <div style="margin-top:8px;color:var(--text-dim)">Los mensajes solo llegan a pares en línea. El historial queda en este dispositivo.</div>
        </div>
        ${(() => { const base = currentRoomId.replace(/-\d+$/, ""); const related = rooms.filter(r => r.salaId === base || r.salaId.startsWith(base + "-")).slice(0,8); return related.length > 1 ? `<div class="section-label"><span>Salas relacionadas</span></div><div style="padding:0 8px 8px;display:flex;flex-direction:column;gap:4px">${related.map(r => `<button class="channel ${r.salaId===currentRoomId?"active":""}" data-room="${esc(r.salaId)}" style="width:100%;text-align:left"><span class="hash">#</span><span class="name">${esc(r.salaId)}</span></button>`).join("")}</div>` : ""; })()}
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
        <span class="hash">#</span>
        <span class="title">${esc(currentRoomId)}</span>
        <div class="divider"></div>
        <span class="topic">Sala P2P descentralizada · ${roomHandle ? "conectado" : "desconectado"}</span>
        <div class="actions">
          <button class="icon-btn" data-action="copy-room" title="Copiar ID/enlace de sala">⎘</button>
          <button class="icon-btn mobile-toggle ${mobileMembers ? "active" : ""}" data-action="mobile-members" title="Miembros">${usersIcon()}</button>
          <button class="icon-btn" data-action="settings" title="Ajustes">${gearIcon()}</button>
        </div>
      </header>

      <div class="messages" id="messages">
        ${messages.length === 0 ? `
          <div class="empty-state">
            <h2>Bienvenido a #${esc(currentRoomId)}</h2>
            <p>Este es el inicio de la sala <strong>#${esc(currentRoomId)}</strong>. Los mensajes se comparten por P2P con quienes estén conectados ahora.</p>
          </div>` : messages.map((m) => {
            const sep = newMsgSeparatorBeforeId && m.id === newMsgSeparatorBeforeId ? `<div class="msg-sep"><span>Nuevos mensajes</span></div>` : "";
            return sep + renderMsg(m);
          }).join("")}
      </div>

      <div class="composer">
        ${renderTypingIndicator()}
        <div class="composer-inner">
          <button class="attach" data-action="join-dialog" title="Crear/unirse a sala">+</button>
          <input id="msgInput" maxlength="${MAX_MSG_LEN}" placeholder="Enviar mensaje a #${esc(currentRoomId)}" ${roomHandle ? "" : "disabled"} autocomplete="off" />
          <div class="composer-actions">
            <button data-action="send" title="Enviar">➤</button>
          </div>
        </div>
        <div class="composer-hint">${roomHandle ? "Enter para enviar. Los mensajes se guardan localmente." : "Únete a una sala para enviar mensajes."}</div>
      </div>
    </main>

    <aside class="members ${mobileMembers ? "open" : ""}">
      <div class="members-header">En línea — ${peerList.length + (roomHandle ? 1 : 0)}</div>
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
  scrollMessagesToBottom();
}

function formatMsgContent(text: string): string {
  const escaped = esc(text);
  return escaped.replace(/(^|[\s(])@([a-zA-Z0-9_-]{2,32})/g, (_match, pre, tag) => {
    const t = String(tag).toLowerCase();
    const found = (selfUserId && t === profile.placa.toLowerCase()) ? (selfUserId || profile.userId)
      : contacts.find((c) => c.placa.toLowerCase() === t || c.nombre.toLowerCase() === t)?.userId
      || Array.from(peers.values()).find((p) => p.placa.toLowerCase() === t || p.nombre.toLowerCase() === t)?.userId;
    if (found) return `${pre}<span class="mention" data-profile-id="${esc(found)}">@${esc(tag)}</span>`;
    return `${pre}<span class="mention">@${esc(tag)}</span>`;
  });
}

function renderMsg(m: ChatMessage): string {
  if (m.tipo === "sistema") return `<div class="msg-system">${esc(m.contenido)} · ${fmtTime(m.timestamp)}</div>`;
  const mine = m.autorId === selfUserId || m.autorId === profile.userId;
  const uid = mine ? (selfUserId || profile.userId) : m.autorId;
  const peer = !mine ? Array.from(peers.values()).find((p) => p.userId === uid) : undefined;
  const contact = !mine ? contacts.find((c) => c.userId === uid) : undefined;
  const name = mine ? profile.nombre : (peer?.nombre || contact?.nombre || m.autorNombre);
  const av = mine ? profile.avatarDataUrl : (peer?.avatarDataUrl || contact?.avatarDataUrl);
  return `
    <div class="msg-group">
      <button class="avatar-btn" data-profile-id="${esc(uid)}">${avatarHTML(av, name)}</button>
      <div class="msg-body">
        <div class="msg-head">
          <button class="msg-author" data-profile-id="${esc(uid)}" style="${mine ? "color:#c9cdfb" : ""}">${esc(name)}</button>
          <span class="msg-time">${fmtDate(m.timestamp)}</span>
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
          <button class="settings-nav-item ${settingsTab === "backup" ? "active" : ""}" data-settings="backup">Datos y backup</button>
          <div class="divider"></div>
          <button class="settings-nav-item danger" data-action="close-settings">Cerrar</button>
        </div>
      </nav>
      <div class="settings-content">
        <button class="settings-close" data-action="close-settings"><div class="x">✕</div><span>ESC</span></button>
        ${settingsTab === "perfil" ? renderSettingsPerfil() : settingsTab === "voz" ? renderSettingsVoz() : settingsTab === "apariencia" ? renderSettingsApariencia() : renderSettingsBackup()}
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
    if (roomHandle) await roomHandle.sendProfile();
    render();
  }));

  document.querySelector<HTMLInputElement>("#set-avatar")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) { alert("Imagen demasiado grande (máx 8MB antes de comprimir)."); return; }
    const dataUrl = await compressImage(file, 256, 256, 0.82);
    profile.avatarDataUrl = dataUrl;
    await persistProfile();
    if (roomHandle) await roomHandle.sendProfile();
    render();
  });

  document.querySelector<HTMLInputElement>("#set-banner")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) { alert("Imagen demasiado grande (máx 8MB antes de comprimir)."); return; }
    const dataUrl = await compressImage(file, 1200, 400, 0.8);
    profile.bannerDataUrl = dataUrl;
    await persistProfile();
    if (roomHandle) await roomHandle.sendProfile();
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

async function addChatMessage(msg: ChatMessage) {
  await db.mensajes.add(msg);
  void pruneRoomMessages(msg.salaId).catch(() => {});
  // upsert contact
  if (msg.autorId && msg.autorId !== "system" && msg.autorId !== selfUserId) {
    const prev = await db.contactos.get(msg.autorId);
    await db.contactos.put({ userId: msg.autorId, nombre: msg.autorNombre, placa: msg.autorPlaca, avatarDataUrl: prev?.avatarDataUrl, bannerDataUrl: prev?.bannerDataUrl, bio: prev?.bio, ultimaVezVisto: Date.now() });
    await refreshContacts();
  }
  if (msg.salaId === currentRoomId) {
    messages = [...messages, msg].slice(-200);
    typingUsers.delete(msg.autorId);
    await setMeta(`lastSeen:${currentRoomId}`, Date.now());
    render();
  }
}

async function joinSala(salaIdRaw: string, attempt = 0) {
  const salaId = slugRoom(salaIdRaw);
  if (!salaId) return;
  if (roomHandle) { roomHandle.leave(); roomHandle = null; }
  peers = new Map();
  typingUsers = new Map();
  currentRoomId = salaId;
  await setMeta("lastRoom", salaId);

  const existing = await db.salas.get(salaId);
  const roomRec: RoomRecord = {
    salaId,
    nombre: existing?.nombre || salaId,
    descripcion: existing?.descripcion || "Sala P2P",
    maxUsers: profile.configuracion.maxUsers || 20,
    lastJoinedAt: Date.now(),
  };
  await db.salas.put(roomRec);
  await refreshRooms();
  const lastSeen = (await getMeta<number>(`lastSeen:${salaId}`)) || 0;
  await loadMessages(salaId);
  const firstNew = messages.find((m) => m.timestamp > lastSeen && m.autorId !== selfUserId && m.autorId !== profile.userId);
  newMsgSeparatorBeforeId = firstNew?.id ?? null;
  render();
  await setMeta(`lastSeen:${salaId}`, Date.now());
  log(`Uniéndose a sala ${salaId}...`);

  roomHandle = connectRoom(salaId, () => profile, identityKey, {
    onSelf: (id) => {
      void (async () => {
        const nextId = String(id || "").trim();
        if (!nextId) return;
        const prevId = profile.userId;
        selfUserId = nextId;
        if (prevId !== nextId) {
          const existing = await db.perfil.get(nextId);
          if (existing) {
            profile = normalizeProfile(existing, nextId);
          } else {
            profile = normalizeProfile({ ...profile, userId: nextId }, nextId);
          }
          await db.perfil.put(profile);
          if (prevId && prevId !== nextId) await db.perfil.delete(prevId);
          try { await saveStoredIdentity(identityKey as any, nextId); } catch {}
        } else if (profile.userId !== nextId) {
          profile.userId = nextId;
          await persistProfile();
        }
        render();
      })();
    },
    onPeerJoin: (peerId) => log(`Peer conectado: ${peerId.slice(0, 8)}...`),
    onPeerLeave: (peerId) => log(`Peer desconectado: ${peerId.slice(0, 8)}...`),
    onTyping: (userId, nombre) => {
      if (!userId || userId === selfUserId) return;
      typingUsers.set(userId, { nombre, until: Date.now() + 2500 });
      render();
      setTimeout(() => {
        const t = typingUsers.get(userId);
        if (t && t.until <= Date.now()) { typingUsers.delete(userId); render(); }
      }, 2600);
    },
    onPresence: (p) => {
      peers = p;
      // update contacts from presence
      for (const peer of p.values()) {
        void db.contactos.put({ userId: peer.userId, nombre: peer.nombre, placa: peer.placa, avatarDataUrl: peer.avatarDataUrl, bannerDataUrl: peer.bannerDataUrl, bio: peer.bio, ultimaVezVisto: Date.now() });
      }
      void refreshContacts().then(() => render());
    },
    onMessage: (msg) => { void addChatMessage(msg); },
    onRoomFull: () => {
      log(`Sala llena: ${salaId}`);
      roomHandle?.leave();
      roomHandle = null;
      peers = new Map();
      const next = nextOverflowRoom(salaId);
      if (attempt < 10) {
        void addSystemMessage(salaId, `La sala está llena. Moviéndote a #${next}...`);
        setTimeout(() => { void joinSala(next, attempt + 1); }, 250);
      } else {
        void addSystemMessage(salaId, "La sala está llena y no se encontró una sala disponible. Intenta más tarde.");
      }
      render();
    },
    onError: (err) => { log(`Error sala: ${String((err as any)?.code || err)}`); },
  });

  setTimeout(() => { void roomHandle?.sendProfile(); }, 600);
  await addSystemMessage(salaId, `Te uniste a #${salaId}.`);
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

async function boot() {
  app.innerHTML = `<div style="height:100vh;display:flex;align-items:center;justify-content:center;background:#313338;color:#dbdee1;font-family:system-ui">Cargando Kuraizu...</div>`;
  await ensureDefaultRoom();
  const { identity, stored } = await ensureIdentity();
  identityKey = identity;
  selfUserId = stored.userId;
  if (!selfUserId) {
    const all = await db.perfil.toArray();
    const best = all.sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))[0];
    if (best?.userId) selfUserId = best.userId;
  }
  profile = normalizeProfile(await ensureDefaultProfile(selfUserId), selfUserId);
  await persistProfile();
  applyAppearance();
  await refreshRooms();
  await refreshContacts();
  const roomParam = slugRoom(new URLSearchParams(location.search).get("room") || "");
  const lastRoom = await getMeta<string>("lastRoom");
  currentRoomId = roomParam || slugRoom(lastRoom || profile.configuracion.defaultRoom || "sala-general");
  await loadMessages(currentRoomId);
  render();
  await requestPersistence();
  log(`Identidad lista: ${selfUserId.slice(0, 12)}...`);
  await joinSala(currentRoomId);
}

boot().catch((err) => {
  console.error(err);
  app.innerHTML = `<div style="padding:24px;background:#313338;color:#f23f42;height:100vh"><h2>Error al iniciar</h2><pre>${esc(String(err))}</pre></div>`;
});
