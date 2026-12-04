"use client";

import {
  applyTaskFilter,
  defaultViewConfig,
  sortTasks,
  viewConfigSchema,
  type ProjectViewKind,
} from "@erp/shared";
import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import Link from "next/link";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { AuthImage } from "../auth-image";
import type { Board } from "../project/views/types";

/** Data halaman untuk node view (sub-halaman, dsb.). */
export interface DocEditorContextValue {
  pageId?: string;
  childPages: { id: string; title: string; icon: string | null }[];
}
export const DocEditorContext = createContext<DocEditorContextValue>({ childPages: [] });

const TONE_ICON: Record<string, string> = { info: "ℹ️", success: "✅", warning: "⚠️", danger: "⛔" };
const TONES = Object.keys(TONE_ICON);

function CalloutView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const tone = String(node.attrs.tone ?? "info");
  const { l } = useI18n();
  return (
    <NodeViewWrapper className={`doc-callout tone-${tone}`} data-callout={tone}>
      <button
        type="button"
        className="doc-callout-icon"
        contentEditable={false}
        disabled={!editor.isEditable}
        title={l("Ganti jenis catatan", "Change callout type")}
        aria-label={l("Ganti jenis catatan", "Change callout type")}
        onClick={() => updateAttributes({ tone: TONES[(TONES.indexOf(tone) + 1) % TONES.length] })}
      >
        {TONE_ICON[tone] ?? "ℹ️"}
      </button>
      <NodeViewContent className="doc-callout-body" />
    </NodeViewWrapper>
  );
}

/** Kotak catatan berwarna (info/sukses/peringatan/bahaya) berisi blok. */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      tone: {
        default: "info",
        parseHTML: (el) => el.getAttribute("data-callout") ?? "info",
        renderHTML: (a) => ({ "data-callout": a.tone }),
      },
    };
  },
  parseHTML: () => [{ tag: "div[data-callout]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { class: "doc-callout" }), 0],
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView);
  },
});

function ImageView({ node, selected }: ReactNodeViewProps) {
  const { l } = useI18n();
  const fileId = String(node.attrs.fileId ?? "");
  return (
    <NodeViewWrapper className={`doc-image${selected ? " selected" : ""}`} data-drag-handle>
      {fileId ? (
        <AuthImage
          path={`/docs/files/${fileId}`}
          alt={String(node.attrs.alt ?? "")}
          fallback={
            <span className="muted">{l("Gambar tidak bisa dimuat", "Image could not be loaded")}</span>
          }
        />
      ) : null}
    </NodeViewWrapper>
  );
}

/** Gambar yang diunggah ke halaman (dimuat lewat API dengan token). */
export const DocImage = Node.create({
  name: "docImage",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return { fileId: { default: null }, alt: { default: null }, width: { default: null } };
  },
  parseHTML: () => [{ tag: "figure[data-doc-image]" }],
  renderHTML: ({ HTMLAttributes }) => ["figure", mergeAttributes(HTMLAttributes, { "data-doc-image": "" })],
  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
});

