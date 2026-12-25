"use client";

import { LIST_LOAD_LIMIT } from "@erp/shared";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";

type Row = Record<string, unknown>;

/** Dropdown untuk field relasi (many2one). Memuat hingga 200 opsi dari resource rujukan. */
export function RefSelect(props: {
  name: string;
  resource: string;
  display: string;
  valueKey?: string;
  value: string;
  required?: boolean;
  disabled?: boolean;
  /** Saring opsi yang ditampilkan (mis. hanya kontak pelanggan). */
  filter?: (row: Record<string, unknown>) => boolean;
  /** Bila tidak dibungkus `<label>`. */
  ariaLabel?: string;
  /** Teks pilihan kosong, mis. "Semua" pada filter. */
  emptyLabel?: string;
  onChange: (value: string) => void;
}) {
  const { l } = useI18n();
  const [options, setOptions] = useState<Row[] | null>(null);
  const key = props.valueKey ?? "id";

  useEffect(() => {
    api<{ items: Row[] } | Row[]>(
      `/${props.resource}${props.resource.includes("?") ? "&" : "?"}limit=${LIST_LOAD_LIMIT}`,
    )
      .then((data) => setOptions(Array.isArray(data) ? data : data.items))
      .catch(() => setOptions([]));
  }, [props.resource]);

  const shown = (options ?? []).filter((o) => !props.filter || props.filter(o));
  // Nilai tersimpan yang tidak ada di pilihan (masih dimuat, nonaktif, atau milik perusahaan lain) jangan tampak kosong.
  const missing = !!props.value && !shown.some((o) => String(o[key]) === props.value);
  return (
    <select
      name={props.name}
      aria-label={props.ariaLabel}
      value={props.value}
      required={props.required}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.target.value)}
    >
      <option value="">{props.emptyLabel ?? "—"}</option>
      {missing && (
        <option value={props.value}>
          {options ? l("(tidak ada di daftar pilihan)", "(not in the list)") : l("Memuat…", "Loading…")}
        </option>
      )}
      {shown.map((o) => (
        <option key={String(o[key])} value={String(o[key])}>
          {String(o[props.display])}
        </option>
      ))}
    </select>
  );
}
