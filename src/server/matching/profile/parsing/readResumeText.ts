import { fork } from "node:child_process";
import { writeFile } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";

const PDF_MIME = "application/pdf";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAX_PDF_PAGES = 20; // so we don't slow stuff down
const READER = "reader"; // the argument of a reader process, which runs this file
const TIMEOUT_MS = 30_000;
const HEAP_MB = 256;
const MAX_READER_BYTES = 400 * 1024 ** 2;
const MAX_READERS = 2;

let readers = 0;
const waiting: (() => void)[] = [];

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

export async function readResumeText(bytes: Uint8Array, format: ResumeFormat): Promise<string> {
  if (readers < MAX_READERS) readers++;
  else await new Promise<void>((resolve) => waiting.push(resolve));

  // creates new child process (seperate server just running JUST this file)
  const reader = fork(fileURLToPath(import.meta.url), [READER], {
    execArgv: [`--max-old-space-size=${HEAP_MB}`],
    serialization: "advanced",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    reader.kill("SIGKILL");
  }, TIMEOUT_MS);

  try {
    return await new Promise<string>((resolve, reject) => {
      reader.on("message", (result: { ok: true; text: string } | { ok: false; reason: string }) =>
        result.ok ? resolve(result.text) : reject(new Error(result.reason)),
      );
      // cases where the reader doesn't reply but actually has an error
      reader.on("error", reject); // process never started
      reader.on("exit", () =>
        // process that was running failed but didn't return error
        reject(new Error(timedOut ? `reading it took longer than ${TIMEOUT_MS / 1000}s` : "it needed too much memory")),
      );
      reader.send({ bytes, format });
    });
  } finally {
    clearTimeout(timer);
    reader.kill("SIGKILL");
    const next = waiting.shift();
    if (next) next();
    else readers--;
  }
}

// reader process and the above function doesn't run as its only defined when a file loads in that process
if (process.argv[2] === READER) {
  // flag telling to run this code to run in process so it doesn't run in main worker
  writeFile("/proc/self/oom_score_adj", "1000", () => {});
  new Worker(`setInterval(() => process.memoryUsage.rss() > ${MAX_READER_BYTES} && process.kill(process.pid, "SIGKILL"), 50)`, {
    eval: true,
  }).unref(); // exit rpcoess if too big file

  process.on("message", ({ bytes, format }: { bytes: Uint8Array; format: ResumeFormat }) => {
    extractText(bytes, format).then(
      (text) => process.send!({ ok: true, text }),
      (err: unknown) => process.send!({ ok: false, reason: (err as Error).message }),
    );
  });
}
