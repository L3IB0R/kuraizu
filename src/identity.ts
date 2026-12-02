import {
  clearUserIdentity,
  createUserIdentity,
  exportUserIdentity,
  importUserIdentity,
  type UserIdentity,
} from "trystero";
import { getMeta, setMeta } from "./db";

const APP_ID = "kuraizu.surge.sh";
const IDENTITY_META_KEY = "trysteroIdentity";

export interface StoredIdentity {
  privateKey: string;
  userId: string;
}

export function getAppId() {
  return APP_ID;
}

export async function loadStoredIdentity(): Promise<StoredIdentity | undefined> {
  return getMeta<StoredIdentity>(IDENTITY_META_KEY);
}

export async function saveStoredIdentity(identity: UserIdentity, userId?: string): Promise<StoredIdentity> {
  const exported = exportUserIdentity(identity);
  const privateKey = typeof exported === "string" ? exported : JSON.stringify(exported);
  const stored: StoredIdentity = { privateKey, userId: userId || identity.userId || "" };
  await setMeta(IDENTITY_META_KEY, stored);
  return stored;
}

export async function ensureIdentity(): Promise<{ identity: UserIdentity; stored: StoredIdentity }> {
  const stored = await loadStoredIdentity();
  if (stored?.privateKey) {
    const identity = await importUserIdentity(stored.privateKey);
    return { identity, stored };
  }
  const identity = await createUserIdentity();
  const saved = await saveStoredIdentity(identity);
  return { identity, stored: saved };
}

export async function restoreIdentity(privateKey: string): Promise<StoredIdentity> {
  const identity = await importUserIdentity(privateKey);
  // clear any Trystero local persistence for this app to avoid conflicts
  try {
    await clearUserIdentity(APP_ID);
  } catch {
    // ignore
  }
  return saveStoredIdentity(identity);
}