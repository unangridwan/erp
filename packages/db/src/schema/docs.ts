import { boolean, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { audit, tenantId } from "./core.js";

/** Halaman Docs/Wiki: milik perusahaan (`projectId` null) atau proyek; bertingkat lewat `parentId`. */
export const docPages = pgTable("doc_pages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  companyId: uuid("company_id").notNull(),
  projectId: uuid("project_id"),
  spaceId: uuid("space_id"),
  parentId: uuid("parent_id"),
  title: text("title").notNull().default(""),
  icon: text("icon"),
  content: jsonb("content").$type<{ type: string; content?: unknown[]; [k: string]: unknown }>().notNull(),
  contentText: text("content_text").notNull().default(""),
  mentionIds: uuid("mention_ids").array().notNull().default([]),
  sequence: integer("sequence").notNull().default(10),
  isTemplate: boolean("is_template").notNull().default(false),
  locked: boolean("locked").notNull().default(false),
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
  ...audit,
  archivedAt: timestamp("archived_at", { withTimezone: true }),
});

export const docPageVersions = pgTable("doc_page_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  pageId: uuid("page_id").notNull(),
  title: text("title").notNull(),
  content: jsonb("content").$type<{ type: string; content?: unknown[]; [k: string]: unknown }>().notNull(),
  manual: boolean("manual").notNull().default(false),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});

export const docPageFavorites = pgTable("doc_page_favorites", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  userId: uuid("user_id").notNull(),
  pageId: uuid("page_id").notNull(),
  createdAt: audit.createdAt,
});

/** Gambar yang ditempel di halaman; isi di `dms_blobs`. */
export const docPageFiles = pgTable("doc_page_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: tenantId(),
  pageId: uuid("page_id").notNull(),
  blobId: uuid("blob_id").notNull(),
  fileName: text("file_name").notNull(),
  createdBy: uuid("created_by"),
  createdAt: audit.createdAt,
});
