"use client";

import { useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { setErrorUser } from "./error-reporting";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const TOKEN_KEY = "erp.token";
const REFRESH_KEY = "erp.refresh";
const COMPANY_KEY = "erp.company";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Penyimpanan tidak tersedia (mode privat); sesi hanya berlaku di tab ini.
  }
}

export interface Session {
  token: string;
  refreshToken: string;
}

/** Cache tingkat modul (definisi field kustom, jenis kontrak, …) yang harus dibuang saat sesi berganti. */
const sessionResetHooks = new Set<() => void>();
export function onSessionReset(fn: () => void) {
  sessionResetHooks.add(fn);
  return () => sessionResetHooks.delete(fn);
}
const resetSessionCaches = () => sessionResetHooks.forEach((fn) => fn());

export const session = {
  token: () => read(TOKEN_KEY),
  set: (s: Session) => {
    // Login baru (bukan perpanjangan token): data cache milik sesi sebelumnya tidak boleh terbawa.
    if (!read(TOKEN_KEY)) resetSessionCaches();
    write(TOKEN_KEY, s.token);
    write(REFRESH_KEY, s.refreshToken);
  },
  companyId: () => read(COMPANY_KEY),
  setCompanyId: (id: string | null) => write(COMPANY_KEY, id),
  clear: () => {
    write(TOKEN_KEY, null);
    write(REFRESH_KEY, null);
    write(COMPANY_KEY, null);
    setErrorUser(null);
    resetSessionCaches();
  },
  async logout() {
    const refreshToken = read(REFRESH_KEY);
    session.clear();
    if (refreshToken) await rawFetch("/auth/logout", "POST", { refreshToken }).catch(() => undefined);
  },
};

/**
 * Dokumen yang sedang dibuka bisa milik perusahaan lain dari yang aktif (dari pencarian, notifikasi, atau tautan).
 * Selama halamannya terbuka, permintaan API memakai perusahaan dokumen itu: daftar akun, pajak, departemen, dan aksi
 * lanjutannya harus dari perusahaan yang sama. Perusahaan aktif tab lain tidak berubah.
 */
let openDoc: { recordId: string; companyId: string } | null = null;
/** Dokumen yang tidak bisa dibuka dalam konteks perusahaannya (hak hanya ada di perusahaan aktif). */
const keepActive = new Set<string>();
let myCompanies = new Set<string>();
const docListeners = new Set<() => void>();

const setOpenDoc = (doc: typeof openDoc) => {
  openDoc = doc;
  docListeners.forEach((fn) => fn());
};
const docCompany = (pathname: string) =>
  openDoc && pathname.includes(openDoc.recordId) ? openDoc.companyId : null;

/** Perusahaan untuk header `X-Company-Id`: milik dokumen yang sedang dibuka, atau perusahaan aktif. */
export const requestCompanyId = (): string | null =>
  (typeof window === "undefined" ? null : docCompany(window.location.pathname)) ?? read(COMPANY_KEY);

/** Perusahaan yang boleh dibuka pengguna (dari `/auth/me`). */
export const setMyCompanies = (ids: string[]) => {
  myCompanies = new Set(ids);
};

/** Perusahaan pemilik dokumen di halaman ini bila berbeda dari perusahaan aktif. */
export function useDocCompany(): string | null {
  const pathname = usePathname();
  const doc = useSyncExternalStore(
    (fn) => {
      docListeners.add(fn);
      return () => docListeners.delete(fn);
    },
    () => openDoc,
    () => null,
  );
  return doc ? docCompany(pathname) : null;
}

/** Id dokumen bila `path` adalah detail dokumen halaman yang sedang dibuka (`/moves/<id>`; aset: `/assets/<id>/schedule`). */
function pageRecord(path: string): string | null {
  if (typeof window === "undefined") return null;
  const id = path.match(/^\/(?!auth\/)[^?]*\/([0-9a-f]{8}-[0-9a-f-]{27})(?:\/schedule)?(?:\?|$)/)?.[1];
  return id && window.location.pathname.includes(id) ? id : null;
}

function noteDocCompany(path: string, data: unknown) {
  const recordId = pageRecord(path);
  const companyId = (data as { companyId?: unknown } | null)?.companyId;
  if (!recordId || keepActive.has(recordId) || typeof companyId !== "string") return;
  if (companyId === requestCompanyId() || !myCompanies.has(companyId)) return;
  setOpenDoc(companyId === read(COMPANY_KEY) ? null : { recordId, companyId });
}

/**
 * Dokumen tidak ada di perusahaan aktif: cari di perusahaan lain milik pengguna (mis. dibuka dari notifikasi). Hak akses
 * tetap diperiksa server untuk tiap perusahaan.
 */
