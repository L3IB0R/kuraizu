export interface Profile {
  userId: string;
  nombre: string;
  placa: string;
  avatarDataUrl?: string;
  bannerDataUrl?: string;
  bio: string;
  configuracion: {
    defaultRoom: string;
    maxUsers: number;
    turnEnabled: boolean;
    turnUrls: string;
    turnUsername: string;
    turnCredential: string;
    theme: "dark" | "light" | "midnight" | "contrast" | "custom";
    fontSize: "normal" | "large" | "xlarge";
    reduceMotion: boolean;
    customBgDataUrl?: string;
    customBgOverlay: number;
  };
  updatedAt: string;
}

export interface ChatMessage {
  id?: number;
  salaId: string;
  autorId: string;
  autorNombre: string;
  autorPlaca: string;
  contenido: string;
  timestamp: number;
  tipo: "texto" | "sistema";
  local?: boolean;
}

export interface Contact {
  userId: string;
  nombre: string;
  placa: string;
  avatarDataUrl?: string;
  bannerDataUrl?: string;
  bio?: string;
  ultimaVezVisto: number;
}

export interface RoomRecord {
  salaId: string;
  nombre: string;
  descripcion: string;
  maxUsers: number;
  lastJoinedAt: number;
  createdAt?: number;
  kind?: "normal" | "dm";
  dmPeerId?: string;
  dmPeerNombre?: string;
}

export interface BackupPackage {
  version: 1;
  exportedAt: string;
  identity: {
    privateKey: string;
    userId: string;
  };
  indexedDB: unknown;
}

export interface PeerPresence {
  userId: string;
  nombre: string;
  placa: string;
  avatarDataUrl?: string;
  bannerDataUrl?: string;
  bio?: string;
  online: boolean;
}