import { defineConfig, devices } from "@playwright/test";

/**
 * Uji end-to-end browser atas build produksi (API `dist` + `next start`). Tiap spesifikasi membuat tenant sendiri lewat
 * API, jadi bisa dijalankan berulang di database yang sama. Alamat bisa diganti lewat `E2E_API` / `E2E_WEB` untuk
 * menguji server yang sudah berjalan.
 */
const API = process.env.E2E_API ?? "http://localhost:3001";
const WEB = process.env.E2E_WEB ?? "http://localhost:3000";
const ci = !!process.env.CI;

export default defineConfig({
  testDir: "tests",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  // Satu database & build bersama; tenant terpisah per spesifikasi sehingga cukup aman berjalan paralel ringan.
  workers: ci ? 2 : 1,
  retries: 0,
  forbidOnly: ci,
  reporter: ci ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: WEB,
    // Seperti perangkat pengguna; runner CI ber-UTC akan berbeda tanggal dengan server pada 00.00–07.00 WIB.
    timezoneId: "Asia/Jakarta",
    // Jejak hanya saat diminta (`--trace on`) atau di CI untuk kegagalan, agar run normal tetap ringan.
    trace: ci ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    ...devices["Desktop Chrome"],
    viewport: { width: 1366, height: 860 },
  },
  webServer: process.env.E2E_API
    ? undefined
    : [
        {
          command: "node ../api/dist/main.js",
          url: `${API}/health`,
          reuseExistingServer: !ci,
          timeout: 120_000,
          env: {
            PORT: "3001",
            JWT_SECRET: process.env.JWT_SECRET ?? "e2e-secret-yang-panjangnya-lebih-dari-32-karakter",
            ENCRYPTION_KEY: process.env.ENCRYPTION_KEY ?? "e2e-encryption-key-yang-panjangnya-lebih-dari-32",
            MAIL_TRANSPORT: "json",
            // Tiap spesifikasi mendaftarkan tenant baru dari IP yang sama.
            SIGNUP_RATE_LIMIT: "1000",
            WEB_ORIGIN: WEB,
          },
        },
        {
          command: "pnpm --filter @erp/web start",
          url: `${WEB}/login`,
          reuseExistingServer: !ci,
          timeout: 180_000,
        },
      ],
});
