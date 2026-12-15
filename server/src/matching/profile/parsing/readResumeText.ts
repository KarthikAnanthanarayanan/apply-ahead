import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { parentPort, Worker, workerData } from "node:worker_threads";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

const PDF_MIME = "application/pdf";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type ResumeFormat = { mime: string; extension: "pdf" | "docx" };

// From the file's bytes, not its name.
export function detectFormat(bytes: Uint8Array): ResumeFormat | null {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = file.subarray(0, 5).toString("latin1");
  if (head === "%PDF-") return { mime: PDF_MIME, extension: "pdf" };
  if (head.startsWith("PK\x03\x04") && file.includes("word/document.xml")) {
    return { mime: DOCX_MIME, extension: "docx" };
  }
  return null;
}

const MAX_PDF_PAGES = 20; // a resume is a few pages; parseResume reads about 10 pages of text

async function extractText(bytes: Uint8Array, format: ResumeFormat): Promise<string> {
  let text: string;
  if (format.extension === "pdf") {
    const parser = new PDFParse({ data: bytes });
    try {
      text = (await parser.getText({ first: MAX_PDF_PAGES })).text;
    } finally {
      await parser.destroy();
    }
  } else {
    text = (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
  }
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const READER = "reader"; // workerData of a reader thread, which runs this file
const TIMEOUT_MS = 30_000;
const HEAP_MB = 256;

let previousRead: Promise<unknown> = Promise.resolve();

// The file's text, read in a thread of its own with its heap and run time capped, so a file built to exhaust memory or
// loop (a zip bomb, or a PDF whose content unpacks to gigabytes) fails on its own instead of taking down the process.
// Files are read one at a time, in order.
export function readResumeText(bytes: Uint8Array, format: ResumeFormat, timeoutMs = TIMEOUT_MS): Promise<string> {
  const read = previousRead.then(async () => {
    const reader = new Worker(new URL(import.meta.url), { workerData: READER, resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
    reader.on("error", () => {}); // an error after the answer, or the timeout, mustn't crash the process
    const done = new AbortController();
    try {
      reader.postMessage({ bytes, format });
      const [result] = (await Promise.race([
        once(reader, "message", { signal: done.signal }),
        sleep(timeoutMs, undefined, { signal: done.signal }).then(() => {
          throw new Error(`reading it took longer than ${timeoutMs / 1000}s`);
        }),
      ])) as [{ ok: true; text: string } | { ok: false; reason: string }];
      if (!result.ok) throw new Error(result.reason);
      return result.text;
    } catch (err) {
      throw (err as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error("it needed too much memory") : err;
    } finally {
      done.abort();
      await reader.terminate();
    }
  });
  previousRead = read.catch(() => {});
  return read;
}

if (workerData === READER) {
  parentPort!.once("message", ({ bytes, format }: { bytes: Uint8Array; format: ResumeFormat }) => {
    extractText(bytes, format).then(
      (text) => parentPort!.postMessage({ ok: true, text }),
      (err: unknown) => parentPort!.postMessage({ ok: false, reason: (err as Error).message }),
    );
  });
}
