import "dexie-export-import";
import { db } from "./db";
import { restoreIdentity } from "./identity";
import type { BackupPackage } from "./types";

export async function exportBackup(): Promise<Blob> {
  const dbBlob = await db.export({ prettyJson: false });
  const dbText = await dbBlob.text();
  const dbJson = JSON.parse(dbText);

  const meta = await db.meta.get("trysteroIdentity");
  const identity = (meta?.value as { privateKey: string; userId: string } | undefined) ?? {
    privateKey: "",
    userId: "",
  };

  const paquete: BackupPackage = {
    version: 1,
    exportedAt: new Date().toISOString(),
    identity,
    indexedDB: dbJson,
  };

  return new Blob([JSON.stringify(paquete, null, 2)], { type: "application/json" });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const MAX_BACKUP_BYTES = 15 * 1024 * 1024;

async function normalizeImportedData() {
  const perfiles = await db.perfil.toArray();
  for (const p of perfiles) {
    const userId = String(p.userId || "");
    await db.perfil.put({
      ...p,
      userId,
      placa: userId.slice(0, 8) || p.placa,
      bio: String(p.bio || "").slice(0, 280),
      configuracion: {
        ...p.configuracion,
        defaultRoom: "sala-general",
        maxUsers: 20,
      },
    });
  }
  const salas = await db.salas.toArray();
  for (const s of salas) {
    await db.salas.put({
      ...s,
      maxUsers: 20,
      nombre: s.nombre || s.salaId,
      createdAt: s.createdAt ?? s.lastJoinedAt ?? Date.now(),
      kind: s.kind === "dm" ? "dm" : "normal",
    });
  }
}

export async function importBackup(file: File): Promise<void> {
  if (file.size > MAX_BACKUP_BYTES) {
    throw new Error(`Backup demasiado grande (máx ${Math.round(MAX_BACKUP_BYTES / 1024 / 1024)}MB).`);
  }
  const text = await file.text();
  let paquete: Partial<BackupPackage>;
  try {
    paquete = JSON.parse(text) as Partial<BackupPackage>;
  } catch {
    throw new Error("El archivo no es un JSON válido.");
  }

  if (paquete.version !== 1) {
    throw new Error(`Versión de backup no soportada: ${String(paquete.version)}`);
  }
  if (!paquete.identity?.privateKey || !paquete.indexedDB) {
    throw new Error("El archivo de backup no tiene identity o indexedDB.");
  }
  const idb = paquete.indexedDB as any;
  if (!idb || idb.formatName !== "dexie") {
    throw new Error("El bloque indexedDB no tiene formato Dexie válido.");
  }

  // Restore identity first so it is present for next boot.
  await restoreIdentity(paquete.identity.privateKey);

  const dbBlob = new Blob([JSON.stringify(paquete.indexedDB)], { type: "application/json" });
  await db.import(dbBlob, {
    clearTablesBeforeImport: true,
    overwriteValues: true,
    acceptNameDiff: true,
    acceptVersionDiff: true,
  });

  // Ensure identity meta is present after DB import and normalize system-controlled fields.
  await restoreIdentity(paquete.identity.privateKey);
  await normalizeImportedData();
}