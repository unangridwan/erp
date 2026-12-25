"use client";

import { CustomFieldsSection, customPayload, useCustomFields, type CustomValues } from "../custom-fields";
import { computeInvoice } from "@erp/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "../../lib/api";
import { formatDate, money, today } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { can, MOVE_TYPE_LABEL } from "../../lib/resources";
import { Chatter } from "../chatter";
import { RelatedDocuments } from "../related-documents";
import { useMe } from "../me-context";
import { RefSelect } from "../ref-select";
import { PaymentBadge, StateBadge } from "./badges";
import {
  useOptions,
  type AccountOption,
  type CurrencyOption,
  type JournalOption,
  type ProductOption,
  type TaxOption,
} from "./use-options";
import { ask, toast } from "../feedback";
import { useFormSnapshot } from "../../lib/use-form-guard";
import { NumberInput } from "../number-input";

interface MoveLine {
  id: string;
  displayType: string;
  accountId: string;
  partnerId: string | null;
  name: string | null;
  debit: string;
  credit: string;
  productId: string | null;
  quantity: string | null;
  priceUnit: string | null;
  discount: string;
  taxIds: string[];
  branchId: string | null;
  businessUnitId: string | null;
  costCenterId: string | null;
  profitCenterId: string | null;
  projectId?: string | null;
  deferralStart: string | null;
  deferralEnd: string | null;
  deferralAccountId: string | null;
  uomId?: string | null;
}
interface Move {
  id: string;
  custom?: CustomValues;
  name: string | null;
  moveType: string;
  state: string;
  journalId: string;
  date: string;
  dueDate: string | null;
  partnerId: string | null;
  ref: string | null;
  narration: string | null;
  currencyCode: string;
  amountUntaxed: string;
  amountTax: string;
  amountTotal: string;
  amountResidual: string;
  paymentState: string;
  reversedEntryId: string | null;
  autoPost: boolean;
  autoReverseDate: string | null;
  deferralSourceMoveId: string | null;
  recurringId: string | null;
  lines: MoveLine[];
}

interface InvoiceLine {
  productId: string;
  name: string;
  accountId: string;
  quantity: string;
  priceUnit: string;
  discount: string;
  taxIds: string[];
  uomId?: string;
  branchId: string;
  businessUnitId: string;
  costCenterId: string;
  profitCenterId: string;
  projectId: string;
  deferralStart: string;
  deferralEnd: string;
}
interface EntryLine {
  accountId: string;
  name: string;
  partnerId: string;
  debit: string;
  credit: string;
  branchId: string;
  businessUnitId: string;
  costCenterId: string;
  profitCenterId: string;
  projectId: string;
}

const emptyInvoiceLine = (): InvoiceLine => ({
  productId: "",
  name: "",
  accountId: "",
  quantity: "1",
  priceUnit: "0",
  discount: "0",
  taxIds: [],
  branchId: "",
  businessUnitId: "",
  costCenterId: "",
  profitCenterId: "",
  projectId: "",
  deferralStart: "",
  deferralEnd: "",
});
const emptyEntryLine = (): EntryLine => ({
  accountId: "",
  name: "",
  partnerId: "",
  debit: "",
  credit: "",
  branchId: "",
  businessUnitId: "",
  costCenterId: "",
  profitCenterId: "",
  projectId: "",
});
const orNull = (v: string) => (v === "" ? null : v);

