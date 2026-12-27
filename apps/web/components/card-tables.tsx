"use client";

import { useCardTables } from "../lib/use-card-tables";

/** Untuk layout server (portal pelanggan): tabel di dalamnya menjadi kartu di ponsel. */
export function CardTables() {
  useCardTables();
  return null;
}
