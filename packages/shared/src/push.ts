import { z } from "zod";

/**
 * Notifikasi push web: kelompok notifikasi yang bisa dipilih pengguna untuk dikirim ke perangkatnya (Web Push API +
 * service worker), di samping lonceng in-app & email.
 */
export const PUSH_GROUPS = ["approval", "mention", "reminder", "alert", "other"] as const;
export type PushGroup = (typeof PUSH_GROUPS)[number];

export const PUSH_GROUP_LABELS: Record<PushGroup, [string, string]> = {
  approval: ["Persetujuan yang menunggu saya", "Approvals waiting for me"],
  mention: ["Sebutan & komentar di dokumen", "Mentions & document comments"],
  reminder: [
    "Pengingat (serah terima, ulang tahun & masa kerja)",
    "Reminders (handoffs, birthdays & work anniversaries)",
  ],
  alert: ["Peringatan dini", "Early-warning alerts"],
  other: ["Notifikasi lainnya", "Other notifications"],
};

export const DEFAULT_PUSH_GROUPS: PushGroup[] = ["approval", "mention", "reminder", "alert"];

/** Kelompok push untuk jenis notifikasi (`notifications.kind`). */
export function pushGroupOf(kind: string): PushGroup {
  if (kind.startsWith("approval")) return "approval";
  if (kind === "mention" || kind === "comment") return "mention";
  if (kind === "handoff_reminder" || kind === "celebration") return "reminder";
  if (kind === "alert") return "alert";
  return "other";
}

/** Langganan dari `PushSubscription.toJSON()` di browser. */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(1000)
    .refine((v) => v.startsWith("https://"), "Endpoint push harus https"),
  keys: z.object({
    p256dh: z.string().min(20).max(200),
    auth: z.string().min(8).max(100),
  }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const pushUnsubscribeSchema = z.object({ endpoint: z.string().max(1000) });