export function MoveForm({ id, newType }: { id: string; newType: string }) {
  const me = useMe();
  const router = useRouter();
  const { l, tx, locale } = useI18n();
  const isNew = id === "new";
  const [move, setMove] = useState<Move | null>(null);
  const moveType = move?.moveType ?? newType;
  const isEntry = moveType === "entry";
  const sale = moveType.startsWith("out_");

  const accounts = useOptions<AccountOption>("/accounts");
  const taxes = useOptions<TaxOption>("/taxes");
  const journals = useOptions<JournalOption>("/journals");
  const products = useOptions<ProductOption>(isEntry ? null : "/products");
  const currencies = useOptions<CurrencyOption>("/currencies");
  const branches = useOptions<{ id: string; name: string; companyId: string }>("/branches");
  const costCenters = useOptions<{ id: string; code: string; name: string }>("/cost-centers");
  const profitCenters = useOptions<{ id: string; code: string; name: string }>("/profit-centers");
  /** Proyek aktif (kosong bila tidak punya hak proyek): biaya/pendapatan baris dibebankan ke proyek. */
  const projects = useOptions<{ id: string; code: string; name: string; state: string }>(
    "/projects?state=all",
  ).filter((p) => p.state !== "cancel");

  const [header, setHeader] = useState({
    partnerId: "",
    date: today(),
    dueDate: "",
    currencyCode: "",
    ref: "",
    narration: "",
    autoReverseDate: "",
  });
  const [invoiceLines, setInvoiceLines] = useState<InvoiceLine[]>([emptyInvoiceLine()]);
  const [custom, setCustom] = useState<CustomValues>({});
  const customDefs = useCustomFields("account_move");
  const customBody = () => (customDefs.length ? { custom: customPayload(customDefs, custom) } : {});
  const [entryLines, setEntryLines] = useState<EntryLine[]>([emptyEntryLine(), emptyEntryLine()]);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (isNew) return;
    api<Move>(`/moves/${id}`)
      .then((m) => {
        setMove(m);
        setCustom(m.custom ?? {});
        setHeader({
          partnerId: m.partnerId ?? "",
          date: m.date,
          dueDate: m.dueDate ?? "",
          currencyCode: m.currencyCode,
          ref: m.ref ?? "",
          narration: m.narration ?? "",
          autoReverseDate: m.autoReverseDate ?? "",
        });
        if (m.moveType === "entry") {
          setEntryLines(
            m.lines.map((x) => ({
              accountId: x.accountId,
              name: x.name ?? "",
              partnerId: x.partnerId ?? "",
              debit: Number(x.debit) ? x.debit : "",
              credit: Number(x.credit) ? x.credit : "",
              branchId: x.branchId ?? "",
              businessUnitId: x.businessUnitId ?? "",
              costCenterId: x.costCenterId ?? "",
              profitCenterId: x.profitCenterId ?? "",
              projectId: x.projectId ?? "",
            })),
          );
        } else {
          setInvoiceLines(
            m.lines
              .filter((x) => x.displayType === "product")
              .map((x) => ({
                productId: x.productId ?? "",
                name: x.name ?? "",
                // Baris ditangguhkan yang sudah diposting: tampilkan akun pendapatan/beban asal.
                accountId: x.deferralAccountId ?? x.accountId,
                // Buang nol desimal berlebih dari kolom numeric (2.0000 → 2).
                quantity: String(Number(x.quantity ?? 1)),
                priceUnit: String(Number(x.priceUnit ?? 0)),
                discount: String(Number(x.discount)),
                taxIds: x.taxIds,
                uomId: x.uomId ?? "",
                branchId: x.branchId ?? "",
                businessUnitId: x.businessUnitId ?? "",
                costCenterId: x.costCenterId ?? "",
                profitCenterId: x.profitCenterId ?? "",
                projectId: x.projectId ?? "",
                deferralStart: x.deferralStart ?? "",
                deferralEnd: x.deferralEnd ?? "",
              })),
          );
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [id, isNew, version]);

  const editable = (isNew || move?.state === "draft") && can(me.permissions, "accounting.write");
  // Peringatan saat meninggalkan form yang belum disimpan (tautan, tombol Kembali, tutup tab).
  useFormSnapshot({ header, invoiceLines, entryLines, custom }, move, editable);
  const usableTaxes = taxes.filter((t) => t.typeTaxUse === (sale ? "sale" : "purchase"));
  const decimals = currencies.find((c) => c.code === (header.currencyCode || "IDR"))?.decimals ?? 2;
  const accountLabel = (accountId: string) => {
    const a = accounts.find((x) => x.id === accountId);
    return a ? `${a.code} ${a.name}` : "";
  };

  const preview = useMemo(() => {
    if (isEntry) return null;
    try {
      return computeInvoice(
        invoiceLines.map((x) => ({
          quantity: x.quantity || 0,
          priceUnit: x.priceUnit || 0,
          discount: x.discount || 0,
          taxIds: x.taxIds,
        })),
        usableTaxes.map((t) => ({ id: t.id, amount: t.amount, baseRatio: t.baseRatio })),
        decimals,
      );
    } catch {
      return null;
    }
  }, [isEntry, invoiceLines, usableTaxes, decimals]);

  const entryTotals = useMemo(() => {
    const d = entryLines.reduce((s, x) => s + Number(x.debit || 0), 0);
    const c = entryLines.reduce((s, x) => s + Number(x.credit || 0), 0);
    return { debit: d, credit: c, diff: Math.round((d - c) * 100) / 100 };
  }, [entryLines]);

  function payload() {
    if (isEntry) {
      return {
        date: header.date,
        ref: orNull(header.ref),
        narration: orNull(header.narration),
        autoReverseDate: orNull(header.autoReverseDate),
        ...customBody(),
        lines: entryLines
          .filter((x) => x.accountId)
          .map((x) => ({
            accountId: x.accountId,
            name: orNull(x.name),
            partnerId: orNull(x.partnerId),
            debit: x.debit || "0",
            credit: x.credit || "0",
            branchId: orNull(x.branchId),
            businessUnitId: orNull(x.businessUnitId),
            costCenterId: orNull(x.costCenterId),
            profitCenterId: orNull(x.profitCenterId),
            projectId: orNull(x.projectId),
          })),
      };
    }
    return {
      moveType,
      partnerId: header.partnerId,
      date: header.date,
      dueDate: orNull(header.dueDate),
      currencyCode: header.currencyCode || undefined,
      ref: orNull(header.ref),
      narration: orNull(header.narration),
      ...customBody(),
      lines: invoiceLines.map((x) => ({
        productId: orNull(x.productId),
        accountId: orNull(x.accountId),
        name: x.name,
        quantity: x.quantity,
        priceUnit: x.priceUnit,
        discount: x.discount || "0",
        taxIds: x.taxIds,
        // Satuan dari pesanan (mis. Box) dipertahankan; bila hilang, e-Faktur melaporkan satuan dasar produk.
        uomId: orNull(x.uomId ?? ""),
        branchId: orNull(x.branchId),
        businessUnitId: orNull(x.businessUnitId),
        costCenterId: orNull(x.costCenterId),
        profitCenterId: orNull(x.profitCenterId),
        projectId: orNull(x.projectId),
        deferralStart: orNull(x.deferralStart),
        deferralEnd: orNull(x.deferralEnd),
      })),
    };
  }

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (e instanceof ApiError) setFieldErrors(e.fieldErrors);
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      const saved = isNew
        ? await api<Move>("/moves", { method: "POST", body: payload() })
        : await api<Move>(`/moves/${id}`, { method: "PATCH", body: payload() });
      if (isNew) router.replace(`/accounting/moves/${saved.id}`);
      else setVersion((v) => v + 1);
      toast.success(l("Draft tersimpan", "Draft saved"));
      return saved;
    });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await save();
  }

  const postMove = async () => {
    // Posting masuk buku besar dan tidak bisa diubah lagi (hanya dibalik): minta penegasan.
    const ok = await ask({
      title: l("Posting dokumen ini?", "Post this document?"),
      message: l(
        "Setelah diposting, dokumen masuk buku besar dan tidak bisa diubah atau dihapus — hanya bisa dibalik.",
        "Once posted, the document is recorded in the ledger and can no longer be edited or deleted — only reversed.",
      ),
      confirmLabel: l("Posting", "Post"),
      danger: false,
    });
    if (!ok) return;
    await run(async () => {
      await api(`/moves/${id}`, { method: "PATCH", body: payload() });
      await api(`/moves/${id}/post`, { method: "POST" });
      setVersion((v) => v + 1);
      toast.success(l("Dokumen diposting", "Document posted"));
    });
  };

  const remove = () =>
    run(async () => {
      if (!(await ask(l("Hapus draft ini?", "Delete this draft?")))) return;
      await api(`/moves/${id}`, { method: "DELETE" });
      router.replace(isEntry ? "/accounting/entries" : sale ? "/accounting/invoices" : "/accounting/bills");
    });

  const reverse = () =>
    run(async () => {
      if (!(await ask(l("Buat jurnal balik untuk dokumen ini?", "Create a reversal for this document?"))))
        return;
      const reversal = await api<Move>(`/moves/${id}/reverse`, { method: "POST", body: {} });
      router.push(`/accounting/moves/${reversal.id}`);
    });

  if (!isNew && !move) return <p className="muted">{error ?? l("Memuat…", "Loading…")}</p>;

  const title =
    move?.name ?? `${tx(MOVE_TYPE_LABEL[moveType] ?? MOVE_TYPE_LABEL.entry!)} ${l("baru", "new")}`;
  const err = (path: string) =>
    fieldErrors[path] && (
      <small className="error" role="alert">
        {fieldErrors[path]}
      </small>
    );
  const setInv = (i: number, patch: Partial<InvoiceLine>) =>
    setInvoiceLines((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setEnt = (i: number, patch: Partial<EntryLine>) =>
    setEntryLines((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <>
      <header className="toolbar form-toolbar">
        <Crumb
          to={
            (isEntry
              ? ["/accounting/entries", l("Jurnal", "Journal Entries")]
              : sale
                ? ["/accounting/invoices", l("Faktur Penjualan", "Customer Invoices")]
                : ["/accounting/bills", l("Tagihan Pemasok", "Vendor Bills")]) as [string, string]
          }
        />
        <h1>{title}</h1>
        {move && <StateBadge state={move.state} />}
        {move?.state === "posted" && !isEntry && <PaymentBadge state={move.paymentState} />}
        {editable && (
          <button
            form="page-form"
            className={isNew || !can(me.permissions, "accounting.post") ? "primary" : undefined}
            disabled={busy}
          >
            {l("Simpan draft", "Save draft")}
          </button>
        )}
        {editable && !isNew && can(me.permissions, "accounting.post") && (
          <button type="button" className="primary" disabled={busy} onClick={postMove}>
            {l("Posting", "Post")}
          </button>
        )}
        {editable && !isNew && (
          <button type="button" className="danger" disabled={busy} onClick={remove}>
            {l("Hapus", "Delete")}
          </button>
        )}
        {move?.state === "posted" &&
          can(me.permissions, "accounting.post") &&
          move.paymentState !== "reversed" && (
            <button type="button" disabled={busy} onClick={reverse}>
              {l("Balik", "Reverse")}
            </button>
          )}
      </header>
      <div className="form-layout">
        <div className="stack-wide">
          <form id="page-form" className="panel" onSubmit={onSubmit}>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}

            <fieldset disabled={!editable} className="fields">
              {!isEntry && (
                <label className="field">
                  <span>{sale ? l("Pelanggan *", "Customer *") : l("Pemasok *", "Vendor *")}</span>
                  <RefSelect
                    name="partnerId"
                    resource="partners"
                    display="name"
                    value={header.partnerId}
                    required
                    onChange={(v) => setHeader((h) => ({ ...h, partnerId: v }))}
                  />
                  {err("partnerId")}
                </label>
              )}
              <label className="field">
                <span>{l("Tanggal *", "Date *")}</span>
                <input
                  type="date"
                  required
                  value={header.date}
                  onChange={(e) => setHeader((h) => ({ ...h, date: e.target.value }))}
                />
                {err("date")}
              </label>
              {!isEntry && (
                <>
                  <label className="field">
                    <span>{l("Jatuh tempo", "Due date")}</span>
                    <input
                      type="date"
                      value={header.dueDate}
                      onChange={(e) => setHeader((h) => ({ ...h, dueDate: e.target.value }))}
                    />
                  </label>
                  <label className="field">
                    <span>{l("Mata uang", "Currency")}</span>
                    <select
                      value={header.currencyCode}
                      onChange={(e) => setHeader((h) => ({ ...h, currencyCode: e.target.value }))}
                    >
                      <option value="">{l("Mata uang perusahaan", "Company currency")}</option>
                      {currencies.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code}
                        </option>
                      ))}
                    </select>
                    {err("currencyCode")}
                  </label>
                </>
              )}
              <label className="field">
                <span>{l("Referensi", "Reference")}</span>
                <input
                  value={header.ref}
                  onChange={(e) => setHeader((h) => ({ ...h, ref: e.target.value }))}
                />
              </label>
              {isEntry && (
                <label className="field">
                  <span>{l("Balik otomatis pada", "Auto-reverse on")}</span>
                  <input
                    type="date"
                    value={header.autoReverseDate}
                    min={header.date}
                    onChange={(e) => setHeader((h) => ({ ...h, autoReverseDate: e.target.value }))}
                  />
                  <small className="muted">
                    {l(
                      "Untuk jurnal akrual: pembalik dibuat & diposting otomatis saat entri ini diposting.",
                      "For accruals: a reversal is created and posted automatically when this entry is posted.",
                    )}
                  </small>
                  {err("autoReverseDate")}
                </label>
              )}
            </fieldset>
            {move?.deferralSourceMoveId && (
              <p className="muted">
                {l("Pengakuan penangguhan dari", "Deferral recognition of")}{" "}
                <Link href={`/accounting/moves/${move.deferralSourceMoveId}`}>
                  {l("dokumen asal", "source document")}
                </Link>
              </p>
            )}
            {move?.recurringId && (
              <p className="muted">
                {l("Dibuat dari", "Generated from")}{" "}
                <Link href={`/accounting/recurring?id=${move.recurringId}`}>
                  {l("jurnal berulang", "recurring entry")}
                </Link>
              </p>
            )}
            {move?.state === "draft" && move.autoPost && (
              <p className="notice">
                {l(
                  `Draft ini diposting otomatis pada ${formatDate(move.date, locale)}.`,
                  `This draft is posted automatically on ${formatDate(move.date, locale)}.`,
                )}
              </p>
            )}

            <CustomFieldsSection
              bare
              model="account_move"
              value={custom}
              onChange={setCustom}
              editable={editable}
              recordId={isNew ? undefined : id}
              errors={fieldErrors}
              onSaved={setCustom}
            />

            <h2>{isEntry ? l("Baris jurnal", "Journal items") : l("Baris", "Lines")}</h2>
            <div className="table-wrap">
              {isEntry ? (
                <div className="table-scroll">
                  <table className="lines">
                    <thead>
                      <tr>
                        <th>{l("Akun", "Account")}</th>
                        <th>{l("Keterangan", "Label")}</th>
                        <th>{l("Partner", "Partner")}</th>
                        <th>{l("Cabang", "Branch")}</th>
                        {costCenters.length > 0 && <th>{l("Cost center", "Cost center")}</th>}
                        <th className="num">{l("Debit", "Debit")}</th>
                        <th className="num">{l("Kredit", "Credit")}</th>
                        {editable && <th />}
                      </tr>
                    </thead>
                    <tbody>
                      {entryLines.map((x, i) => (
                        <tr key={i}>
                          <td>
                            <select
                              aria-label={l("Akun", "Account")}
                              disabled={!editable}
                              value={x.accountId}
                              onChange={(e) => setEnt(i, { accountId: e.target.value })}
                            >
                              <option value="">—</option>
                              {accounts.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.code} {a.name}
                                </option>
                              ))}
                            </select>
                            {err(`lines.${i}.accountId`)}
                            {err(`lines.${i}`)}
                            {projects.length > 0 && (
                              <select
                                className="line-center"
                                disabled={!editable}
                                aria-label={l("Proyek", "Project")}
                                value={x.projectId}
                                onChange={(e) => setEnt(i, { projectId: e.target.value })}
                              >
                                <option value="">{l("Proyek: —", "Project: —")}</option>
                                {projects.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.code} {p.name}
                                  </option>
                                ))}
                              </select>
                            )}
                            {err(`lines.${i}.projectId`)}
                          </td>
                          <td>
                            <input
                              aria-label={l("Deskripsi", "Description")}
                              disabled={!editable}
                              value={x.name}
                              onChange={(e) => setEnt(i, { name: e.target.value })}
                            />
                          </td>
                          <td>
                            <RefSelect
                              name="partnerId"
                              resource="partners"
                              display="name"
                              value={x.partnerId}
                              disabled={!editable}
                              onChange={(v) => setEnt(i, { partnerId: v })}
                            />
                          </td>
                          <td>
                            <select
                              aria-label={l("Cabang", "Branch")}
                              disabled={!editable}
                              value={x.branchId}
                              onChange={(e) => setEnt(i, { branchId: e.target.value })}
                            >
                              <option value="">—</option>
                              {branches.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          {costCenters.length > 0 && (
                            <td>
                              <select
                                disabled={!editable}
                                aria-label={l("Cost center", "Cost center")}
                                value={x.costCenterId}
                                onChange={(e) => setEnt(i, { costCenterId: e.target.value })}
                              >
                                <option value="">{l("Otomatis", "Automatic")}</option>
                                {costCenters.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.code} {c.name}
                                  </option>
                                ))}
                              </select>
                              {err(`lines.${i}.costCenterId`)}
                            </td>
                          )}
                          <td>
                            <NumberInput
                              aria-label={l("Debit", "Debit")}
                              disabled={!editable}
                              className="num"
                              inputMode="decimal"
                              value={x.debit}
                              onChange={(e) =>
                                setEnt(i, { debit: e.target.value, credit: e.target.value ? "" : x.credit })
                              }
                            />
                          </td>
                          <td>
                            <NumberInput
                              aria-label={l("Kredit", "Credit")}
                              disabled={!editable}
                              className="num"
                              inputMode="decimal"
                              value={x.credit}
                              onChange={(e) =>
                                setEnt(i, { credit: e.target.value, debit: e.target.value ? "" : x.debit })
                              }
                            />
                          </td>
                          {editable && (
                            <td>
                              <button
                                type="button"
                                className="link"
                                onClick={() => setEntryLines((r) => r.filter((_, j) => j !== i))}
                                aria-label={l("Hapus baris", "Remove line")}
                              >
                                ✕
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={costCenters.length > 0 ? 5 : 4}>
                          {editable && (
                            <button
                              type="button"
                              className="link"
                              onClick={() => setEntryLines((r) => [...r, emptyEntryLine()])}
                            >
                              + {l("Tambah baris", "Add line")}
                            </button>
                          )}
                          {entryTotals.diff !== 0 && (
                            <span className="error">
                              {" "}
                              {l("Selisih", "Difference")}: {money(entryTotals.diff, locale)}
                            </span>
                          )}
                        </td>
                        <td className="num">{money(entryTotals.debit, locale)}</td>
                        <td className="num">{money(entryTotals.credit, locale)}</td>
                        {editable && <td />}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="lines">
                    <thead>
                      <tr>
                        <th>{l("Produk", "Product")}</th>
                        <th>{l("Deskripsi *", "Description *")}</th>
                        <th>{l("Akun", "Account")}</th>
                        <th className="num">{l("Qty", "Qty")}</th>
                        <th className="num">{l("Harga", "Price")}</th>
                        <th className="num">{l("Disk %", "Disc %")}</th>
                        <th>{l("Pajak", "Taxes")}</th>
                        <th className="num">{l("Subtotal", "Subtotal")}</th>
                        {editable && <th />}
                      </tr>
                    </thead>
                    <tbody>
                      {invoiceLines.map((x, i) => (
                        <tr key={i}>
                          <td>
                            <select
                              aria-label={l("Produk", "Product")}
                              disabled={!editable}
                              value={x.productId}
                              onChange={(e) => {
                                const p = products.find((pr) => pr.id === e.target.value);
                                setInv(i, {
                                  productId: e.target.value,
                                  ...(p
                                    ? { name: x.name || p.name, priceUnit: sale ? p.salePrice : p.cost }
                                    : {}),
                                });
                              }}
                            >
                              <option value="">—</option>
                              {products.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.sku} {p.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              aria-label={l("Deskripsi", "Description")}
                              disabled={!editable}
                              required
                              value={x.name}
                              onChange={(e) => setInv(i, { name: e.target.value })}
                            />
                            {err(`lines.${i}.name`)}
                            {(editable || x.deferralStart) && (
                              <div className="deferral-dates">
                                <span className="muted">{l("Ditangguhkan", "Deferred")}</span>
                                <input
                                  type="date"
                                  disabled={!editable}
                                  aria-label={l("Mulai penangguhan", "Deferral start")}
                                  value={x.deferralStart}
                                  onChange={(e) => setInv(i, { deferralStart: e.target.value })}
                                />
                                <span aria-hidden>–</span>
                                <input
                                  type="date"
                                  disabled={!editable}
                                  aria-label={l("Akhir penangguhan", "Deferral end")}
                                  value={x.deferralEnd}
                                  min={x.deferralStart || undefined}
                                  onChange={(e) => setInv(i, { deferralEnd: e.target.value })}
                                />
                              </div>
                            )}
                            {err(`lines.${i}.deferralStart`)}
                            {err(`lines.${i}.deferralEnd`)}
                          </td>
                          <td>
                            <select
                              aria-label={l("Akun", "Account")}
                              disabled={!editable}
                              value={x.accountId}
                              onChange={(e) => setInv(i, { accountId: e.target.value })}
                            >
                              <option value="">{l("Bawaan jurnal", "Journal default")}</option>
                              {accounts.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.code} {a.name}
                                </option>
                              ))}
                            </select>
                            {err(`lines.${i}.accountId`)}
                            {sale
                              ? profitCenters.length > 0 && (
                                  <select
                                    className="line-center"
                                    disabled={!editable}
                                    aria-label={l("Profit center", "Profit center")}
                                    value={x.profitCenterId}
                                    onChange={(e) => setInv(i, { profitCenterId: e.target.value })}
                                  >
                                    <option value="">
                                      {l("Profit center: otomatis", "Profit center: automatic")}
                                    </option>
                                    {profitCenters.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.code} {c.name}
                                      </option>
                                    ))}
                                  </select>
                                )
                              : costCenters.length > 0 && (
                                  <select
                                    className="line-center"
                                    disabled={!editable}
                                    aria-label={l("Cost center", "Cost center")}
                                    value={x.costCenterId}
                                    onChange={(e) => setInv(i, { costCenterId: e.target.value })}
                                  >
                                    <option value="">
                                      {l("Cost center: otomatis", "Cost center: automatic")}
                                    </option>
                                    {costCenters.map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.code} {c.name}
                                      </option>
                                    ))}
                                  </select>
                                )}
                            {projects.length > 0 && (
                              <select
                                className="line-center"
                                disabled={!editable}
                                aria-label={l("Proyek", "Project")}
                                value={x.projectId}
                                onChange={(e) => setInv(i, { projectId: e.target.value })}
                              >
                                <option value="">{l("Proyek: —", "Project: —")}</option>
                                {projects.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.code} {p.name}
                                  </option>
                                ))}
                              </select>
                            )}
                            {err(`lines.${i}.costCenterId`)}
                            {err(`lines.${i}.profitCenterId`)}
                            {err(`lines.${i}.projectId`)}
                          </td>
                          <td>
                            <NumberInput
                              aria-label={l("Kuantitas", "Quantity")}
                              disabled={!editable}
                              className="num short"
                              inputMode="decimal"
                              value={x.quantity}
                              onChange={(e) => setInv(i, { quantity: e.target.value })}
                            />
                          </td>
                          <td>
                            <NumberInput
                              aria-label={l("Harga satuan", "Unit price")}
                              disabled={!editable}
                              className="num"
                              inputMode="decimal"
                              value={x.priceUnit}
                              onChange={(e) => setInv(i, { priceUnit: e.target.value })}
                            />
                            {err(`lines.${i}.priceUnit`)}
                          </td>
                          <td>
                            <NumberInput
                              aria-label={l("Diskon %", "Discount %")}
                              disabled={!editable}
                              className="num short"
                              inputMode="decimal"
                              value={x.discount}
                              onChange={(e) => setInv(i, { discount: e.target.value })}
                            />
                          </td>
                          <td>
                            <div className="tax-picks">
                              {usableTaxes.map((t) => (
                                <label key={t.id} title={t.name}>
                                  <input
                                    type="checkbox"
                                    disabled={!editable}
                                    checked={x.taxIds.includes(t.id)}
                                    onChange={(e) =>
                                      setInv(i, {
                                        taxIds: e.target.checked
                                          ? [...x.taxIds, t.id]
                                          : x.taxIds.filter((tid) => tid !== t.id),
                                      })
                                    }
                                  />{" "}
                                  {t.name}
                                </label>
                              ))}
                            </div>
                            {err(`lines.${i}.taxIds`)}
                          </td>
                          <td className="num">
                            {preview ? money(preview.lines[i]?.subtotal, locale, decimals) : ""}
                          </td>
                          {editable && (
                            <td>
                              <button
                                type="button"
                                className="link"
                                disabled={invoiceLines.length === 1}
                                onClick={() => setInvoiceLines((r) => r.filter((_, j) => j !== i))}
                                aria-label={l("Hapus baris", "Remove line")}
                              >
                                ✕
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {!isEntry && editable && (
              <button
                type="button"
                className="link"
                onClick={() => setInvoiceLines((r) => [...r, emptyInvoiceLine()])}
              >
                + {l("Tambah baris", "Add line")}
              </button>
            )}

            {!isEntry && preview && (
              <dl className="totals">
                <dt>{l("Subtotal", "Untaxed amount")}</dt>
                <dd>{money(preview.amountUntaxed, locale, decimals)}</dd>
                {preview.taxes.map((t) => (
                  <div key={t.taxId} className="contents">
                    <dt>
                      {usableTaxes.find((x) => x.id === t.taxId)?.name}
                      <small className="muted"> · DPP {money(t.taxBase, locale, decimals)}</small>
                    </dt>
                    <dd>{money(t.amount, locale, decimals)}</dd>
                  </div>
                ))}
                <dt>
                  <strong>{l("Total", "Total")}</strong>
                </dt>
                <dd>
                  <strong>
                    {header.currencyCode || ""} {money(preview.amountTotal, locale, decimals)}
                  </strong>
                </dd>
                {move?.state === "posted" && (
                  <>
                    <dt>{l("Sisa tagihan (mata uang perusahaan)", "Amount due (company currency)")}</dt>
                    <dd>{money(move.amountResidual, locale)}</dd>
                  </>
                )}
              </dl>
            )}
          </form>

          {move?.state === "posted" &&
            !isEntry &&
            Number(move.amountResidual) > 0 &&
            can(me.permissions, "accounting.post") && (
              <PaymentPanel move={move} journals={journals} onDone={() => setVersion((v) => v + 1)} />
            )}

          {move && move.lines.length > 0 && (
            <section className="panel">
              <h2>{l("Jurnal akuntansi", "Journal items")}</h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{l("Akun", "Account")}</th>
                      <th>{l("Keterangan", "Label")}</th>
                      <th className="num">{l("Debit", "Debit")}</th>
                      <th className="num">{l("Kredit", "Credit")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {move.lines.map((x) => (
                      <tr key={x.id}>
                        <td>{accountLabel(x.accountId)}</td>
                        <td className="wrap">{x.name}</td>
                        <td className="num">{Number(x.debit) ? money(x.debit, locale) : ""}</td>
                        <td className="num">{Number(x.credit) ? money(x.credit, locale) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {move?.state === "posted" && move.lines.some((x) => x.deferralAccountId) && (
            <DeferralSchedule moveId={move.id} version={version} />
          )}
          {move && <RelatedDocuments model="account_move" id={move.id} version={version} />}
        </div>
        {move && <Chatter model="account_move" id={move.id} version={version} labels={{}} />}
      </div>
    </>
  );
}

function PaymentPanel({
  move,
  journals,
  onDone,
}: {
  move: Move;
  journals: JournalOption[];
  onDone: () => void;
}) {
  const { l } = useI18n();
  const cashJournals = journals.filter((j) => j.journalType === "bank" || j.journalType === "cash");
  const [journalId, setJournalId] = useState("");
  const [amount, setAmount] = useState(move.amountResidual);
  const [date, setDate] = useState(today());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inbound = move.moveType === "out_invoice" || move.moveType === "in_refund";

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/payments", {
        method: "POST",
        body: {
          paymentType: inbound ? "inbound" : "outbound",
          partnerId: move.partnerId,
          journalId: journalId || cashJournals[0]?.id,
          amount,
          date,
          moveIds: [move.id],
        },
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={submit}>
      <h2>{inbound ? l("Terima pembayaran", "Register payment") : l("Bayar tagihan", "Pay bill")}</h2>
      <div className="fields">
        <label className="field">
          <span>{l("Jurnal kas/bank", "Bank/cash journal")}</span>
          <select value={journalId} onChange={(e) => setJournalId(e.target.value)}>
            {cashJournals.map((j) => (
              <option key={j.id} value={j.id}>
                {j.code} — {j.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{l("Jumlah (mata uang perusahaan)", "Amount (company currency)")}</span>
          <NumberInput
            className="num"
            inputMode="decimal"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{l("Tanggal", "Date")}</span>
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <button className="primary" disabled={busy}>
        {l("Catat pembayaran", "Create payment")}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

interface DeferralRow {
  id: string;
  name: string | null;
  date: string;
  state: string;
  amount: string | null;
}

/** Jadwal pengakuan pendapatan/biaya ditangguhkan sebuah faktur/tagihan. */
function DeferralSchedule({ moveId, version }: { moveId: string; version: number }) {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<DeferralRow[] | null>(null);
  useEffect(() => {
    api<DeferralRow[]>(`/moves/${moveId}/deferrals`).then(setRows, () => setRows([]));
  }, [moveId, version]);
  if (!rows) return null;
  const recognized = rows.filter((r) => r.state === "posted").reduce((t, r) => t + Number(r.amount ?? 0), 0);
  const total = rows.reduce((t, r) => t + Number(r.amount ?? 0), 0);
  return (
    <section className="panel">
      <h2>{l("Jadwal pengakuan penangguhan", "Deferral recognition schedule")}</h2>
      <p className="muted">
        {l(
          `Diakui ${money(recognized, locale)} dari ${money(total, locale)}. Jurnal draft diposting otomatis saat tanggalnya tiba.`,
          `Recognized ${money(recognized, locale)} of ${money(total, locale)}. Draft entries are posted automatically on their date.`,
        )}
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{l("Tanggal", "Date")}</th>
              <th>{l("Entri", "Entry")}</th>
              <th>{l("Status", "Status")}</th>
              <th className="num">{l("Jumlah", "Amount")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{formatDate(r.date, locale)}</td>
                <td>
                  <Link href={`/accounting/moves/${r.id}`}>{r.name ?? l("Draft", "Draft")}</Link>
                </td>
                <td>{r.state === "posted" ? l("Diposting", "Posted") : l("Terjadwal", "Scheduled")}</td>
                <td className="num">{money(r.amount, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Tautan kembali ke daftar asal dokumen. */
function Crumb({ to: [href, label] }: { to: [string, string] }) {
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      <Link href={href}>{label}</Link>
      <span aria-hidden>/</span>
    </nav>
  );
}
