import { bigint, customType, date, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { audit, tenantId } from "./core.js";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const DMS_DOCUMENT_STATES = ["draft", "in_approval", "active", "archived"] as const;

/** Isi file (dipakai bersama antarversi/dokumen dengan sha256 yang sama). */
export const dmsBlobs = pgTable("dms_blobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  sha256: text("sha256").notNull(),
  size: bigint("size", { mode: "number" }).notNull(),
  mime: text("mime").notNull(),
  /** Isi file di Postgres (driver `db`); null bila disimpan di penyimpanan objek. */
  data: bytea("data"),
  /** Kunci objek di bucket S3 (driver `s3`). */
  storageKey: text("storage_key"),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});

export const dmsFolders = pgTable("dms_folders", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  parentId: uuid("parent_id"),
  name: text("name").notNull(),
  description: text("description"),
  access: text("access", { enum: ["company", "restricted"] })
    .notNull()
    .default("company"),
  sequence: integer("sequence").notNull().default(10),
  createdBy: uuid("created_by"),
  ...audit,
});

export const dmsFolderAccess = pgTable("dms_folder_access", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  folderId: uuid("folder_id").notNull(),
  userId: uuid("user_id"),
  roleId: uuid("role_id"),
  departmentId: uuid("department_id"),
  level: text("level", { enum: ["read", "write"] })
    .notNull()
    .default("read"),
});

export const dmsDocuments = pgTable("dms_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  folderId: uuid("folder_id").notNull(),
  number: text("number").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  kind: text("kind").notNull().default("other"),
  tags: text("tags").array().notNull().default([]),
  ownerId: uuid("owner_id"),
  currentVersionId: uuid("current_version_id"),
  issuedDate: date("issued_date"),
  validUntil: date("valid_until"),
  reviewDate: date("review_date"),
  resModel: text("res_model"),
  resId: uuid("res_id"),
  state: text("state", { enum: DMS_DOCUMENT_STATES }).notNull().default("active"),
  approvalRequestId: uuid("approval_request_id"),
  approvedVersionId: uuid("approved_version_id"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: uuid("deleted_by"),
  createdBy: uuid("created_by"),
  ...audit,
});

export const dmsVersions = pgTable("dms_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  documentId: uuid("document_id").notNull(),
  version: integer("version").notNull(),
  blobId: uuid("blob_id").notNull(),
  fileName: text("file_name").notNull(),
  note: text("note"),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});

export const dmsShares = pgTable("dms_shares", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  documentId: uuid("document_id").notNull(),
  token: text("token").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  passwordHash: text("password_hash"),
  maxDownloads: integer("max_downloads"),
  downloads: integer("downloads").notNull().default(0),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastAccessAt: timestamp("last_access_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});
