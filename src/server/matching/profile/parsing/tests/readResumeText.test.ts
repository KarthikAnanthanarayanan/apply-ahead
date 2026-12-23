import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { describe, it, mock } from "node:test";
import { constants, deflateRawSync, deflateSync } from "node:zlib";
import { detectFormat, readResumeText } from "../readResumeText.js";
import { docx, pdfWith, zip } from "./fakeResumeAndGemini.js";

// The start of a zip holding the named entry: enough for detectFormat, which only reads entry names.
function zipWith(entry: string): Uint8Array {
  return new Uint8Array(Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(26), Buffer.from(entry)]));
}

describe("detectFormat", () => {
  it("reads PDFs and Word documents from their bytes", () => {
    assert.equal(detectFormat(new Uint8Array(Buffer.from("%PDF-1.7\n")))?.extension, "pdf");
    assert.equal(detectFormat(zipWith("word/document.xml"))?.extension, "docx");
  });

  it("rejects spreadsheets, slide decks and other files", () => {
    assert.equal(detectFormat(zipWith("xl/workbook.xml")), null);
    assert.equal(detectFormat(zipWith("ppt/presentation.xml")), null);
    assert.equal(detectFormat(new Uint8Array(Buffer.from("\xd0\xcf\x11\xe0", "latin1"))), null); // legacy .doc
    assert.equal(detectFormat(new Uint8Array(Buffer.from("plain text resume"))), null);
  });
});

const PDF = { mime: "application/pdf", extension: "pdf" } as const;
const DOCX = { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: "docx" } as const;
const NURSE = pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
describe("readResumeText", () => {
  it("reads a PDF's and a .docx's text", async () => {
    assert.match(await readResumeText(NURSE, PDF), /Registered nurse/);
    assert.equal(await readResumeText(docx("Registered nurse"), DOCX), "Registered nurse");
  });

  it("starts its reader without this process's TypeScript loader, which takes 400 MB a reader", async () => {
    const fork = mock.method(childProcess, "fork");
    syncBuiltinESMExports();
    try {
      await readResumeText(NURSE, PDF);
      assert.deepEqual((fork.mock.calls[0]!.arguments[2] as { execArgv: string[] }).execArgv, ["--max-old-space-size=256"]);
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  it("fails a zip bomb on its own when it runs out of memory, and reads the next file", async () => {
    await assert.rejects(readResumeText(docx("Registered nurse", 3_000_000), DOCX), /too much memory/);
    assert.match(await readResumeText(NURSE, PDF), /Registered nurse/);
  });

  it("stops reading a small PDF that unpacks to hundreds of megabytes", async () => {
    await assert.rejects(readResumeText(pdfWith(deflateSync(Buffer.alloc(500 * 1024 * 1024, " "))), PDF), /too much memory/);
  });

  it("fails a small file that inflates to far more than its text, which the heap limit doesn't count", async () => {
    const megabyte = deflateRawSync(Buffer.alloc(1024 * 1024), { finishFlush: constants.Z_SYNC_FLUSH });
    const data = Buffer.concat([...Array<Buffer>(2_000).fill(megabyte), deflateRawSync(Buffer.alloc(0))]);
    await assert.rejects(readResumeText(zip([{ name: "word/document.xml", content: Buffer.alloc(1), data }]), DOCX), /too much memory/);
  });

  it("fails a file that doesn't answer within 30s", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const read = readResumeText(NURSE, PDF);
      mock.timers.tick(30_000);
      await assert.rejects(read, /took longer than 30s/);
    } finally {
      mock.timers.reset();
    }
  });
});
