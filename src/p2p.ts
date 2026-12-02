import { joinRoom, type Room } from "trystero";
import type { ChatMessage, PeerPresence, Profile } from "./types";
import { getAppId } from "./identity";

export interface RoomHandle {
  room: Room;
  salaId: string;
  sendMessage: (text: string) => Promise<void>;
  sendProfile: () => Promise<void>;
  sendTyping: () => Promise<void>;
  sendDmInvite: (targetPeerId: string, roomId: string, from: { userId: string; nombre: string; placa: string }) => Promise<void>;
  leave: () => void;
}

export interface DmInvite {
  roomId: string;
  userId: string;
  nombre: string;
  placa: string;
}

export interface RoomCallbacks {
  onPeerJoin: (peerId: string, userId: string) => void;
  onPeerLeave: (peerId: string, userId: string) => void;
  onPresence: (peers: Map<string, PeerPresence>) => void;
  onMessage: (msg: ChatMessage) => void;
  onTyping: (userId: string, nombre: string) => void;
  onRoomFull: () => void;
  onError: (err: unknown) => void;
  onSelf: (userId: string) => void;
  onDmInvite: (invite: DmInvite) => void;
}

type ProfileMsg = {
  userId: string;
  nombre: string;
  placa: string;
  avatarDataUrl?: string;
  bannerDataUrl?: string;
  bio?: string;
};

type ChatMsg = {
  salaId: string;
  autorId: string;
  autorNombre: string;
  autorPlaca: string;
  contenido: string;
  timestamp: number;
  tipo: "texto";
};

type DmInviteMsg = {
  roomId: string;
  userId: string;
  nombre: string;
  placa: string;
};

function hasRealName(name?: string): boolean {
  const value = String(name || "").trim();
  return !!value && value.toLowerCase() !== "anon";
}

