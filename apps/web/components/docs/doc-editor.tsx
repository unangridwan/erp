"use client";

import type { DocNode } from "@erp/shared";
import { Extension, type Editor, type Range } from "@tiptap/core";
import Highlight from "@tiptap/extension-highlight";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Mention from "@tiptap/extension-mention";
import { TableKit } from "@tiptap/extension-table";
import Typography from "@tiptap/extension-typography";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import Suggestion from "@tiptap/suggestion";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { Modal, toast } from "../feedback";
import { errorText } from "../project/common";
import { uploadDocImage } from "./api";
import {
  Callout,
  ChildPages,
  DocEditorContext,
  DocImage,
  ProjectTasks,
  type DocEditorContextValue,
} from "./nodes";
import { suggestionRender, type SuggestItem } from "./suggest";

type L = (id: string, en: string) => string;

interface SlashItem extends SuggestItem {
  keywords: string;
  run: (editor: Editor, range: Range) => void;
}

interface MentionItem extends SuggestItem {
  id: string;
  kind: "user" | "task" | "page";
}

interface Actions {
  image?: () => void;
  projectTasks?: () => void;
  childPages: boolean;
}

function slashItems(l: L, actions: Actions): SlashItem[] {
  const block = (
    key: string,
    icon: string,
    label: string,
    keywords: string,
    run: (e: Editor, r: Range) => void,
  ): SlashItem => ({ key, icon, label, keywords, run, group: l("Blok dasar", "Basic blocks") });
  const items: SlashItem[] = [
    block("p", "¶", l("Teks", "Text"), "text paragraph teks", (e, r) =>
      e.chain().focus().deleteRange(r).setParagraph().run(),
    ),
    block("h1", "H1", l("Judul 1", "Heading 1"), "h1 heading judul", (e, r) =>
      e.chain().focus().deleteRange(r).setNode("heading", { level: 1 }).run(),
    ),
    block("h2", "H2", l("Judul 2", "Heading 2"), "h2 heading judul", (e, r) =>
      e.chain().focus().deleteRange(r).setNode("heading", { level: 2 }).run(),
    ),
    block("h3", "H3", l("Judul 3", "Heading 3"), "h3 heading judul", (e, r) =>
      e.chain().focus().deleteRange(r).setNode("heading", { level: 3 }).run(),
    ),
    block("ul", "•", l("Daftar poin", "Bulleted list"), "bullet list daftar poin", (e, r) =>
      e.chain().focus().deleteRange(r).toggleBulletList().run(),
    ),
    block("ol", "1.", l("Daftar bernomor", "Numbered list"), "numbered ordered list daftar nomor", (e, r) =>
      e.chain().focus().deleteRange(r).toggleOrderedList().run(),
    ),
    block("todo", "☑", l("Checklist", "To-do list"), "todo checklist task centang", (e, r) =>
      e.chain().focus().deleteRange(r).toggleTaskList().run(),
    ),
    block("quote", "❝", l("Kutipan", "Quote"), "quote kutipan blockquote", (e, r) =>
      e.chain().focus().deleteRange(r).toggleBlockquote().run(),
    ),
    block("callout", "ℹ️", l("Catatan (callout)", "Callout"), "callout info catatan peringatan", (e, r) =>
      e
        .chain()
        .focus()
        .deleteRange(r)
        .insertContent({ type: "callout", attrs: { tone: "info" }, content: [{ type: "paragraph" }] })
        .run(),
    ),
    block("code", "</>", l("Kode", "Code"), "code kode", (e, r) =>
      e.chain().focus().deleteRange(r).toggleCodeBlock().run(),
    ),
    block("table", "▦", l("Tabel", "Table"), "table tabel", (e, r) =>
      e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    ),
    block("hr", "—", l("Pembatas", "Divider"), "divider hr pembatas garis", (e, r) =>
      e.chain().focus().deleteRange(r).setHorizontalRule().run(),
    ),
  ];
  const media = l("Sisipan", "Embeds");
  if (actions.image)
    items.push({
      key: "image",
      icon: "🖼",
      label: l("Gambar", "Image"),
      keywords: "image gambar foto",
      group: media,
      run: (e, r) => {
        e.chain().focus().deleteRange(r).run();
        actions.image?.();
      },
    });
  items.push({
    key: "mention",
    icon: "@",
    label: l("Sebut orang / tugas / halaman", "Mention person / task / page"),
    keywords: "mention sebut orang tugas halaman",
    group: media,
    run: (e, r) => e.chain().focus().deleteRange(r).insertContent("@").run(),
  });
  if (actions.projectTasks)
    items.push({
      key: "tasks",
      icon: "☑",
      label: l("Daftar tugas proyek", "Project task list"),
      keywords: "tasks tugas proyek project embed sematan",
      group: media,
      run: (e, r) => {
        e.chain().focus().deleteRange(r).run();
        actions.projectTasks?.();
      },
    });
  if (actions.childPages)
    items.push({
      key: "children",
      icon: "📄",
      label: l("Daftar sub-halaman", "Sub-page list"),
      keywords: "sub halaman pages children anak",
      group: media,
      run: (e, r) => e.chain().focus().deleteRange(r).insertContent({ type: "childPages" }).run(),
    });
  return items;
}

