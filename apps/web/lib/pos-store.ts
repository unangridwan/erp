/**
 * Penyimpanan lokal kasir (IndexedDB, tanpa pustaka tambahan): katalog & ringkasan sesi terakhir agar layar kasir
 * tetap jalan saat koneksi putus, dan antrean transaksi offline yang dikirim ulang saat online. Pengiriman ulang aman
 * karena server memakai `clientUid` sebagai kunci idempoten.
 */
const DB = "erp-pos";
const VERSION = 1;

export interface QueuedOrder {
  clientUid: string;
  sessionId: string;
  /** Badan permintaan `POST /pos/orders` (atau retur) apa adanya. */
  body: Record<string, unknown>;
  /** Path API tujuan (bawaan `/pos/orders`). */
  path: string;
  createdAt: string;
  /** Pesan galat dari server (transaksi ditolak, perlu ditindaklanjuti). */
  error?: string | null;
  /** Ringkasan untuk daftar antrean. */
  total: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB tidak tersedia"));
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "clientUid" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/** Nilai cache (katalog per kasir, ringkasan sesi). Gagal baca = null (mis. mode privat). */
export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    return ((await run("kv", "readonly", (s) => s.get(key))) as T | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown) {
  try {
    await run("kv", "readwrite", (s) => s.put(value, key));
  } catch {
    // Penyimpanan lokal tidak tersedia: kasir tetap jalan online.
  }
}

export async function enqueue(order: QueuedOrder) {
  await run("queue", "readwrite", (s) => s.put(order));
}

export async function queued(sessionId?: string): Promise<QueuedOrder[]> {
  try {
    const all = (await run("queue", "readonly", (s) => s.getAll())) as QueuedOrder[];
    return all
      .filter((o) => !sessionId || o.sessionId === sessionId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function dequeue(clientUid: string) {
  await run("queue", "readwrite", (s) => s.delete(clientUid));
}

export async function markFailed(clientUid: string, error: string) {
  const all = await queued();
  const item = all.find((o) => o.clientUid === clientUid);
  if (item) await enqueue({ ...item, error });
}

/**
 * Kirim antrean berurutan. Galat jaringan menghentikan pengiriman (coba lagi nanti); penolakan server (4xx)
 * menandai transaksi bermasalah dan lanjut ke berikutnya. Mengembalikan jumlah yang terkirim.
 */
export async function flush(
  send: (path: string, body: Record<string, unknown>) => Promise<unknown>,
  isNetworkError: (e: unknown) => boolean,
  errorText: (e: unknown) => string,
  sessionId?: string,
): Promise<{ sent: number; failed: number; offline: boolean }> {
  let sent = 0;
  let failed = 0;
  for (const o of await queued(sessionId)) {
    try {
      await send(o.path, o.body);
      await dequeue(o.clientUid);
      sent++;
    } catch (e) {
      if (isNetworkError(e)) return { sent, failed, offline: true };
      await markFailed(o.clientUid, errorText(e));
      failed++;
    }
  }
  return { sent, failed, offline: false };
}
