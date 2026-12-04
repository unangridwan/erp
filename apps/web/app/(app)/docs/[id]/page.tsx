"use client";

import { useParams } from "next/navigation";
import { DocsWorkspace } from "../../../../components/docs/docs-workspace";

/** Satu halaman Docs (wiki perusahaan atau halaman proyek). */
export default function DocPage() {
  const { id } = useParams<{ id: string }>();
  return <DocsWorkspace pageId={id} />;
}