/** Ekstensi perintah "/" memakai `@tiptap/suggestion`. */
function slashExtension(
  itemsRef: { current: () => SlashItem[] },
  texts: () => { empty: string; label: string },
) {
  return Extension.create({
    name: "slashCommand",
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          char: "/",
          allowSpaces: false,
          startOfLine: false,
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from);
            return !$from.parent.type.spec.code;
          },
          items: ({ query }) => {
            const q = query.toLowerCase().replace(/\s+/g, "");
            const all = itemsRef.current();
            return q
              ? all
                  .filter((i) => `${i.label} ${i.keywords}`.toLowerCase().replace(/\s+/g, "").includes(q))
                  .slice(0, 12)
              : all;
          },
          command: ({ editor, range, props }) => props.run(editor, range),
          render: suggestionRender<SlashItem>(texts),
        }),
      ];
    },
  });
}

type MentionResult = Record<
  "users" | "tasks" | "pages",
  { id: string; label: string; hint: string | null }[]
>;

/**
 * Editor dokumen Tiptap: perintah "/", menu format saat teks dipilih, @mention (orang/tugas/halaman), checklist,
 * tabel, callout, gambar (tempel/seret), sematan daftar tugas proyek & sub-halaman.
 */
export default function DocEditor({
  content,
  editable,
  onChange,
  pageId,
  childPages = [],
  placeholder,
  compact = false,
  autoFocus = false,
  label,
  onBlur,
}: {
  content: DocNode;
  editable: boolean;
  onChange: (doc: DocNode) => void;
  /** Halaman tempat gambar diunggah; tanpa ini menu gambar tidak tersedia. */
  pageId?: string;
  childPages?: DocEditorContextValue["childPages"];
  placeholder?: string;
  compact?: boolean;
  autoFocus?: boolean;
  label: string;
  /** Dipanggil saat editor kehilangan fokus (mis. simpan deskripsi tugas). */
  onBlur?: (doc: DocNode) => void;
}) {
  const { l } = useI18n();
  const lRef = useRef(l);
  lRef.current = l;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;
  const fileInput = useRef<HTMLInputElement>(null);
  const [picker, setPicker] = useState(false);
  const pageRef = useRef(pageId);
  pageRef.current = pageId;
  const editorRef = useRef<Editor | null>(null);

  const insertImages = async (files: File[], pos?: number) => {
    const id = pageRef.current;
    const editor = editorRef.current;
    if (!id || !editor) return;
    for (const f of files.filter((x) => x.type.startsWith("image/"))) {
      try {
        const up = await uploadDocImage(id, f);
        const node = { type: "docImage", attrs: { fileId: up.id, alt: up.fileName } };
        if (pos != null) editor.chain().focus().insertContentAt(pos, node).run();
        else editor.chain().focus().insertContent(node).run();
      } catch (e) {
        toast.error(errorText(e));
      }
    }
  };
  const insertRef = useRef(insertImages);
  insertRef.current = insertImages;

  const actions = useRef<Actions>({ childPages: false });
  actions.current = {
    image: pageId ? () => fileInput.current?.click() : undefined,
    projectTasks: () => setPicker(true),
    childPages: !!pageId && !compact,
  };
  const itemsRef = useRef(() => slashItems(lRef.current, actions.current));
  itemsRef.current = () => slashItems(lRef.current, actions.current);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: true } }),
      Highlight.configure({ multicolor: true }),
      Typography,
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === "heading"
            ? lRef.current("Judul", "Heading")
            : (placeholder ?? lRef.current("Ketik '/' untuk perintah…", "Type '/' for commands…")),
      }),
      Callout,
      DocImage,
      ProjectTasks,
      ChildPages,
      Mention.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            kind: {
              default: "user",
              parseHTML: (el: HTMLElement) => el.getAttribute("data-kind") ?? "user",
              renderHTML: (a: { kind?: string }) => ({ "data-kind": a.kind }),
            },
          };
        },
      }).configure({
        HTMLAttributes: { class: "doc-mention" },
        renderHTML: ({ node, options }) => {
          const kind = String(node.attrs.kind ?? "user");
          const href =
            kind === "task"
              ? `/projects/tasks/${node.attrs.id}`
              : kind === "page"
                ? `/docs/${node.attrs.id}`
                : null;
          return [
            href ? "a" : "span",
            { ...options.HTMLAttributes, "data-kind": kind, ...(href ? { href } : {}) },
            `${kind === "user" ? "@" : kind === "task" ? "☑ " : "📄 "}${String(node.attrs.label ?? "")}`,
          ];
        },
        suggestion: {
          char: "@",
          items: async ({ query }) => {
            const d = await api<MentionResult>(`/docs/mention-search?q=${encodeURIComponent(query)}`).catch(
              () => null,
            );
            if (!d) return [];
            const t = lRef.current;
            return [
              ...d.users.map((u) => ({
                ...u,
                key: `u${u.id}`,
                kind: "user",
                icon: "👤",
                group: t("Orang", "People"),
              })),
              ...d.tasks.map((u) => ({
                ...u,
                key: `t${u.id}`,
                kind: "task",
                icon: "☑",
                group: t("Tugas", "Tasks"),
              })),
              ...d.pages.map((u) => ({
                ...u,
                key: `p${u.id}`,
                kind: "page",
                icon: u.hint || "📄",
                hint: null,
                group: t("Halaman", "Pages"),
              })),
            ] as MentionItem[];
          },
          command: ({ editor, range, props }) => {
            const p = props as unknown as MentionItem;
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                { type: "mention", attrs: { id: p.id, label: p.label, kind: p.kind } },
                { type: "text", text: " " },
              ])
              .run();
          },
          render: suggestionRender<MentionItem>(() => ({
            empty: lRef.current("Tidak ada yang cocok", "No matches"),
            label: lRef.current("Saran sebutan", "Mention suggestions"),
          })) as never,
        },
      }),
      slashExtension(itemsRef, () => ({
        empty: lRef.current("Tidak ada perintah", "No commands"),
        label: lRef.current("Perintah", "Commands"),
      })),
    ],
    [],
  );

  const editor = useEditor({
    extensions,
    content,
    editable,
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      attributes: { class: `doc-prose${compact ? " compact" : ""}`, "aria-label": label, role: "textbox" },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.some((f) => f.type.startsWith("image/"))) return false;
        void insertRef.current(files);
        return true;
      },
      handleDrop: (view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (!files.some((f) => f.type.startsWith("image/"))) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void insertRef.current(files, pos);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => onChangeRef.current(e.getJSON() as DocNode),
    onBlur: ({ editor: e, event }) => {
      // Klik di menu gelembung / popup saran tidak dihitung sebagai meninggalkan editor.
      const to = event.relatedTarget as HTMLElement | null;
      if (to?.closest(".doc-bubble, .doc-suggest-host")) return;
      // Dialog yang dibuka dari editor (mis. pilih sematan), bukan dialog yang memuat editor (laci tugas).
      const dlg = to?.closest("dialog");
      if (dlg && !dlg.contains(e.view.dom)) return;
      onBlurRef.current?.(e.getJSON() as DocNode);
    },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  const ctx = useMemo(() => ({ pageId, childPages }), [pageId, childPages]);

  return (
    <DocEditorContext.Provider value={ctx}>
      <div className={`doc-editor${compact ? " compact" : ""}`}>
        {editor && editable && <FormatMenu editor={editor} />}
        <EditorContent editor={editor} />
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          multiple
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            void insertImages(files);
          }}
        />
        {picker && (
          <ProjectTasksPicker
            onClose={() => setPicker(false)}
            onPick={(projectId, viewId) => {
              setPicker(false);
              editor
                ?.chain()
                .focus()
                .insertContent({ type: "projectTasks", attrs: { projectId, viewId } })
                .run();
            }}
          />
        )}
      </div>
    </DocEditorContext.Provider>
  );
}

