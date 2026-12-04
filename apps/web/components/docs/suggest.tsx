"use client";

import { ReactRenderer, type Editor } from "@tiptap/react";
import type { SuggestionKeyDownProps, SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

export interface SuggestItem {
  key: string;
  label: string;
  hint?: string | null;
  icon?: string | null;
  group?: string;
}

export interface SuggestHandle {
  onKeyDown: (p: SuggestionKeyDownProps) => boolean;
}

type ListProps = {
  items: SuggestItem[];
  command: (item: SuggestItem) => void;
  empty: string;
  label: string;
};

/** Daftar saran (perintah "/" atau @mention) yang bisa dipilih dengan panah/Enter atau klik. */
export const SuggestList = forwardRef<SuggestHandle, ListProps>(function SuggestList(
  { items, command, empty, label },
  ref,
) {
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => setActive(0), [items]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (!items.length) return false;
      if (event.key === "ArrowDown") {
        setActive((a) => (a + 1) % items.length);
        return true;
      }
      if (event.key === "ArrowUp") {
        setActive((a) => (a - 1 + items.length) % items.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const it = items[active];
        if (it) command(it);
        return true;
      }
      return false;
    },
  }));
  let lastGroup: string | undefined;
  return (
    <div className="doc-suggest" role="listbox" aria-label={label} ref={listRef}>
      {items.length === 0 && <div className="doc-suggest-empty">{empty}</div>}
      {items.map((it, i) => {
        const head = it.group && it.group !== lastGroup ? it.group : null;
        lastGroup = it.group;
        return (
          <div key={it.key}>
            {head && <div className="doc-suggest-group">{head}</div>}
            <button
              type="button"
              role="option"
              data-i={i}
              aria-selected={i === active}
              className={i === active ? "active" : ""}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                command(it);
              }}
            >
              {it.icon && <span className="doc-suggest-icon">{it.icon}</span>}
              <span className="doc-suggest-label">{it.label}</span>
              {it.hint && <small className="muted">{it.hint}</small>}
            </button>
          </div>
        );
      })}
    </div>
  );
});

/** Posisikan popup tepat di bawah kursor (atau di atasnya bila tidak muat). */
function place(el: HTMLElement, rect: DOMRect | null | undefined) {
  if (!rect) return;
  const h = el.offsetHeight || 280;
  const w = el.offsetWidth || 280;
  const below = rect.bottom + 6;
  const top = below + h > window.innerHeight - 8 ? Math.max(8, rect.top - h - 6) : below;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - w - 8);
  el.style.top = `${top}px`;
  el.style.left = `${left}px`;
}

/** `render` untuk `@tiptap/suggestion`: popup React di `document.body`, posisi tetap mengikuti kursor. */
export function suggestionRender<I extends SuggestItem>(
  texts: () => { empty: string; label: string },
): SuggestionOptions<I>["render"] {
  return () => {
    let renderer: ReactRenderer<SuggestHandle, ListProps> | null = null;
    let host: HTMLDivElement | null = null;
    const propsOf = (p: SuggestionProps<I>): ListProps => ({
      items: p.items,
      command: (item) => p.command(item as I),
      ...texts(),
    });
    return {
      onStart: (p) => {
        host = document.createElement("div");
        host.className = "doc-suggest-host";
        document.body.appendChild(host);
        renderer = new ReactRenderer(SuggestList, { props: propsOf(p), editor: p.editor as Editor });
        host.appendChild(renderer.element);
        requestAnimationFrame(() => host && place(host, p.clientRect?.()));
      },
      onUpdate: (p) => {
        renderer?.updateProps(propsOf(p));
        if (host) place(host, p.clientRect?.());
      },
      onKeyDown: (p) => {
        if (p.event.key === "Escape") {
          host?.remove();
          return true;
        }
        return renderer?.ref?.onKeyDown(p) ?? false;
      },
      onExit: () => {
        renderer?.destroy();
        host?.remove();
        renderer = null;
        host = null;
      },
    };
  };
}
