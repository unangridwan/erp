"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useI18n } from "../lib/i18n";

/**
 * Keadaan kosong: pesan + tombol tindakan ("Buat … pertama" bila belum ada data, "Hapus filter" bila filter/pencarian
 * menyembunyikan semua baris).
 */
export function EmptyState({
  filtered,
  onClear,
  createHref,
  createLabel,
  message,
  compact,
}: {
  /** Ada data tetapi tidak cocok filter/pencarian. */
  filtered?: boolean;
  onClear?: () => void;
  createHref?: string;
  createLabel?: string;
  message?: ReactNode;
  compact?: boolean;
}) {
  const { l } = useI18n();
  return (
    <div className={`empty-state${compact ? " compact" : ""}`} role="status">
      <span className="empty-icon" aria-hidden>
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {filtered ? (
            <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4" />
          ) : (
            <path d="M4 13l3-8h10l3 8v6H4v-6Zm0 0h5l1 2.5h4l1-2.5h5" />
          )}
        </svg>
      </span>
      <p>
        {message ??
          (filtered
            ? l("Tidak ada data yang cocok dengan pencarian/filter.", "No rows match the search/filters.")
            : l("Belum ada data.", "No records yet."))}
      </p>
      {filtered && onClear ? (
        <button type="button" onClick={onClear}>
          {l("Hapus pencarian & filter", "Clear search & filters")}
        </button>
      ) : (
        createHref && (
          <Link className="button primary" href={createHref}>
            {createLabel ?? l("Buat baru", "Create new")}
          </Link>
        )
      )}
    </div>
  );
}