/** Menu format saat teks dipilih: tebal, miring, coret, kode, tautan, sorot. */
function FormatMenu({ editor }: { editor: Editor }) {
  const { l } = useI18n();
  const btn = (key: string, label: string, text: string, active: boolean, run: () => void) => (
    <button
      key={key}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={active ? "on" : ""}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {text}
    </button>
  );
  const link = () => {
    const prev = String(editor.getAttributes("link").href ?? "");
    const url = window.prompt(
      l("Alamat tautan (kosongkan untuk menghapus)", "Link URL (empty to remove)"),
      prev,
    );
    if (url === null) return;
    if (!url.trim()) editor.chain().focus().extendMarkRange("link").unsetLink().run();
    else {
      const href = /^(https?:|mailto:|\/|#)/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
  };
  return (
    <BubbleMenu
      editor={editor}
      className="doc-bubble"
      shouldShow={({ editor: e, from, to }) =>
        from !== to && !e.isActive("codeBlock") && !e.isActive("docImage") && !e.isActive("projectTasks")
      }
    >
      {btn("b", l("Tebal", "Bold"), "B", editor.isActive("bold"), () =>
        editor.chain().focus().toggleBold().run(),
      )}
      {btn("i", l("Miring", "Italic"), "I", editor.isActive("italic"), () =>
        editor.chain().focus().toggleItalic().run(),
      )}
      {btn("u", l("Garis bawah", "Underline"), "U", editor.isActive("underline"), () =>
        editor.chain().focus().toggleUnderline().run(),
      )}
      {btn("s", l("Coret", "Strikethrough"), "S", editor.isActive("strike"), () =>
        editor.chain().focus().toggleStrike().run(),
      )}
      {btn("c", l("Kode", "Code"), "</>", editor.isActive("code"), () =>
        editor.chain().focus().toggleCode().run(),
      )}
      {btn("a", l("Tautan", "Link"), "🔗", editor.isActive("link"), link)}
      {btn("h", l("Sorot", "Highlight"), "🖍", editor.isActive("highlight"), () =>
        editor.chain().focus().toggleHighlight({ color: "#fde68a" }).run(),
      )}
    </BubbleMenu>
  );
}

/** Pilih proyek (dan view tersimpan) untuk disematkan sebagai daftar tugas. */
function ProjectTasksPicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (projectId: string, viewId: string | null) => void;
}) {
  const { l } = useI18n();
  const [projects, setProjects] = useState<{ id: string; code: string; name: string }[] | null>(null);
  const [projectId, setProjectId] = useState("");
  const [views, setViews] = useState<{ id: string; name: string }[]>([]);
  const [viewId, setViewId] = useState("");
  useEffect(() => {
    void api<{ id: string; code: string; name: string }[]>("/projects?state=active").then(
      (p) => {
        setProjects(p);
        if (p[0]) setProjectId(p[0].id);
      },
      () => setProjects([]),
    );
  }, []);
  useEffect(() => {
    setViews([]);
    setViewId("");
    if (!projectId) return;
    void api<{ views: { id: string; name: string }[] }>(`/projects/${projectId}/tasks`).then(
      (b) => setViews(b.views),
      () => undefined,
    );
  }, [projectId]);
  return (
    <Modal
      open
      title={l("Sematkan daftar tugas", "Embed a task list")}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            {l("Batal", "Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!projectId}
            onClick={() => onPick(projectId, viewId || null)}
          >
            {l("Sematkan", "Embed")}
          </button>
        </>
      }
    >
      {projects === null ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : projects.length === 0 ? (
        <p className="muted">{l("Belum ada proyek berjalan.", "No active projects.")}</p>
      ) : (
        <div className="stack">
          <label className="field">
            <span>{l("Proyek", "Project")}</span>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{l("Tampilan", "View")}</span>
            <select value={viewId} onChange={(e) => setViewId(e.target.value)}>
              <option value="">{l("Semua tugas", "All tasks")}</option>
              {views.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </Modal>
  );
}