const searched = new Map<string, Promise<string | null>>();
function findDocCompany(path: string, recordId: string): Promise<string | null> {
  const known = searched.get(recordId);
  if (known) return known;
  const others = [...myCompanies].filter((id) => id !== read(COMPANY_KEY)).slice(0, 20);
  const result = Promise.all(
    others.map((id) =>
      rawFetch(path, "GET", undefined, id).then(
        (res) => {
          // Isinya tidak dipakai; tanpa ini permintaan dianggap masih berjalan.
          void res.body?.cancel();
          return res.ok ? id : null;
        },
        () => null,
      ),
    ),
  ).then((found) => found.find((id) => id !== null) ?? null);
  searched.set(recordId, result);
  // Hanya untuk permintaan yang bersamaan; dibuka lagi nanti berarti dicari lagi.
  void result.finally(() => searched.delete(recordId));
  return result;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fieldErrors: Record<string, string> = {},
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function rawFetch(path: string, method: string, body?: unknown, company?: string): Promise<Response> {
  // Pesan error API mengikuti bahasa tampilan.
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Accept-Language": read("erp.locale") === "en" ? "en" : "id",
  };
  const token = read(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;
  const companyId = company ?? (path.startsWith("/auth/") ? read(COMPANY_KEY) : requestCompanyId());
  if (companyId) headers["X-Company-Id"] = companyId;
  return fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Endpoint publik / pemeriksa kode: 401 di sini berarti kredensial atau kode salah, bukan sesi kedaluwarsa. */
const PUBLIC_AUTH = new Set([
  "/auth/login",
  "/auth/signup",
  "/auth/refresh",
  "/auth/logout",
  "/auth/invitation",
  "/auth/accept-invite",
  "/auth/password/forgot",
  "/auth/password/reset",
  "/auth/2fa/enable",
  "/auth/2fa/disable",
]);

/** Hasil perpanjangan sesi: "network" = server tak terjangkau (sesi mungkin masih berlaku, jangan logout). */
type RefreshResult = "ok" | "expired" | "network";

/** Satu refresh berjalan untuk semua request yang gagal 401 bersamaan (dalam tab ini). */
let refreshing: Promise<RefreshResult> | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function doRefresh(): Promise<RefreshResult> {
  const used = read(REFRESH_KEY);
  if (!used) return "expired";
  for (let attempt = 0; attempt < 3; attempt++) {
    // Tab lain sudah memperbarui sesi (refresh token berotasi): pakai hasilnya, jangan kirim token lama lagi —
    // server menganggap pemakaian ulang sebagai pencurian dan mencabut semua sesi.
    const current = read(REFRESH_KEY);
    if (current !== used) return current ? "ok" : "expired";
    const res = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: used }),
    }).catch(() => null);
    if (res?.ok) {
      session.set((await res.json()) as Session);
      return "ok";
    }
    // Gagal jaringan / dibatasi / server error: coba lagi sebentar lagi; 4xx lain berarti sesi memang berakhir.
    if (res && res.status !== 429 && res.status < 500) return "expired";
    await sleep(1000 * (attempt + 1));
  }
  return "network";
}

function refreshSession(): Promise<RefreshResult> {
  refreshing ??= (async () => {
    // Kunci lintas tab: hanya satu tab yang memutar refresh token pada satu waktu.
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    return locks ? locks.request("erp.refresh", doRefresh) : doRefresh();
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

// Tab lain mengganti perusahaan aktif atau keluar: muat ulang tab ini agar data & penyimpanan tidak tercampur.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === COMPANY_KEY && e.newValue && e.oldValue && e.newValue !== e.oldValue)
      window.location.reload();
    if (e.key === TOKEN_KEY && e.oldValue && !e.newValue && !window.location.pathname.startsWith("/login"))
      window.location.href = "/login";
  });
}

const en = () => read("erp.locale") === "en";

/** Pesan untuk status HTTP tanpa pesan dari server (mis. 502 dari proxy berupa halaman HTML). */
function statusMessage(status: number): string {
  if (status === 0)
    return en()
      ? "Cannot reach the server. Check your connection and try again."
      : "Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.";
  if (status >= 500)
    return en()
      ? "The server is temporarily unavailable. Please try again shortly."
      : "Server sedang tidak tersedia. Coba lagi sebentar lagi.";
  if (status === 403) return en() ? "You do not have access to this." : "Anda tidak punya akses untuk ini.";
  if (status === 404) return en() ? "Data not found." : "Data tidak ditemukan.";
  if (status === 429)
    return en() ? "Too many requests. Please wait a moment." : "Terlalu banyak permintaan. Tunggu sebentar.";
  return en() ? `Request failed (${status}).` : `Permintaan gagal (${status}).`;
}

/** Request ke API dengan token & perusahaan aktif; access token kedaluwarsa diperbarui otomatis sekali. */
export async function apiRaw(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  const method = init.method ?? "GET";
  const isPublic = PUBLIC_AUTH.has(path);
  // Galat jaringan dari browser ("Failed to fetch", "Load failed", …) diganti pesan yang bisa dipahami pengguna.
  const send = () =>
    rawFetch(path, method, init.body).catch(() => {
      throw new ApiError(0, statusMessage(0));
    });
  let res = await send();
  if (res.status !== 401 || isPublic) return res;
  const refreshed = await refreshSession();
  if (refreshed === "ok") res = await send();
  // Hanya sesi yang benar-benar berakhir yang dikeluarkan; gangguan jaringan sesaat tidak menghapus form yang terisi.
  if (refreshed === "expired" && typeof window !== "undefined") {
    session.clear();
    // Kembali ke halaman semula setelah masuk lagi.
    const here = window.location.pathname + window.location.search;
    window.location.href = here.startsWith("/login") ? "/login" : `/login?next=${encodeURIComponent(here)}`;
  }
  return res;
}

