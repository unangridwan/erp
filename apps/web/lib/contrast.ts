/** Warna teks (putih atau gelap) yang paling terbaca di atas warna `#rrggbb` pilihan pengguna. */
export function textOn(hex: string | null | undefined): string | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "");
  if (!m) return undefined;
  const [r, g, b] = m.slice(1).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Kontras terhadap putih vs #111827 (luminans ± 0,009).
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.059 ? "#fff" : "#111827";
}
