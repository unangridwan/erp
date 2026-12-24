import { ApiError } from "../../lib/api";

export const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

export const num = (v: string | number | null | undefined) => (v == null || v === "" ? 0 : Number(v));

/** Senin dari minggu tanggal `iso` (YYYY-MM-DD, kalender lokal). */
export function mondayOf(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  const shift = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - shift * 864e5).toISOString().slice(0, 10);
}
export const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface Project {
  id: string;
  code: string;
  name: string;
  partnerId: string | null;
  partnerName: string | null;
  managerId: string | null;
  managerName: string | null;
  dateStart: string | null;
  dateEnd: string | null;
  state: "draft" | "active" | "on_hold" | "done" | "cancel";
  budgetHours: string | null;
  budgetCost: string | null;
  billingType: "none" | "time_material" | "fixed" | "milestone";
  billRate: string | null;
  fixedPrice: string | null;
  productId: string | null;
  branchId: string | null;
  businessUnitId: string | null;
  profitCenterId: string | null;
  description: string | null;
  canManage?: boolean;
  canEdit?: boolean;
  privacy?: "space" | "private";
  favorite?: boolean;
  space?: { id: string; name: string } | null;
  folder?: { id: string; name: string } | null;
  isTemplate?: boolean;
  members?: {
    id: string;
    employeeId: string;
    name: string;
    employeeNumber: string;
    role: string | null;
    costRate: string | null;
    billRate: string | null;
  }[];
}

export const STATE_CLASS: Record<string, string> = {
  draft: "state-draft",
  active: "state-sale",
  on_hold: "state-sent",
  done: "state-posted",
  cancel: "state-cancel",
  submitted: "state-sent",
  approved: "state-posted",
  rejected: "state-cancel",
};
