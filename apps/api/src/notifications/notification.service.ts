import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, schema, sql, type Db } from "@erp/db";
import { pushGroupOf } from "@erp/shared";
import { currentContext } from "../common/request-context.js";
import { CONFIG, type AppConfig } from "../config.js";

export interface NotificationInput {
  kind: string;
  title: string;
  body?: string | null;
  /** Tautan relatif di aplikasi web, mis. `/hr/approvals`. */
  link?: string | null;
  companyId?: string;
}

/**
 * Notifikasi in-app per user (lonceng di bilah atas) + email & push web lewat outbox. Penerima kosong/duplikat & diri sendiri
 * diabaikan.
 */
@Injectable()
export class NotificationService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async notify(
    tx: Db,
    userIds: (string | null | undefined)[],
    input: NotificationInput,
    /** Aturan otomatis: pemilik aturan juga boleh menerima notifikasinya sendiri. */
    opts: { includeSelf?: boolean } = {},
  ) {
    const ctx = currentContext();
    const targets = [
      ...new Set(userIds.filter((u): u is string => !!u && (opts.includeSelf || u !== ctx.userId))),
    ];
    if (!targets.length) return;
    // Email dikirim job pengirim setelah transaksi selesai (outbox) untuk pengguna aktif yang mengizinkan email.
    const emailable = new Set(
      (
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(
            and(
              inArray(schema.users.id, targets),
              eq(schema.users.active, true),
              eq(schema.users.notifyEmail, true),
              eq(schema.users.kind, "human"),
            ),
          )
      ).map((u) => u.id),
    );
    // Push web: pengguna aktif yang punya langganan perangkat dan mengaktifkan kelompok notifikasi ini.
    const group = pushGroupOf(input.kind);
    const pushable = this.config.push.publicKey
      ? new Set(
          (
            await tx
              .selectDistinct({ id: schema.users.id })
              .from(schema.users)
              .innerJoin(schema.pushSubscriptions, eq(schema.pushSubscriptions.userId, schema.users.id))
              .where(
                and(
                  inArray(schema.users.id, targets),
                  eq(schema.users.active, true),
                  sql`${group} = any(${schema.users.pushKinds})`,
                ),
              )
          ).map((u) => u.id),
        )
      : new Set<string>();
    await tx.insert(schema.notifications).values(
      targets.map((userId) => ({
        emailState: emailable.has(userId) ? ("pending" as const) : null,
        pushState: pushable.has(userId) ? ("pending" as const) : null,
        companyId: input.companyId ?? ctx.companyId,
        userId,
        kind: input.kind,
        title: input.title.slice(0, 300),
        body: input.body?.slice(0, 2000) ?? null,
        link: input.link ?? null,
      })),
    );
  }
}
