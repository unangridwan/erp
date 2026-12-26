"use client";

import { effectivePermissions, type AccessLevel } from "@erp/shared";
import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

type Text2 = readonly [string, string];
export interface CatalogModule {
  key: string;
  label: Text2;
  levels: AccessLevel[];
  features: { key: string; label: Text2; restricted?: boolean }[];
  specials: { code: string; label: Text2 }[];
}
export interface RoleTemplate {
  code: string;
  name: Text2;
  description: Text2;
  permissions: string[];
}
export interface Catalog {
  modules: CatalogModule[];
  adminOnly: string[];
  templates: RoleTemplate[];
}

export const LEVEL_LABEL: Record<AccessLevel, Text2> = {
  read: ["Lihat", "View"],
  export: ["Ekspor", "Export"],
  write: ["Ubah", "Edit"],
  delete: ["Hapus", "Delete"],
  manage: ["Kelola", "Manage"],
};

export function useCatalog() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  useEffect(() => {
    void api<Catalog>("/permissions/catalog").then(setCatalog, () => setCatalog(null));
  }, []);
  return catalog;
}

/** Label manusiawi sebuah kode hak (Modul › Fitur › Aksi). */
export function usePermissionLabel(catalog: Catalog | null) {
  const { l } = useI18n();
  return (code: string) => {
    if (code === "*") return l("Administrator penuh (semua hak)", "Full administrator (all permissions)");
    const [m, a, b] = code.split(".");
    const mod = catalog?.modules.find((x) => x.key === m);
    if (!mod) return code;
    const special = mod.specials.find((s) => s.code === code);
    if (special) return `${l(...mod.label)} › ${l(...special.label)}`;
    const feature = b ? mod.features.find((f) => f.key === a) : null;
    const level = (b ?? a) as AccessLevel;
    const lv = LEVEL_LABEL[level] ? l(...LEVEL_LABEL[level]) : level;
    return feature ? `${l(...mod.label)} › ${l(...feature.label)} › ${lv}` : `${l(...mod.label)} › ${lv}`;
  };
}

/** Semua kode yang bisa dipilih (untuk hak khusus per akun). */
export function permissionOptions(catalog: Catalog) {
  return catalog.modules.flatMap((m) => [
    ...m.levels.map((lv) => `${m.key}.${lv}`),
    ...m.specials.map((s) => s.code),
    ...m.features.flatMap((f) => m.levels.map((lv) => `${m.key}.${f.key}.${lv}`)),
  ]);
}

/**
 * Matriks modul × fitur × aksi. Mode edit (peran): centang menyimpan kode; kotak yang sudah tercakup hak modul tampil
 * tercentang & terkunci. Mode baca (hak efektif): `value` = hak efektif, `sources` = asal hak yang tampil saat kotaknya
 * disentuh/diklik (juga sebagai tooltip).
 */
