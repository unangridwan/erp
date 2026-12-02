"use client";

import { useRef, useState } from "react";
import { useI18n } from "../../lib/i18n";

/** Area tarik & lepas berkas (juga klik untuk memilih); banyak berkas sekaligus. */
export function DropZone({
  onFiles,
  disabled,
  multiple = true,
  label,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  multiple?: boolean;
  label?: string;
}) {
  const { l } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`drop-zone${over ? " over" : ""}${disabled ? " disabled" : ""}`}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      onClick={() => !disabled && input.current?.click()}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          input.current?.click();
        }
      }}
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled && e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
      }}
    >
      <span>
        {label ??
          l(
            "Tarik & lepas berkas di sini, atau klik untuk memilih",
            "Drag & drop files here, or click to choose",
          )}
      </span>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </div>
  );
}
