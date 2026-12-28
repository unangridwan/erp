/** Kunci penyimpanan tema pilihan pengguna. */
export const THEME_KEY = "erp.theme";

/**
 * Skrip kecil yang dijalankan di <head> sebelum halaman digambar, agar tema pilihan langsung berlaku tanpa kedip.
 * "system" (bawaan) tidak memasang atribut sehingga CSS mengikuti prefers-color-scheme.
 *
 * Jangan dipindah ke modul "use client": layout akar akan menerima rujukan ke berkas JS, bukan teksnya. <head> lalu
 * menunggu berkas itu saat hidrasi, dan bila selesai di saat yang salah React mencocokkan isi <body> dengan isi <head>
 * (galat #418 yang jarang muncul).
 */
export const THEME_INIT_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;
