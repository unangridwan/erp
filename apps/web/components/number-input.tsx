"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ComponentProps } from "react";
import { editGrouped, groupDigits, parseNumberInput } from "../lib/format";
import { useI18n } from "../lib/i18n";

type Props = Omit<
  ComponentProps<"input">,
  "type" | "step" | "value" | "defaultValue" | "onChange" | "min" | "max" | "ref"
> & {
  /** Nilai kanonik (titik desimal, tanpa pemisah ribuan) seperti yang dikirim ke API. */
  value: string | number | null | undefined;
  /** `e.target.value` berisi nilai kanonik, bukan teks yang diketik. */
  onChange?: (e: ChangeEvent<HTMLInputElement>) => void;
  min?: number | string;
  max?: number | string;
};

const same = (a: string, b: string) => a === b || (a !== "" && b !== "" && Number(a) === Number(b));

/**
 * Isian angka mengikuti format bahasa tampilan: "15.000" (Indonesia) = lima belas ribu, "2,5" = dua setengah. Teks
 * yang sedang diketik ditampilkan apa adanya; selain itu angka tampil dengan pemisah ribuan. Induk selalu menerima
 * nilai kanonik. Teks yang bukan angka ditandai tidak valid dan menahan submit form.
 */
export function NumberInput({ value, onChange, onBlur, min, max, readOnly, disabled, ...rest }: Props) {
  const { l, locale } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef(false);
  /** Awal seleksi sesaat sebelum isian berubah. */
  const from = useRef(0);
  /** Posisi kursor yang harus dipulihkan setelah pemisah ribuan dilepas. */
  const caret = useRef<number | null>(null);
  const current = value === null || value === undefined || Number.isNaN(value) ? "" : String(value);

  // Nilai diganti dari luar (mis. tombol +/−, form dimuat ulang) saat mengetik: teks lama tidak berlaku lagi.
  useEffect(() => {
    if (!typed.current)
      setDraft((d) => (d !== null && !same(parseNumberInput(d, locale), current) ? null : d));
  }, [current, locale]);
  useEffect(() => {
    typed.current = false;
  });

  const parsed = draft === null ? current : parseNumberInput(draft, locale);
  const n = Number(parsed);
  const problem =
    parsed === "" || readOnly || disabled
      ? ""
      : !Number.isFinite(n)
        ? l("Masukkan angka yang valid", "Enter a valid number")
        : min !== undefined && n < Number(min)
          ? l(`Minimal ${min}`, `Minimum ${min}`)
          : max !== undefined && n > Number(max)
            ? l(`Maksimal ${max}`, `Maximum ${max}`)
            : "";
  useEffect(() => ref.current?.setCustomValidity(problem), [problem]);

  useEffect(() => {
    const el = ref.current!;
    const before = () => (from.current = el.selectionStart ?? 0);
    el.addEventListener("beforeinput", before);
    return () => el.removeEventListener("beforeinput", before);
  }, []);
  useLayoutEffect(() => {
    if (caret.current !== null) ref.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  const shown = draft ?? groupDigits(current, locale);
  return (
    <input
      inputMode="decimal"
      autoComplete="off"
      {...rest}
      {...(problem ? { "aria-invalid": true } : {})}
      ref={ref}
      type="text"
      readOnly={readOnly}
      disabled={disabled}
      value={shown}
      onChange={(e) => {
        typed.current = true;
        let text = e.target.value;
        if (draft === null) {
          const edit = editGrouped(text, from.current, e.target.selectionStart ?? text.length, locale);
          if (edit.text !== text) caret.current = edit.caret;
          text = edit.text;
        }
        setDraft(text);
        const target = { value: parseNumberInput(text, locale), name: e.target.name };
        onChange?.({ ...e, target, currentTarget: target } as unknown as ChangeEvent<HTMLInputElement>);
      }}
      onBlur={(e) => {
        // Teks yang belum valid dibiarkan agar bisa diperbaiki.
        if (Number.isFinite(n)) setDraft(null);
        onBlur?.(e);
      }}
    />
  );
}
