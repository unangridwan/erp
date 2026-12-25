"use client";

import { PROJECT_ROLE_LABEL, PROJECT_ROLE_VALUES, type ProjectRole } from "@erp/shared";
import { useEffect, useId, useState } from "react";
import { api, latest } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { AccessUser } from "./spaces-api";

interface Person {
  id: string;
  name: string;
  email: string;
  department: string | null;
}

/** Daftar orang + peran (pemilik/editor/lihat) dengan pencarian untuk menambah orang. */
export function PeopleRoles({
  value,
  onChange,
  disabled,
  empty,
}: {
  value: AccessUser[];
  onChange: (v: AccessUser[]) => void;
  disabled?: boolean;
  empty: string;
}) {
  const { l } = useI18n();
  const id = useId();
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    if (disabled || !q.trim()) {
      setPeople([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void latest(
        "project/people-roles",
        api<Person[]>(`/project-spaces/people?q=${encodeURIComponent(q.trim())}`),
      ).then(
        (r) => live && setPeople(r),
        () => live && setPeople([]),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, disabled]);
  const candidates = people.filter((p) => !value.some((v) => v.userId === p.id));
  return (
    <div className="stack people-roles">
      {value.length === 0 && <p className="muted">{empty}</p>}
      {value.length > 0 && (
        <ul className="people-role-list">
          {value.map((u) => (
            <li key={u.userId}>
              <span className="people-role-name">
                <strong>{u.name}</strong> <small className="muted">{u.email}</small>
              </span>
              <select
                aria-label={l(`Peran ${u.name}`, `Role of ${u.name}`)}
                value={u.role}
                disabled={disabled}
                onChange={(e) =>
                  onChange(
                    value.map((v) =>
                      v.userId === u.userId ? { ...v, role: e.target.value as ProjectRole } : v,
                    ),
                  )
                }
              >
                {PROJECT_ROLE_VALUES.map((r) => (
                  <option key={r} value={r}>
                    {l(...PROJECT_ROLE_LABEL[r])}
                  </option>
                ))}
              </select>
              {!disabled && (
                <button
                  type="button"
                  className="link"
                  aria-label={l(`Hapus ${u.name}`, `Remove ${u.name}`)}
                  onClick={() => onChange(value.filter((v) => v.userId !== u.userId))}
                >
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div className="people-add">
          <label className="field" htmlFor={id}>
            <span>{l("Tambah orang", "Add people")}</span>
            <input
              id={id}
              type="search"
              autoComplete="off"
              placeholder={l("Cari nama atau email…", "Search name or email…")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          {candidates.length > 0 && (
            <ul className="people-suggest">
              {candidates.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onChange([...value, { userId: p.id, name: p.name, email: p.email, role: "editor" }]);
                      setQ("");
                    }}
                  >
                    ＋ {p.name}{" "}
                    <small className="muted">{[p.department, p.email].filter(Boolean).join(" · ")}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
