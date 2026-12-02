"use client";

import { POS_PAYMENT_KIND_LABEL, POS_PAYMENT_KIND_VALUES } from "@erp/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { errorText } from "../../../../components/pos/common";
import { RefSelect } from "../../../../components/ref-select";
import { useMe } from "../../../../components/me-context";
import { api } from "../../../../lib/api";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

interface Config {
  id: string;
  name: string;
  warehouseId: string;
  journalId: string | null;
  pricesIncludeTax: boolean;
  partnerId: string | null;
  differenceAccountId: string | null;
  receiptHeader: string | null;
  receiptFooter: string | null;
  active: boolean;
}
interface Method {
  id?: string | null;
  name: string;
  kind: (typeof POS_PAYMENT_KIND_VALUES)[number];
  journalId: string;
  sequence: number;
  active: boolean;
}
const empty: Omit<Config, "id"> = {
  name: "",
  warehouseId: "",
  journalId: null,
  pricesIncludeTax: true,
  partnerId: null,
  differenceAccountId: null,
  receiptHeader: null,
  receiptFooter: "Terima kasih atas kunjungan Anda",
  active: true,
};

/** Pengaturan kasir: gudang, harga termasuk pajak, pelanggan umum, akun selisih kas, struk, dan metode bayar. */
export default function PosConfigsPage() {
  const { l } = useI18n();
  const me = useMe();
  const manage = can(me.permissions, "pos.manage");
  const [rows, setRows] = useState<Config[]>([]);
  const [form, setForm] = useState<(Omit<Config, "id"> & { id?: string }) | null>(null);
  const [methods, setMethods] = useState<Method[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const load = useCallback(
    () =>
      api<{ items: Config[] }>("/pos-configs?limit=200").then(
        (r) => setRows(r.items),
        (e) => setError(errorText(e)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function edit(c: Config | null) {
    setError(null);
    setSaved(false);
    setForm(c ? { ...c } : { ...empty });
    setMethods(c ? await api<Method[]>(`/pos-configs/${c.id}/payment-methods`) : []);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(null);
    setSaved(false);
    try {
      const { id, ...body } = form;
      const c = await api<Config>(id ? `/pos-configs/${id}` : "/pos-configs", {
        method: id ? "PATCH" : "POST",
        body,
      });
      const ms = await api<Method[]>(`/pos-configs/${c.id}/payment-methods`, {
        method: "PUT",
        body: { methods: methods.map((m, i) => ({ ...m, sequence: (i + 1) * 10 })) },
      });
      setForm({ ...c });
      setMethods(ms);
      setSaved(true);
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const set = <K extends keyof Config>(k: K, v: Config[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>{l("Pengaturan kasir", "Register settings")}</h1>
        </div>
        {manage && (
          <div className="cp-right">
            <button type="button" className="primary" onClick={() => edit(null)}>
              {l("Kasir baru", "New register")}
            </button>
          </div>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{l("Nama", "Name")}</th>
              <th>{l("Harga", "Prices")}</th>
              <th>{l("Status", "Status")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td>
                  {manage ? (
                    <button type="button" className="link" onClick={() => edit(c)}>
                      {c.name}
                    </button>
                  ) : (
                    c.name
                  )}
                </td>
                <td>
                  {c.pricesIncludeTax
                    ? l("Termasuk pajak", "Tax included")
                    : l("Belum termasuk pajak", "Tax excluded")}
                </td>
                <td>{c.active ? l("Aktif", "Active") : l("Nonaktif", "Inactive")}</td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={3} className="muted">
                  {l("Belum ada kasir.", "No registers yet.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {form && (
        <form className="panel stack" onSubmit={save}>
          <h2>{form.id ? form.name : l("Kasir baru", "New register")}</h2>
          <div className="inline-panel">
            <label className="field">
              <span>{l("Nama kasir *", "Register name *")}</span>
              <input required value={form.name} onChange={(e) => set("name", e.target.value)} />
            </label>
            <label className="field">
              <span>{l("Gudang stok *", "Stock warehouse *")}</span>
              <RefSelect
                name="warehouseId"
                resource="warehouses"
                display="name"
                required
                value={form.warehouseId}
                onChange={(v) => set("warehouseId", v)}
              />
            </label>
            <label className="field">
              <span>{l("Pelanggan umum", "Walk-in customer")}</span>
              <RefSelect
                name="partnerId"
                resource="partners"
                display="name"
                value={form.partnerId ?? ""}
                onChange={(v) => set("partnerId", v || null)}
              />
            </label>
            <label className="field">
              <span>{l("Akun selisih kas", "Cash difference account")}</span>
              <RefSelect
                name="differenceAccountId"
                resource="accounts"
                display="name"
                value={form.differenceAccountId ?? ""}
                onChange={(v) => set("differenceAccountId", v || null)}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.pricesIncludeTax}
                onChange={(e) => set("pricesIncludeTax", e.target.checked)}
              />
              {l("Harga jual produk sudah termasuk pajak", "Product sale prices include tax")}
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => set("active", e.target.checked)}
              />
              {l("Aktif", "Active")}
            </label>
          </div>
          <div className="inline-panel">
            <label className="field">
              <span>{l("Kepala struk", "Receipt header")}</span>
              <textarea
                rows={2}
                value={form.receiptHeader ?? ""}
                onChange={(e) => set("receiptHeader", e.target.value || null)}
              />
            </label>
            <label className="field">
              <span>{l("Kaki struk", "Receipt footer")}</span>
              <textarea
                rows={2}
                value={form.receiptFooter ?? ""}
                onChange={(e) => set("receiptFooter", e.target.value || null)}
              />
            </label>
          </div>

          <h3>{l("Metode pembayaran", "Payment methods")}</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{l("Nama", "Name")}</th>
                  <th>{l("Jenis", "Type")}</th>
                  <th>{l("Jurnal kas/bank", "Cash/bank journal")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {methods.map((m, i) => {
                  const up = (patch: Partial<Method>) =>
                    setMethods((ms) => ms.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  return (
                    <tr key={m.id ?? `new-${i}`}>
                      <td>
                        <input
                          aria-label={l("Nama", "Name")}
                          required
                          value={m.name}
                          onChange={(e) => up({ name: e.target.value })}
                        />
                      </td>
                      <td>
                        <select
                          aria-label={l("Jenis", "Type")}
                          value={m.kind}
                          onChange={(e) => up({ kind: e.target.value as Method["kind"] })}
                        >
                          {POS_PAYMENT_KIND_VALUES.map((k) => (
                            <option key={k} value={k}>
                              {l(...POS_PAYMENT_KIND_LABEL[k])}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <RefSelect
                          name="journalId"
                          resource="journals"
                          display="name"
                          required
                          value={m.journalId}
                          onChange={(v) => up({ journalId: v })}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="link danger"
                          onClick={() => setMethods((ms) => ms.filter((_, j) => j !== i))}
                        >
                          {l("Hapus", "Remove")}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            className="link"
            onClick={() =>
              setMethods((ms) => [
                ...ms,
                {
                  name: ms.length ? "QRIS" : "Tunai",
                  kind: ms.length ? "qris" : "cash",
                  journalId: "",
                  sequence: 10,
                  active: true,
                },
              ])
            }
          >
            + {l("Tambah metode", "Add method")}
          </button>
          <div className="form-actions">
            <button className="primary">{l("Simpan", "Save")}</button>
            <button type="button" onClick={() => setForm(null)}>
              {l("Tutup", "Close")}
            </button>
            {saved && <span className="muted">{l("Tersimpan.", "Saved.")}</span>}
          </div>
        </form>
      )}
    </>
  );
}
