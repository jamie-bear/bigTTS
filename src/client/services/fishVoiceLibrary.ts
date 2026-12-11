export interface FishVoiceSummary {
  id: number;
  name: string;
}

interface FishVoiceRecording {
  recording: File;
  transcript?: string;
}

const DATABASE = "bigtts-fish-voices";
const STORE = "voices";

function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      store.createIndex("name", "name");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withVoiceStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const database = await openLibrary();
  try {
    const transaction = database.transaction(STORE, mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    const [result] = await Promise.all([work(transaction.objectStore(STORE)), committed]);
    return result;
  } finally {
    database.close();
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function listFishVoices(): Promise<FishVoiceSummary[]> {
  return withVoiceStore("readonly", (store) => new Promise((resolve, reject) => {
    const voices: FishVoiceSummary[] = [];
    const request = store.index("name").openKeyCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        voices.push({ id: Number(cursor.primaryKey), name: String(cursor.key) });
        cursor.continue();
      } else {
        resolve(voices);
      }
    };
  }));
}

export async function readFishVoice(id: number): Promise<FishVoiceSummary & FishVoiceRecording> {
  const voice = await withVoiceStore("readonly", async (store) => requestResult<FishVoiceSummary & FishVoiceRecording | undefined>(store.get(id)));
  if (!voice) throw new Error("This saved voice is no longer available in this browser.");
  return voice;
}

export async function saveFishVoice(name: string, source: FishVoiceRecording): Promise<FishVoiceSummary> {
  const id = await withVoiceStore("readwrite", async (store) => requestResult(store.add({ name, ...source })));
  return { id: Number(id), name };
}

export async function deleteFishVoice(id: number): Promise<void> {
  await withVoiceStore("readwrite", async (store) => requestResult(store.delete(id)));
}
