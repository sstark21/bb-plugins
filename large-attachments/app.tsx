// bb-plugin-large-attachments — frontend.
//
// An app-wide overlay that renders nothing and listens, in the capture phase
// on window, for files entering a composer (form[data-promptbox] from bb's
// bundled composer plugin): drop, paste, and the hidden <input type=file>
// behind "Attach files". Files over the threshold are taken out of the event
// before the composer sees them; the rest go through untouched (we re-dispatch
// a copy of the event that carries only the small files). For each large file
// we ask the server for its path on disk and insert that path into the same
// composer. If the file is not on the server's machine (web, phone, remote),
// we stream it to the server in chunks and insert the server path.
import { useEffect, useRef } from "react";
import { definePluginApp, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { CHUNK_BYTES, DEFAULT_MAX_UPLOAD_MB, DEFAULT_THRESHOLD_MB, MB } from "./constants";
import type { FileInfo, rpcContract } from "./server";
import { pickStrings, type Strings } from "./strings";

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
type Config = { thresholdBytes: number; uploadFallback: boolean; maxUploadBytes: number; t: Strings };

const mb = (t: Strings, n: number) => t.megabytes(String(Number((n / MB).toFixed(n >= 100 * MB ? 0 : 1))));
const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Settings are numbers once loaded; anything unusable falls back to the default. */
function readConfig(values: Record<string, unknown> | undefined): Config {
  const megabytes = (value: unknown, fallback: number) => Math.max(1, Number(value) || fallback) * MB;
  return {
    thresholdBytes: megabytes(values?.thresholdMb, DEFAULT_THRESHOLD_MB),
    uploadFallback: values?.uploadFallback !== false,
    maxUploadBytes: megabytes(values?.maxUploadMb, DEFAULT_MAX_UPLOAD_MB),
    t: pickStrings(values?.language, navigator.language),
  };
}

function promptboxOf(target: EventTarget | null): HTMLFormElement | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return el?.closest<HTMLFormElement>("form[data-promptbox]") ?? null;
}

function toFileList(files: File[]): DataTransfer {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  return dt;
}

/** Insert plain text at the caret of the composer's editor through its own paste path. */
function insertText(form: HTMLFormElement, text: string): boolean {
  const editor = form.querySelector<HTMLElement>('[contenteditable="true"]');
  if (!editor || !editor.isConnected) return false;
  editor.focus();
  const before = editor.innerText.replace(/\u200B/g, "");
  const needsSpace = before.trim().length > 0 && !/\s$/.test(before);
  const dt = new DataTransfer();
  dt.setData("text/plain", `${needsSpace ? " " : ""}${text} `);
  editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  return true;
}

/** Quote a path so the agent reads it as one token. */
const formatPath = (p: string) => (/\s/.test(p) ? `"${p}"` : p);

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function uploadInChunks(rpc: Rpc, t: Strings, file: File, info: FileInfo): Promise<string> {
  const toastId = toast.loading(t.uploading(file.name, 0));
  const { uploadId } = await rpc.call("upload_begin", info);
  try {
    let offset = 0;
    while (offset < file.size) {
      const chunk = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
      ({ received: offset } = await rpc.call("upload_chunk", { uploadId, offset, data: bytesToBase64(chunk) }));
      toast.loading(t.uploading(file.name, Math.floor((offset / file.size) * 100)), { id: toastId });
    }
    const { path } = await rpc.call("upload_end", { uploadId });
    if (!path) throw new Error("upload did not complete");
    toast.success(t.uploaded(file.name), { id: toastId });
    return path;
  } catch (cause) {
    await rpc.call("upload_end", { uploadId, abort: true }).catch(() => {});
    toast.error(t.uploadFailed(file.name, reasonOf(cause)), { id: toastId });
    throw cause;
  }
}

async function handleLarge(rpc: Rpc, config: Config, form: HTMLFormElement, files: File[]) {
  const { t } = config;
  const infos = files.map((f) => ({ name: f.name, size: f.size, lastModified: f.lastModified }));
  let paths: Array<string | null> = files.map(() => null);
  try {
    ({ paths } = await rpc.call("resolve", { files: infos }));
  } catch (cause) {
    console.warn("[large-attachments] resolve failed", cause);
  }
  const inserted: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    let path = paths[i] ?? null;
    if (!path) {
      if (!config.uploadFallback) {
        toast.error(t.notFound(file.name, mb(t, file.size)));
        continue;
      }
      if (file.size > config.maxUploadBytes) {
        toast.error(t.overCap(file.name, mb(t, file.size), mb(t, config.maxUploadBytes)));
        continue;
      }
      try {
        path = await uploadInChunks(rpc, t, file, infos[i]!);
      } catch {
        continue;
      }
    }
    inserted.push(formatPath(path));
  }
  if (inserted.length === 0) return;
  if (!insertText(form, inserted.join(" "))) {
    toast.error(t.insertFailed(inserted.join(" ")));
    return;
  }
  toast.message(t.inserted(inserted.length, mb(t, config.thresholdBytes)));
}

function LargeAttachmentInterceptor() {
  const rpc = useRpc<typeof rpcContract>();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  // Live values: a change in Settings applies to the next dropped file.
  const { values } = useSettings();
  const configRef = useRef(readConfig(values));
  configRef.current = readConfig(values);

  useEffect(() => {
    const split = (list: FileList | null | undefined) => {
      const all = list ? Array.from(list) : [];
      const { thresholdBytes } = configRef.current;
      return {
        large: all.filter((f) => f.size > thresholdBytes),
        small: all.filter((f) => f.size <= thresholdBytes),
      };
    };
    const run = (form: HTMLFormElement, large: File[]) => {
      const config = configRef.current;
      void handleLarge(rpcRef.current, config, form, large).catch((cause) => toast.error(config.t.failed(reasonOf(cause))));
    };

    const onDrop = (event: DragEvent) => {
      const form = promptboxOf(event.target);
      if (!form) return;
      const { large, small } = split(event.dataTransfer?.files);
      if (large.length === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (small.length > 0 && event.target) {
        event.target.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: event.clientX,
            clientY: event.clientY,
            dataTransfer: toFileList(small),
          }),
        );
      }
      run(form, large);
    };

    const onPaste = (event: ClipboardEvent) => {
      const form = promptboxOf(event.target);
      if (!form) return;
      const { large, small } = split(event.clipboardData?.files);
      if (large.length === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (small.length > 0 && event.target) {
        event.target.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData: toFileList(small) }),
        );
      }
      run(form, large);
    };

    const onChange = (event: Event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
      const form = promptboxOf(input);
      if (!form) return;
      const { large, small } = split(input.files);
      if (large.length === 0) return;
      if (small.length > 0) {
        // Leave only the small files for the composer's own onChange.
        input.files = toFileList(small).files;
      } else {
        event.stopImmediatePropagation();
        input.value = "";
      }
      run(form, large);
    };

    window.addEventListener("drop", onDrop, true);
    window.addEventListener("paste", onPaste, true);
    window.addEventListener("change", onChange, true);
    return () => {
      window.removeEventListener("drop", onDrop, true);
      window.removeEventListener("paste", onPaste, true);
      window.removeEventListener("change", onChange, true);
    };
  }, []);

  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "interceptor", component: LargeAttachmentInterceptor });
});