export function connectRoom(
  salaId: string,
  getProfile: () => Profile,
  identity: unknown,
  callbacks: RoomCallbacks,
): RoomHandle {
  const profile = getProfile();
  const config: Record<string, unknown> = {
    appId: getAppId(),
    identity,
    maxUsers: Math.max(2, Math.min(50, profile.configuracion.maxUsers || 20)),
  };

  if (profile.configuracion.turnEnabled) {
    const urls = String(profile.configuracion.turnUrls || "")
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (urls.length && profile.configuracion.turnUsername && profile.configuracion.turnCredential) {
      config.turnConfig = [
        {
          urls,
          username: profile.configuracion.turnUsername,
          credential: profile.configuracion.turnCredential,
        },
      ];
    }
  }

  const room = joinRoom(config as any, salaId);
  const peers = new Map<string, PeerPresence>();

  const profileAction = room.makeAction<ProfileMsg>("perfil");
  const chatAction = room.makeAction<ChatMsg>("mensaje");
  const typingAction = room.makeAction<{ userId: string; nombre: string; typing: boolean }>("typing");
  const dmInviteAction = room.makeAction<DmInviteMsg>("invitacion-md");

  const myPresence = (): ProfileMsg => {
    const p = getProfile();
    return {
      userId: p.userId,
      nombre: p.nombre || "Anon",
      placa: p.placa || p.userId.slice(0, 8),
      avatarDataUrl: p.avatarDataUrl,
      bannerDataUrl: p.bannerDataUrl,
      bio: p.bio || "",
    };
  };

  const emitPresence = () => callbacks.onPresence(new Map(peers));

  profileAction.onMessage((data: ProfileMsg, ctx: any) => {
    const peerId = String(ctx?.peerId || ctx?.userId || "");
    const userId = String(data?.userId || ctx?.userId || peerId);
    if (!userId) return;
    const key = peerId || userId;
    const prev = peers.get(key) || peers.get(userId) || Array.from(peers.values()).find((p) => p.userId === userId);
    const nombre = hasRealName(data?.nombre)
      ? String(data.nombre)
      : (prev && hasRealName(prev.nombre) ? prev.nombre : "Anon");
    // Remove stale duplicates if the same user was stored under another key.
    for (const [k, value] of peers) {
      if (k !== key && value.userId === userId) peers.delete(k);
    }
    peers.set(key, {
      userId,
      nombre,
      placa: data.placa || prev?.placa || userId.slice(0, 8),
      avatarDataUrl: data.avatarDataUrl || prev?.avatarDataUrl,
      bannerDataUrl: data.bannerDataUrl || prev?.bannerDataUrl,
      bio: data.bio || prev?.bio || "",
      online: true,
    });
    emitPresence();
  });

  chatAction.onMessage((data: ChatMsg, ctx: any) => {
    if (!data?.contenido) return;
    const peerId = String(ctx?.peerId || ctx?.userId || "");
    const ctxUserId = String(ctx?.userId || "");
    const p = peers.get(peerId) || peers.get(ctxUserId) || Array.from(peers.values()).find((item) => item.userId === ctxUserId);
    callbacks.onMessage({
      salaId: data.salaId || salaId,
      autorId: data.autorId || p?.userId || ctxUserId || peerId,
      autorNombre: hasRealName(data.autorNombre) ? data.autorNombre : (p?.nombre || data.autorNombre || "Anon"),
      autorPlaca: data.autorPlaca || p?.placa || (ctxUserId || peerId).slice(0, 8),
      contenido: String(data.contenido).slice(0, 2000),
      timestamp: data.timestamp || Date.now(),
      tipo: "texto",
      local: false,
    });
  });

  dmInviteAction.onMessage((data: DmInviteMsg, ctx: any) => {
    const roomId = String(data?.roomId || "").trim();
    if (!roomId.startsWith("md-") || roomId.length > 80) return;
    callbacks.onDmInvite({
      roomId,
      userId: String(data.userId || ctx?.userId || ""),
      nombre: String(data.nombre || "").slice(0, 40),
      placa: String(data.placa || "").slice(0, 40),
    });
  });

  typingAction.onMessage((data: { userId: string; nombre: string; typing: boolean }, ctx: any) => {
    if (!data?.typing) return;
    const uid = String(data.userId || ctx?.userId || "");
    const p = peers.get(String(ctx?.peerId || "")) || peers.get(uid);
    callbacks.onTyping(uid, data.nombre || p?.nombre || "Alguien");
  });

  room.onPeerJoin((ctx: any) => {
    const peerId = String(ctx?.peerId || "");
    const userId = String(ctx?.userId || peerId);
    callbacks.onPeerJoin(peerId, userId);
    void profileAction.send(myPresence(), { target: peerId }).catch(() => {});
  });

  room.onPeerLeave((ctx: any) => {
    const peerId = String(ctx?.peerId || "");
    const userId = String(ctx?.userId || peerId);
    peers.delete(peerId);
    peers.delete(userId);
    callbacks.onPeerLeave(peerId, userId);
    emitPresence();
  });

  room.onError((err: any) => {
    const code = err?.code ?? err;
    if (code === "room-full" || err === "room-full") {
      callbacks.onRoomFull();
      return;
    }
    callbacks.onError(err);
  });

  void room.getSelf().then((self: any) => {
    const id = String(self?.userId || getProfile().userId);
    callbacks.onSelf(id);
  }).catch(() => {
    callbacks.onSelf(getProfile().userId);
  });

  const sendProfile = async () => {
    await profileAction.send(myPresence());
  };

  const sendMessage = async (text: string) => {
    const p = getProfile();
    const payload: ChatMsg = {
      salaId,
      autorId: p.userId,
      autorNombre: p.nombre,
      autorPlaca: p.placa,
      contenido: text.slice(0, 2000),
      timestamp: Date.now(),
      tipo: "texto",
    };
    await chatAction.send(payload);
  };

  const sendTyping = async () => {
    const p = getProfile();
    await typingAction.send({ userId: p.userId, nombre: p.nombre, typing: true });
  };

  const sendDmInvite = async (targetPeerId: string, roomId: string, from: { userId: string; nombre: string; placa: string }) => {
    await dmInviteAction.send({
      roomId,
      userId: from.userId,
      nombre: from.nombre,
      placa: from.placa,
    }, { target: targetPeerId });
  };

  return {
    room,
    salaId,
    sendMessage,
    sendProfile,
    sendTyping,
    sendDmInvite,
    leave: () => {
      try { void room.leave(); } catch { /* ignore */ }
    },
  };
}