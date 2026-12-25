"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { errorText } from "../../../components/pos/common";
import { useMe } from "../../../components/me-context";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { can } from "../../../lib/resources";
import { NumberInput } from "../../../components/number-input";

interface RegisterRow {
  id: string;
  name: string;
  session: { id: string; name: string; userId: string; user: string | null; openedAt: string } | null;
}

/** Daftar kasir: buka sesi (saldo awal kas) atau lanjutkan sesi yang terbuka. */
export default function PosHome() {
  const { l } = useI18n();
  const me = useMe();
  const router = useRouter();
  const [rows, setRows] = useState<RegisterRow[] | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [cash, setCash] = useState("");
  const [error, setError] = useState<string | null>(null);
  const manage = can(me.permissions, "pos.manage");
  const write = can(me.permissions, "pos.write");
  useEffect(() => {
    api<RegisterRow[]>("/pos/registers").then(setRows, (e) => setError(errorText(e)));
  }, []);

  async function open(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const s = await api<{ id: string }>("/pos/sessions", {
        method: "POST",
        body: { configId: opening, openingCash: Number(cash) || 0 },
      });
      router.push(`/pos/register/${s.id}`);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>{l("Kasir", "Point of Sale")}</h1>
        </div>
        {manage && (
          <div className="cp-right">
            <Link className="button" href="/pos/configs">
              {l("Pengaturan kasir", "Register settings")}
            </Link>
          </div>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!rows ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : !rows.length ? (
        <p className="muted">
          {l("Belum ada kasir.", "No registers yet.")}{" "}
          {manage && <Link href="/pos/configs">{l("Buat kasir", "Create a register")}</Link>}
        </p>
      ) : (
        <div className="pos-registers">
          {rows.map((r) => {
            const mine = r.session?.userId === me.userId;
            return (
              <article key={r.id} className="panel">
                <h2>{r.name}</h2>
                {r.session ? (
                  <>
                    <p className="muted small">
                      {l("Sesi terbuka", "Open session")} {r.session.name} · {r.session.user}
                    </p>
                    {mine || manage ? (
                      <div className="form-actions">
                        {mine && (
                          <Link className="button primary" href={`/pos/register/${r.session.id}`}>
                            {l("Lanjutkan", "Continue")}
                          </Link>
                        )}
                        <Link className="button" href={`/pos/sessions/${r.session.id}`}>
                          {l("Ringkasan & tutup", "Summary & close")}
                        </Link>
                      </div>
                    ) : null}
                  </>
                ) : opening === r.id ? (
                  <form className="stack" onSubmit={open}>
                    <label className="field">
                      <span>{l("Saldo awal kas di laci", "Opening cash in the drawer")}</span>
                      <NumberInput
                        className="num"
                        inputMode="decimal"
                        autoFocus
                        value={cash}
                        onChange={(e) => setCash(e.target.value)}
                      />
                    </label>
                    <div className="form-actions">
                      <button className="primary">{l("Buka kasir", "Open register")}</button>
                      <button type="button" onClick={() => setOpening(null)}>
                        {l("Batal", "Cancel")}
                      </button>
                    </div>
                  </form>
                ) : (
                  write && (
                    <button type="button" className="primary" onClick={() => setOpening(r.id)}>
                      {l("Buka sesi", "Open session")}
                    </button>
                  )
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