export function PermissionMatrix({
  catalog,
  value,
  onChange,
  sources,
  denied,
}: {
  catalog: Catalog;
  value: string[];
  onChange?: (next: string[]) => void;
  sources?: Record<string, string[]>;
  denied?: string[];
}) {
  const { l } = useI18n();
  const permissionLabel = usePermissionLabel(catalog);
  const [query, setQuery] = useState("");
  /** Kode hak yang asalnya sedang ditampilkan. */
  const [asked, setAsked] = useState<string | null>(null);
  const admin = value.includes("*");
  const implied = useMemo(
    () =>
      new Set(
        onChange
          ? effectivePermissions({ roles: [{ permissions: value, companyId: null }], overrides: [] }, "_")
          : value,
      ),
    [value, onChange],
  );
  const selected = new Set(value);
  const toggle = (code: string, on: boolean) => {
    if (!onChange) return;
    onChange(on ? [...new Set([...value, code])] : value.filter((c) => c !== code));
  };
  const holds = (code: string) => admin || implied.has(code);
  /** Asal hak; kode yang punya sumber tetapi tidak efektif berarti dicabut khusus. Kosong = memang tidak diberikan. */
  const origin = (code: string): string[] => {
    const from = sources?.[code] ?? (admin ? sources?.["*"] : undefined);
    if (!holds(code) && (from || denied?.includes(code)))
      return [l("Dicabut khusus untuk akun ini", "Revoked for this account")];
    return (from ?? []).map((s) => {
      const [, kind, name] = /^(role|grant):(.*)$/.exec(s) ?? [];
      if (kind === "role") return `${l("Peran", "Role")}: ${name}`;
      if (kind === "grant") return `${l("Hak khusus", "Grant")}: ${permissionLabel(name!)}`;
      return s;
    });
  };
  /** Satu kotak hak beserta tulisannya; di tabel fitur tulisannya hanya tampil di layar kecil. */
  const cell = (code: string, text: string) => {
    const has = holds(code);
    if (sources) {
      const from = origin(code);
      const mark = (
        <span className={`perm-mark${has ? " on" : from.length ? " off" : ""}`} aria-hidden="true">
          {has ? "✓" : from.length ? "✕" : ""}
        </span>
      );
      const state = has ? l("ya", "yes") : l("tidak", "no");
      if (!from.length)
        return (
          <span className="perm-cell">
            {mark}
            <span className="perm-text">{text}</span>
            <span className="sr-only">{state}</span>
          </span>
        );
      return (
        <button
          type="button"
          className="perm-cell"
          aria-label={`${permissionLabel(code)}: ${state}`}
          aria-expanded={asked === code}
          title={from.join("\n")}
          onClick={() => setAsked(asked === code ? null : code)}
        >
          {mark}
          <span className="perm-text">{text}</span>
        </button>
      );
    }
    return (
      <label className="perm-cell">
        <input
          type="checkbox"
          aria-label={permissionLabel(code)}
          checked={has}
          disabled={!onChange || admin || (has && !selected.has(code))}
          onChange={(e) => toggle(code, e.target.checked)}
        />
        <span className="perm-text">{text}</span>
      </label>
    );
  };
  /** Keterangan asal hak, bila yang ditanyakan ada di antara `codes`. */
  const why = (codes: string[]) => {
    if (!asked || !codes.includes(asked)) return null;
    const from = origin(asked);
    if (!from.length) return null;
    return (
      <span className="perm-why" role="status">
        <strong>{permissionLabel(asked).split(" › ").slice(1).join(" › ")}</strong> — {from.join(" · ")}
      </span>
    );
  };
  const q = query.trim().toLowerCase();
  const modules = catalog.modules.filter(
    (m) =>
      !q ||
      l(...m.label)
        .toLowerCase()
        .includes(q) ||
      m.features.some((f) =>
        l(...f.label)
          .toLowerCase()
          .includes(q),
      ),
  );
  return (
    <div className="perm-matrix">
      {admin && (
        <p className="notice">
          {l("Administrator penuh: semua hak.", "Full administrator: all permissions.")}
        </p>
      )}
      <input
        className="perm-search"
        placeholder={l("Cari modul atau fitur…", "Search module or feature…")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {modules.map((m) => (
        <details key={m.key} open={!!q}>
          <summary>
            <strong>{l(...m.label)}</strong>
            <span className="perm-levels">
              {m.levels.map((lv) => (
                <Fragment key={lv}>{cell(`${m.key}.${lv}`, l(...LEVEL_LABEL[lv]))}</Fragment>
              ))}
            </span>
            {why(m.levels.map((lv) => `${m.key}.${lv}`))}
          </summary>
          {m.specials.length > 0 && (
            <div className="perm-specials">
              {m.specials.map((s) => (
                <Fragment key={s.code}>
                  {cell(s.code, l(...s.label))}
                  {why([s.code])}
                </Fragment>
              ))}
            </div>
          )}
          {m.features.length > 0 && (
            <div className="table-wrap">
              <table className="perm-table">
                <thead>
                  <tr>
                    <th>{l("Fitur", "Feature")}</th>
                    {m.levels.map((lv) => (
                      <th key={lv} className="num">
                        {l(...LEVEL_LABEL[lv])}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {m.features.map((f) => {
                    const note = why(m.levels.map((lv) => `${m.key}.${f.key}.${lv}`));
                    return (
                      <Fragment key={f.key}>
                        <tr>
                          <td>
                            {l(...f.label)}
                            {f.restricted && (
                              <small className="muted" style={{ display: "block" }}>
                                {l(
                                  "Data sensitif: tidak ikut hak lihat/ubah modul, hanya hak kelola atau dicentang di sini",
                                  "Sensitive data: not included in module view/edit, only manage or ticked here",
                                )}
                              </small>
                            )}
                          </td>
                          {m.levels.map((lv) => (
                            <td key={lv} className="num">
                              {cell(`${m.key}.${f.key}.${lv}`, l(...LEVEL_LABEL[lv]))}
                            </td>
                          ))}
                        </tr>
                        {note && (
                          <tr className="perm-note">
                            <td colSpan={m.levels.length + 1}>{note}</td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </details>
      ))}
    </div>
  );
}
