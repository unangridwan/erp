"use client";

import { useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { Modal, toast } from "../feedback";
import { errorText } from "./common";
import { projectTreeChanged, type SpaceDetail, type SpaceRow } from "./spaces-api";

const COLORS = ["#2563eb", "#0d9488", "#16a34a", "#b45309", "#dc2626", "#9333ea", "#db2777", "#475569"];

/** Buat atau ubah ruang: nama, ikon, warna, dan siapa yang bisa melihat. */
export function SpaceDialog({
  space,
  onClose,
  onSaved,
}: {
  space?: SpaceRow;
  onClose: () => void;
  onSaved: (s: SpaceDetail) => void;
}) {
  const { l } = useI18n();
  const [name, setName] = useState(space?.name ?? "");
  const [icon, setIcon] = useState(space?.icon ?? "");
  const [color, setColor] = useState(space?.color ?? COLORS[0]!);
  const [privacy, setPrivacy] = useState(space?.privacy ?? "company");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await api<SpaceDetail>(space ? `/project-spaces/${space.id}` : "/project-spaces", {
        method: space ? "PUT" : "POST",
        body: { name: name.trim(), icon: icon.trim() || null, color, privacy },
      });
      projectTreeChanged();
      onSaved(s);
    } catch (err) {
      toast.error(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={space ? l("Ubah ruang", "Edit space") : l("Ruang baru", "New space")}
      onClose={onClose}
    >
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span>{l("Nama ruang *", "Space name *")}</span>
          <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>{l("Ikon (emoji, opsional)", "Icon (emoji, optional)")}</span>
          <input maxLength={16} value={icon} onChange={(e) => setIcon(e.target.value)} />
        </label>
        <fieldset className="color-picks">
          <legend>{l("Warna", "Color")}</legend>
          {COLORS.map((c, i) => (
            <button
              key={c}
              type="button"
              className="space-color"
              style={{ background: c }}
              aria-pressed={color === c}
              aria-label={l(`Warna ${i + 1}`, `Color ${i + 1}`)}
              onClick={() => setColor(c)}
            >
              {color === c ? "✓" : ""}
            </button>
          ))}
        </fieldset>
        {!space?.isDefault && (
          <fieldset className="radio-set">
            <legend>{l("Siapa yang bisa melihat", "Who can see it")}</legend>
            <label className="check">
              <input
                type="radio"
                name="privacy"
                checked={privacy === "company"}
                onChange={() => setPrivacy("company")}
              />{" "}
              {l("Semua pengguna proyek di perusahaan", "All project users in the company")}
            </label>
            <label className="check">
              <input
                type="radio"
                name="privacy"
                checked={privacy === "private"}
                onChange={() => setPrivacy("private")}
              />{" "}
              🔒 {l("Privat: hanya anggota ruang", "Private: space members only")}
            </label>
          </fieldset>
        )}
        <div className="form-actions">
          <button className="primary" disabled={busy || !name.trim()}>
            {space ? l("Simpan", "Save") : l("Buat ruang", "Create space")}
          </button>
          <button type="button" className="link" onClick={onClose}>
            {l("Batal", "Cancel")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
