import type { MetadataRoute } from "next";

/** Manifest PWA: portal karyawan bisa dipasang di ponsel/desktop dan dibuka langsung ke `/me`. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/me",
    name: "ERP — Portal Karyawan",
    short_name: "ERP",
    description: "Absensi, cuti, slip gaji, dan pekerjaan Anda dalam satu aplikasi.",
    lang: "id",
    start_url: "/me",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f4f6f9",
    theme_color: "#1f5fbf",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Pekerjaan Saya", short_name: "Pekerjaan", url: "/me/work" },
      { name: "Beranda", url: "/" },
    ],
  };
}
