import { expect, test as base, type Page } from "@playwright/test";

export const API = process.env.E2E_API ?? "http://localhost:3001";

export interface Tenant {
  slug: string;
  token: string;
  refreshToken: string;
  email: string;
  password: string;
  /** Panggil API sebagai admin tenant; melempar galat bila status bukan 2xx. */
  call: <T = unknown>(path: string, method?: string, body?: unknown) => Promise<T>;
  /** Unggah isi berkas mentah (DMS). */
  upload: <T = unknown>(path: string, data: Buffer) => Promise<T>;
}

let seq = 0;

/** Daftarkan tenant baru (perusahaan kosong + bagan akun) untuk satu spesifikasi. */
export async function createTenant(prefix: string, companyName = "PT Uji E2E"): Promise<Tenant> {
  const slug = `${prefix}-${Date.now().toString(36)}-${++seq}${Math.random().toString(36).slice(2, 6)}`;
  const email = "admin@example.com";
  const password = "Rahasia-E2E-2026";
  const res = await fetch(`${API}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tenantSlug: slug, companyName, name: "Admin E2E", email, password }),
  });
  if (!res.ok) throw new Error(`signup ${res.status} ${await res.text()}`);
  const s = (await res.json()) as { token: string; refreshToken: string };
  const call = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 500)}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  const upload = async <T>(path: string, data: Buffer): Promise<T> => {
    const r = await fetch(`${API}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${s.token}` },
      body: new Uint8Array(data),
    });
    if (!r.ok) throw new Error(`upload ${path} ${r.status} ${await r.text()}`);
    return (await r.json()) as T;
  };
  return { slug, token: s.token, refreshToken: s.refreshToken, email, password, call, upload };
}

/** Masuk tanpa melewati form login (token disuntikkan ke penyimpanan lokal seperti setelah login). */
export async function signIn(page: Page, t: Pick<Tenant, "token" | "refreshToken">) {
  await page.goto("/login");
  await page.evaluate(
    ({ token, refresh }) => {
      localStorage.setItem("erp.token", token);
      localStorage.setItem("erp.refresh", refresh);
    },
    { token: t.token, refresh: t.refreshToken },
  );
}

/** PDF satu halaman minimal yang valid (untuk unggah dokumen). */
export function samplePdf(text: string) {
  const body = `BT /F1 14 Tf 40 760 Td (${text.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj ET`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${body.length}>>\nstream\n${body}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj${o}endobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/**
 * `test` dengan pemeriksaan global: gagal bila halaman melempar galat JavaScript atau API membalas ≥ 500 selama tes.
 * `tenant` membuat tenant baru per tes.
 */
export const test = base.extend<{ tenant: Tenant; problems: string[] }>({
  problems: async ({ page }, use, info) => {
    const problems: string[] = [];
    const trail: string[] = [];
    page.on("framenavigated", (f) => f === page.mainFrame() && trail.push(`buka ${f.url()}`));
    page.on("response", (r) => {
      if (r.url().startsWith(API)) trail.push(`${r.status()} ${r.request().method()} ${r.url()}`);
    });
    page.on("requestfailed", (r) => trail.push(`gagal ${r.url()} ${r.failure()?.errorText ?? ""}`));
    page.on("pageerror", (e) => problems.push(`pageerror di ${page.url()}: ${e.message}`));
    page.on("response", (r) => {
      if (r.status() >= 500) problems.push(`${r.status()} ${r.request().method()} ${r.url()}`);
    });
    await use(problems);
    // Keadaan halaman langsung di log, agar kegagalan yang jarang muncul bisa ditelusuri tanpa mengunduh trace.
    if (info.status !== info.expectedStatus) {
      const text = await page.evaluate(() => document.body.innerText).catch((e: Error) => e.message);
      console.log([`[${info.title}] ${page.url()}`, text.slice(0, 600), ...trail.slice(-30)].join("\n"));
    }
    expect(problems, "galat halaman / API 5xx selama tes").toEqual([]);
  },
  // eslint-disable-next-line no-empty-pattern -- fixture Playwright wajib berupa destrukturisasi objek.
  tenant: async ({}, use, info) => {
    await use(
      await createTenant(
        info.title
          .toLowerCase()
          .replace(/[^a-z]+/g, "")
          .slice(0, 10) || "e2e",
      ),
    );
  },
});
export { expect };

/** Lebar konten melebihi viewport (meluap ke samping). */
export const overflowX = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
