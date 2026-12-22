import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { describe, it, mock } from "node:test";
import { constants, deflateRawSync, deflateSync } from "node:zlib";
import { detectFormat, readResumeText } from "../readResumeText.js";
import { pdfWith } from "./fakeResumeAndGemini.js";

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

// A zip record's header: its signature, then zeros to its size.
function header(signature: number, size: number) {
  const h = Buffer.alloc(size);
  h.writeUInt32LE(signature, 0);
  return h;
}

// A zip of the given parts, each deflated.
function zip(parts: { name: string; content: Buffer; data?: Buffer }[]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, content, data = deflateRawSync(content, { level: 1 }) } of parts) {
    const nameBytes = Buffer.from(name);
    const local = header(0x04034b50, 30);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = header(0x02014b50, 46);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

const PDF = { mime: "application/pdf", extension: "pdf" } as const;
const DOCX = { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: "docx" } as const;
const NURSE = pdfWith(deflateSync(Buffer.from("BT /F1 12 Tf 10 700 Td (Registered nurse) Tj ET")));
// A .docx with the paragraph count times.
const docx = (paragraph: string, count = 1) =>
  zip([
    {
      name: "word/document.xml",
      content: Buffer.from(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${`<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`.repeat(count)}</w:body></w:document>`,
      ),
    },
  ]);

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
