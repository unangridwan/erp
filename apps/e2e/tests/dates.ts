/** Tanggal bisnis (WIB) seperti server; `toISOString()` memberi tanggal UTC yang pada 00.00–07.00 WIB masih kemarin. */
export const businessToday = (at: Date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
