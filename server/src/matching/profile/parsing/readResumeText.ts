import { parentPort, Worker, workerData } from "node:worker_threads";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

const PDF_MIME = "application/pdf";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAX_PDF_PAGES = 20; // so we don't slow stuff down
const READER = "reader"; // workerData of a reader thread, which runs this file
const TIMEOUT_MS = 30_000;
const HEAP_MB = 256;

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

// extract text out of pdf or docs using libs and sanitise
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

let line: Promise<unknown> = Promise.resolve();

// extracts text from resume before AI and uses seperate threads so we can control timeouts / CPU spins
export function readResumeText(bytes: Uint8Array, format: ResumeFormat): Promise<string> {
  const read = line.then(() => readInThread(bytes, format));
  line = read.catch(() => {});
  return read;
}

async function readInThread(bytes: Uint8Array, format: ResumeFormat): Promise<string> {
  const reader = new Worker(new URL(import.meta.url), { workerData: READER, resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
  const timer = setTimeout(() => void reader.terminate(), TIMEOUT_MS);
  try {
    return await new Promise<string>((resolve, reject) => {
      reader.on("message", (result: { ok: true; text: string } | { ok: false; reason: string }) =>
        result.ok ? resolve(result.text) : reject(new Error(result.reason)),
      );
      reader.on("error", (err: NodeJS.ErrnoException) =>
        reject(err.code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error("it needed too much memory") : err),
      );
      reader.on("exit", () => reject(new Error(`reading it took longer than ${TIMEOUT_MS / 1000}s`)));
      reader.postMessage({ bytes, format });
    });
  } finally {
    clearTimeout(timer);
    await reader.terminate();
  }
}

if (workerData === READER) {
  parentPort!.once("message", ({ bytes, format }: { bytes: Uint8Array; format: ResumeFormat }) => {
    extractText(bytes, format).then(
      (text) => parentPort!.postMessage({ ok: true, text }),
      (err: unknown) => parentPort!.postMessage({ ok: false, reason: (err as Error).message }),
    );
  });
}
