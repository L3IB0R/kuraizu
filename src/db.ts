import Dexie, { type Table } from "dexie";
import type { ChatMessage, Contact, Profile, RoomRecord } from "./types";

export class SocialDB extends Dexie {
  perfil!: Table<Profile, string>;
  mensajes!: Table<ChatMessage, number>;
  contactos!: Table<Contact, string>;
  salas!: Table<RoomRecord, string>;
  meta!: Table<{ key: string; value: unknown }, string>;

  constructor() {
    super("KuraizuDB");
    this.version(1).stores({
      perfil: "userId, nombre",
      mensajes: "++id, salaId, autorId, timestamp, [salaId+timestamp]",
      contactos: "userId, nombre, ultimaVezVisto",
      salas: "salaId, nombre, lastJoinedAt",
      meta: "key",
    });
    this.version(2).stores({
      perfil: "userId, nombre",
      mensajes: "++id, salaId, autorId, timestamp, [salaId+timestamp]",
      contactos: "userId, nombre, ultimaVezVisto",
      salas: "salaId, nombre, lastJoinedAt",
      meta: "key",
    }).upgrade(async (tx) => {
      const perfiles = await tx.table("perfil").toArray();
      for (const p of perfiles) {
        p.placa = String(p.userId || "").slice(0, 8) || p.placa;
        p.configuracion = {
          ...p.configuracion,
          defaultRoom: "sala-general",
          maxUsers: 20,
          turnUrls: p.configuracion?.turnUrls ?? "",
        };
        await tx.table("perfil").put(p);
      }
    });
  }
}

export const db = new SocialDB();

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const row = await db.meta.get(key);
  return row?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

export async function ensureDefaultProfile(userId: string): Promise<Profile> {
  const existing = await db.perfil.get(userId);
  if (existing) return existing;
  const profile: Profile = {
    userId,
    nombre: "Anon",
    placa: userId.slice(0, 8),
    bio: "",
    configuracion: {
      defaultRoom: "sala-general",
      maxUsers: 20,
      turnEnabled: false,
      turnUrls: "",
      turnUsername: "",
      turnCredential: "",
      theme: "dark",
      fontSize: "normal",
      reduceMotion: false,
      customBgOverlay: 0.55,
    },
    updatedAt: new Date().toISOString(),
  };
  await db.perfil.put(profile);
  return profile;
}

export async function ensureDefaultRoom(): Promise<void> {
  const now = Date.now();
  const existing = await db.salas.get("sala-general");
  if (!existing) {
    await db.salas.put({
      salaId: "sala-general",
      nombre: "Sala General",
      descripcion: "Punto de encuentro inicial",
      maxUsers: 20,
      lastJoinedAt: now,
      createdAt: now,
      kind: "normal",
    });
  } else if (!existing.createdAt || !existing.kind) {
    await db.salas.put({
      ...existing,
      createdAt: existing.createdAt ?? existing.lastJoinedAt ?? now,
      kind: existing.kind ?? "normal",
    });
  }
}