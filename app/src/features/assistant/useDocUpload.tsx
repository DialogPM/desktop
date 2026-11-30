// Knowledge documents read from files on this computer (Markdown or plain text): the hidden file
// picker, the drop target and the per-file results. Each file becomes one source (same name:
// its text is replaced); nothing is truncated.

import { useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import type { AssistantSource } from "../../lib/types";
import { errorText } from "../../store/actions";
import { checkDocument, DOC_ACCEPT, SOURCE_MAX, type DocCheck } from "./logic";

export interface DocResult {
  tone: "ok" | "warn";
  text: string;
}

/** More bytes than this can only hold more than SOURCE_MAX characters: not even read. */
const MAX_BYTES = SOURCE_MAX * 4;

type Read = DocCheck | { ok: false; name: string; reason: "read" };

/** Reads one file on this computer and checks it (see checkDocument). */
export async function readDocument(file: File, existing: Pick<AssistantSource, "id" | "name">[]): Promise<Read> {
  if (file.size > MAX_BYTES) {
    const c = checkDocument(file.name, "x", [], file.type);
    return { ok: false, name: c.name, reason: c.ok ? "large" : "type" };
  }
  let raw: string;
  try {
    raw = await file.text();
  } catch {
    return { ok: false, name: file.name, reason: "read" };
  }
  return checkDocument(file.name, raw, existing, file.type);
}

/** Why a file was refused, naming it. */
export function docError(reason: "type" | "empty" | "large" | "read", fileName: string, t: Tr): string {
  const key = { type: "errType", empty: "errEmpty", large: "errLarge", read: "errRead" }[reason];
  return t(`assistant.src.${key}`, { name: fileName });
}

type Tr = (k: string, o?: Record<string, unknown>) => string;

/** Reads, checks and saves the files one after the other. `saved` lists the sources written. */
export async function importDocuments(
  files: File[],
  sources: AssistantSource[],
  t: Tr,
): Promise<{ list: AssistantSource[]; saved: AssistantSource[]; results: DocResult[] }> {
  let list = sources;
  const saved: AssistantSource[] = [];
  const results: DocResult[] = [];
  for (const file of files) {
    const c = await readDocument(file, list);
    if (!c.ok) {
      results.push({ tone: "warn", text: docError(c.reason, file.name, t) });
      continue;
    }
    try {
      const old = c.id ? list.find((x) => x.id === c.id) : undefined;
      // A replaced source keeps its own name (the file may differ only in case).
      const s = await api.assistantSourceSave({ id: c.id ?? undefined, name: old?.name ?? c.name, text: c.text });
      list = c.id ? list.map((x) => (x.id === c.id ? s : x)) : [...list, s];
      saved.push(s);
      results.push({ tone: "ok", text: t(c.id ? "assistant.src.replaced" : "assistant.src.added", { name: s.name }) });
    } catch (e) {
      results.push({ tone: "warn", text: t("assistant.src.errSave", { name: file.name, error: errorText(e) }) });
    }
  }
  return { list, saved, results };
}

/**
 * Upload state of one place (rules screen or assistant editor): `pick()` opens the system file
 * picker, `dropProps` make an element a drop target (`dragging` while files are over it).
 */
export function useDocUpload(sources: AssistantSource[], onDone: (list: AssistantSource[], saved: AssistantSource[]) => void) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [results, setResults] = useState<DocResult[]>([]);
  const depth = useRef(0);

  const run = async (files: File[]) => {
    if (!files.length || busy) return;
    setBusy(true);
    setResults([]);
    const r = await importDocuments(files, sources, (k, o) => t(k, o));
    setBusy(false);
    setResults(r.results);
    if (r.saved.length) onDone(r.list, r.saved);
  };

  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  const dropProps = {
    "data-dropzone": "",
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      void run(Array.from(e.dataTransfer.files));
    },
  };

  const picker = (
    <input
      ref={input}
      type="file"
      multiple
      accept={DOC_ACCEPT}
      hidden
      onChange={(e) => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = "";
        void run(files);
      }}
    />
  );

  return { pick: () => input.current?.click(), picker, dropProps, dragging, busy, results };
}
