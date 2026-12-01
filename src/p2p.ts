import { joinRoom, type Room } from "trystero";
import type { ChatMessage, PeerPresence, Profile } from "./types";
import { getAppId } from "./identity";

export interface RoomHandle {
  room: Room;
  salaId: string;
  sendMessage: (text: string) => Promise<void>;
  sendProfile: () => Promise<void>;
  sendTyping: () => Promise<void>;
  leave: () => void;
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
    const userId = String(ctx?.userId || data?.userId || peerId);
    if (!data?.userId && !userId) return;
    peers.set(peerId || userId, {
      userId: data.userId || userId,
      nombre: data.nombre || "Anon",
      placa: data.placa || (data.userId || userId).slice(0, 8),
      avatarDataUrl: data.avatarDataUrl,
      bannerDataUrl: data.bannerDataUrl,
      bio: data.bio || "",
      online: true,
    });
    emitPresence();
  });

  chatAction.onMessage((data: ChatMsg, ctx: any) => {
    if (!data?.contenido) return;
    const peerId = String(ctx?.peerId || ctx?.userId || "");
    const p = peers.get(peerId) || peers.get(String(ctx?.userId || ""));
    callbacks.onMessage({
      salaId: data.salaId || salaId,
      autorId: data.autorId || p?.userId || String(ctx?.userId || peerId),
      autorNombre: data.autorNombre || p?.nombre || "Anon",
      autorPlaca: data.autorPlaca || p?.placa || String(ctx?.userId || peerId).slice(0, 8),
      contenido: String(data.contenido).slice(0, 2000),
      timestamp: data.timestamp || Date.now(),
      tipo: "texto",
      local: false,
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

  return {
    room,
    salaId,
    sendMessage,
    sendProfile,
    sendTyping,
    leave: () => {
      try { void room.leave(); } catch { /* ignore */ }
    },
  };
}