"use client";

import { useI18n } from "../../lib/i18n";
import { useProjectTree } from "./spaces-api";

/** Pilih ruang & folder proyek (hanya ruang yang bisa diubah pengguna). */
export function PlaceFields({
  spaceId,
  folderId,
  onChange,
  disabled,
}: {
  spaceId: string;
  folderId: string;
  onChange: (place: { spaceId: string; folderId: string }) => void;
  disabled?: boolean;
}) {
  const { l } = useI18n();
  const tree = useProjectTree();
  const spaces = (tree?.spaces ?? []).filter((s) => s.role >= 2 || s.id === spaceId);
  const chosen = spaceId || spaces.find((s) => s.isDefault)?.id || "";
  const folders = (tree?.folders ?? []).filter((f) => f.spaceId === chosen);
  return (
    <>
      <label className="field">
        <span>{l("Ruang", "Space")}</span>
        <select
          value={chosen}
          disabled={disabled || !tree}
          onChange={(e) => onChange({ spaceId: e.target.value, folderId: "" })}
        >
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.privacy === "private" ? "🔒 " : ""}
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {folders.length > 0 && (
        <label className="field">
          <span>{l("Folder", "Folder")}</span>
          <select
            value={folderId}
            disabled={disabled}
            onChange={(e) => onChange({ spaceId: chosen, folderId: e.target.value })}
          >
            <option value="">{l("Tanpa folder", "No folder")}</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