function ProjectTasksView({ node, selected }: ReactNodeViewProps) {
  const { l } = useI18n();
  const projectId = String(node.attrs.projectId ?? "");
  const viewId = node.attrs.viewId ? String(node.attrs.viewId) : null;
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const [project, setProject] = useState<{ name: string; code: string } | null>(null);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    void Promise.all([
      api<Board>(`/projects/${projectId}/tasks`),
      api<{ name: string; code: string }>(`/projects/${projectId}`),
    ]).then(
      ([b, p]) => {
        if (!alive) return;
        setBoard(b);
        setProject(p);
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [projectId]);
  const view = board?.views.find((v) => v.id === viewId) ?? null;
  const tasks = useMemo(() => {
    if (!board) return [];
    const kind = (view?.kind ?? "list") as ProjectViewKind;
    const parsed = viewConfigSchema.safeParse({ ...defaultViewConfig(kind), ...(view?.config ?? {}) });
    const config = parsed.success ? parsed.data : defaultViewConfig(kind);
    const today = new Date().toISOString().slice(0, 10);
    const rows = applyTaskFilter(board.tasks, config, { today, me: board.me, fields: board.fields });
    return sortTasks(
      rows,
      config.sortBy,
      config.sortDir,
      board.stages.map((s) => s.id),
    );
  }, [board, view]);
  const stage = (id: string | null) => board?.stages.find((s) => s.id === id);
  const person = (id: string) => board?.people.find((p) => p.id === id)?.name ?? "";
  return (
    <NodeViewWrapper className={`doc-embed${selected ? " selected" : ""}`} contentEditable={false}>
      <header>
        <strong>
          ☑ {project ? `${project.code} ${project.name}` : l("Daftar tugas", "Task list")}
          {view && <span className="muted"> · {view.name}</span>}
        </strong>
        {projectId && (
          <Link href={`/projects/${projectId}?tab=tasks${viewId ? `&view=${viewId}` : ""}`}>
            {l("Buka di proyek", "Open in project")} →
          </Link>
        )}
      </header>
      {failed && (
        <p className="muted">{l("Daftar tugas tidak bisa dimuat", "Could not load the task list")}</p>
      )}
      {!failed && !board && <p className="muted">{l("Memuat…", "Loading…")}</p>}
      {board && tasks.length === 0 && <p className="muted">{l("Tidak ada tugas", "No tasks")}</p>}
      {board && tasks.length > 0 && (
        <ul className="doc-embed-tasks">
          {tasks.slice(0, 50).map((t) => {
            const s = stage(t.stageId);
            return (
              <li key={t.id} className={t.done ? "done" : ""}>
                <span className="status-dot" style={{ background: s?.color }} aria-hidden />
                <Link href={`/projects/tasks/${t.id}`}>{t.name}</Link>
                <small className="muted">
                  {[s?.name, t.assigneeIds.map(person).filter(Boolean).join(", "), t.dateDeadline]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </li>
            );
          })}
          {tasks.length > 50 && (
            <li className="muted">
              {l(`+${tasks.length - 50} tugas lagi`, `+${tasks.length - 50} more tasks`)}
            </li>
          )}
        </ul>
      )}
    </NodeViewWrapper>
  );
}

/** Sematan daftar tugas proyek (langsung dari data proyek, read-only). */
export const ProjectTasks = Node.create({
  name: "projectTasks",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return { projectId: { default: null }, viewId: { default: null } };
  },
  parseHTML: () => [{ tag: "div[data-project-tasks]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-project-tasks": "" })],
  addNodeView() {
    return ReactNodeViewRenderer(ProjectTasksView);
  },
});

function ChildPagesView({ selected }: ReactNodeViewProps) {
  const { l } = useI18n();
  const { childPages } = useContext(DocEditorContext);
  return (
    <NodeViewWrapper
      className={`doc-embed doc-children${selected ? " selected" : ""}`}
      contentEditable={false}
    >
      <header>
        <strong>{l("Sub-halaman", "Sub-pages")}</strong>
      </header>
      {childPages.length === 0 ? (
        <p className="muted">{l("Belum ada sub-halaman", "No sub-pages yet")}</p>
      ) : (
        <ul>
          {childPages.map((c) => (
            <li key={c.id}>
              <Link href={`/docs/${c.id}`}>
                <span aria-hidden>{c.icon ?? "📄"}</span> {c.title || l("Tanpa judul", "Untitled")}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </NodeViewWrapper>
  );
}

/** Daftar sub-halaman halaman ini (selalu terkini). */
export const ChildPages = Node.create({
  name: "childPages",
  group: "block",
  atom: true,
  draggable: true,
  parseHTML: () => [{ tag: "div[data-child-pages]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-child-pages": "" })],
  addNodeView() {
    return ReactNodeViewRenderer(ChildPagesView);
  },
});
