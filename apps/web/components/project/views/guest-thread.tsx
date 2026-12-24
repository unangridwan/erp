"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { toast } from "../../feedback";
import { errorText } from "../common";

interface Thread {
  visible: boolean;
  guests: number;
  canReply: boolean;
  messages: { id: string; message: string; createdAt: string; author: string; fromGuest: boolean }[];
}

/** Tampilkan tugas ke tamu portal & percakapan dengan pelanggan (terpisah dari komentar internal). */
export function GuestThread({
  taskId,
  version,
  disabled,
  onToggle,
}: {
  taskId: string;
  version: number;
  disabled: boolean;
  onToggle: (visible: boolean) => void;
}) {
  const { l, locale } = useI18n();
  const [t, setT] = useState<Thread | null>(null);
  const [text, setText] = useState("");
  const load = useCallback(() => {
    void api<Thread>(`/project-tasks/${taskId}/guest-thread`).then(setT, () => setT(null));
  }, [taskId]);
  useEffect(load, [load, version]);
  // Tanpa tamu di proyek & belum pernah dibagikan: tidak perlu ditampilkan.
  if (!t || (!t.guests && !t.visible && !t.messages.length)) return null;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      setT(
        await api<Thread>(`/project-tasks/${taskId}/guest-thread`, {
          method: "POST",
          body: { message: text.trim() },
        }),
      );
      setText("");
    } catch (err) {
      toast.error(errorText(err));
    }
  };
  return (
    <section className="task-section guest-thread">
      <h3>{l("Pelanggan (portal)", "Customer (portal)")}</h3>
      <label className="check">
        <input
          type="checkbox"
          checked={t.visible}
          disabled={disabled}
          onChange={() => onToggle(!t.visible)}
        />{" "}
        {l("Tampilkan ke tamu", "Show to guests")}
      </label>
      {t.messages.length > 0 && (
        <ul className="plain-list ticket-thread">
          {t.messages.map((m) => (
            <li key={m.id} className={`ticket-message${m.fromGuest ? " ticket-customer" : ""}`}>
              <strong>{m.author}</strong>{" "}
              <small className="muted">
                {m.fromGuest && `${l("pelanggan", "customer")} · `}
                {new Date(m.createdAt).toLocaleString(locale === "id" ? "id-ID" : "en-GB", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </small>
              <div className="pre-wrap">{m.message}</div>
            </li>
          ))}
        </ul>
      )}
      {t.canReply && (
        <form className="stack" onSubmit={send}>
          <label className="field">
            <span>
              {l("Balas pelanggan (terlihat di portal)", "Reply to customer (visible in the portal)")}
            </span>
            <textarea rows={2} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div>
            <button disabled={!text.trim()}>{l("Kirim ke pelanggan", "Send to customer")}</button>
          </div>
        </form>
      )}
    </section>
  );
}