/** POST yang sedang berjalan atau baru saja berhasil, menurut isi permintaannya. */
const recentPosts = new Map<string, { done: boolean; result: Promise<unknown> }>();
/** Jeda setelah POST berhasil saat permintaan yang sama persis masih dianggap klik ganda. */
const REPEAT_WINDOW = 800;

/**
 * Cegah data ganda karena klik ganda: POST yang sama persis (alamat, isi, perusahaan) selagi yang pertama berjalan
 * atau tepat setelah berhasil memakai hasil yang pertama. Permintaan yang gagal boleh langsung diulang, dan perubahan
 * data lain di antaranya mengakhiri jeda.
 */
export function oncePerClick<T>(key: string | null, send: () => Promise<T>): Promise<T> {
  for (const [k, entry] of recentPosts) if (entry.done && k !== key) recentPosts.delete(k);
  if (key === null) return send();
  const found = recentPosts.get(key);
  if (found) return found.result as Promise<T>;
  const result = send();
  const entry = { done: false, result };
  recentPosts.set(key, entry);
  const forget = () => {
    if (recentPosts.get(key) === entry) recentPosts.delete(key);
  };
  result.then(() => {
    entry.done = true;
    setTimeout(forget, REPEAT_WINDOW);
  }, forget);
  return result;
}

const newest = new Map<string, Promise<unknown>>();
/**
 * Hasil permintaan terbaru untuk `key` (satu tempat pemanggilan). Filter yang diganti cepat bisa membuat jawaban lama
 * datang belakangan; jawaban lama itu diganti hasil permintaan terbaru agar layar tidak menampilkan data filter lain.
 */
export function latest<T>(key: string, request: Promise<T>): Promise<T> {
  const follow = () => newest.get(key) as Promise<T>;
  const run: Promise<T> = request.then(
    (value) => (newest.get(key) === run ? value : follow()),
    (error) => {
      if (newest.get(key) === run) throw error;
      return follow();
    },
  );
  newest.set(key, run);
  return run;
}

export function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? "GET";
  if (method === "GET") return request<T>(path, init);
  const key = method === "POST" ? `${requestCompanyId()} ${path} ${JSON.stringify(init.body) ?? ""}` : null;
  return oncePerClick(key, () => request<T>(path, init));
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await apiRaw(path, init);
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  const isRead = (init.method ?? "GET") === "GET";
  if (!res.ok) {
    const recordId = isRead && (res.status === 403 || res.status === 404) ? pageRecord(path) : null;
    if (recordId && recordId === openDoc?.recordId) {
      // Dokumen hanya bisa dibuka lewat hak di perusahaan aktif: kembali ke perusahaan aktif untuk halaman ini.
      keepActive.add(recordId);
      setOpenDoc(null);
    } else if (recordId && !keepActive.has(recordId)) {
      const companyId = await findDocCompany(path, recordId);
      if (companyId && pageRecord(path)) {
        setOpenDoc({ recordId, companyId });
        return request<T>(path, init);
      }
    }
    const errors = (data.errors ?? []) as { path: string; message: string }[];
    const fieldErrors = Object.fromEntries(errors.map((e) => [e.path, e.message]));
    const message =
      typeof data.message === "string" && data.message ? data.message : statusMessage(res.status);
    throw new ApiError(res.status, message, fieldErrors, data);
  }
  if (isRead) noteDocCompany(path, data);
  return data as T;
}

export interface Me {
  tenantId: string;
  userId: string;
  name: string;
  email: string;
  twoFactorEnabled: boolean;
  platformAdmin: boolean;
  permissions: string[];
  companies: { id: string; code: string; name: string; isDefault: boolean }[];
  activeCompanyId: string;
  subscription: {
    planCode: string;
    planName: string;
    status: "trialing" | "active" | "past_due" | "cancelling" | "expired" | "suspended";
    writable: boolean;
    modules: string[];
    maxUsers: number | null;
    maxCompanies: number | null;
  };
}

const NEXT_KEY = "erp.next";

/** Tujuan setelah login (`?next=`): hanya path internal, bukan URL luar. */
export function safeNext(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  return value;
}

/** Simpan tujuan setelah login yang melewati penyedia identitas (SSO) — kembali lewat /login/sso. */
export const pendingNext = {
  set(value: string | null) {
    try {
      if (value) sessionStorage.setItem(NEXT_KEY, value);
      else sessionStorage.removeItem(NEXT_KEY);
    } catch {
      // Penyimpanan tidak tersedia: setelah SSO kembali ke beranda.
    }
  },
  take(): string | null {
    try {
      const value = sessionStorage.getItem(NEXT_KEY);
      sessionStorage.removeItem(NEXT_KEY);
      return safeNext(value);
    } catch {
      return null;
    }
  },
};
