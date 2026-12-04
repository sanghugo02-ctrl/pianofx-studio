import { parseMidiBuffer } from './midiParser';
import type { CatalogSongEntry, ParsedSong, YoutubeVideoItem } from './types';

export interface StoredMidiRecord {
  id: string;
  title: string;
  subtitle?: string;
  midiBytes: Uint8Array;
  createdAt: number;
}

const DB_NAME = 'pianofx-db';
const DB_VERSION = 1;
const STORE_NAME = 'midiSongs';
const YT_STORAGE_KEY = 'pianofx-youtube-items';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponible'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Erreur ouverture IndexedDB'));
  });
}

export async function saveMidiSong(record: StoredMidiRecord): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      ...record,
      midiBytes: new Uint8Array(record.midiBytes)
    });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Erreur sauvegarde MIDI'));
    };
  });
}

export async function loadAllMidiSongs(
  splitPoint: number,
  forceSplit: boolean
): Promise<ParsedSong[]> {
  try {
    const db = await openDatabase();
    const records = await new Promise<StoredMidiRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredMidiRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Erreur lecture MIDI'));
    });
    db.close();

    records.sort((a, b) => a.createdAt - b.createdAt);
    const parsed: ParsedSong[] = [];
    for (const rec of records) {
      try {
        const bytes = rec.midiBytes instanceof Uint8Array ? rec.midiBytes : new Uint8Array(rec.midiBytes);
        const song = parseMidiBuffer(
          bytes,
          rec.id,
          rec.title,
          splitPoint,
          forceSplit,
          rec.subtitle
        );
        if (song.notes.length > 0) {
          parsed.push(song);
        }
      } catch {
        // Ignore corrupted stored records
      }
    }
    return parsed;
  } catch {
    return [];
  }
}

export async function deleteMidiSong(id: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Erreur suppression MIDI'));
    });
    db.close();
  } catch {
    // Ignore storage errors
  }
}

export function loadYoutubeItems(): YoutubeVideoItem[] {
  try {
    const raw = localStorage.getItem(YT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is YoutubeVideoItem =>
        Boolean(x && typeof x.id === 'string' && typeof x.videoId === 'string' && typeof x.title === 'string')
    );
  } catch {
    return [];
  }
}

export function saveYoutubeItems(items: YoutubeVideoItem[]): void {
  try {
    localStorage.setItem(YT_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore quota errors
  }
}

export async function fetchCatalogSongs(
  splitPoint: number,
  forceSplit: boolean
): Promise<ParsedSong[]> {
  try {
    const res = await fetch('./songs/catalog.json', { cache: 'no-cache' });
    if (!res.ok) return [];
    const entries = (await res.json()) as CatalogSongEntry[];
    if (!Array.isArray(entries) || entries.length === 0) return [];

    const songs: ParsedSong[] = [];
    for (const entry of entries) {
      if (!entry || !entry.file) continue;
      try {
        const midiRes = await fetch(`./songs/${entry.file}`);
        if (!midiRes.ok) continue;
        const buf = await midiRes.arrayBuffer();
        const parsed = parseMidiBuffer(
          buf,
          entry.id || `catalog-${entry.file}`,
          entry.title || entry.file.replace(/\.(mid|midi)$/i, ''),
          splitPoint,
          forceSplit,
          entry.subtitle
        );
        if (parsed.notes.length > 0) {
          songs.push(parsed);
        }
      } catch {
        // Skip broken catalog file
      }
    }
    return songs;
  } catch {
    return [];
  }
}
