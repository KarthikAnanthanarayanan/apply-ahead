import { deflateRawSync } from "node:zlib";

// A made-up resume for the tests to upload and parse.
export const RESUME_TEXT = `Jack O'Brien
A-Grade Electrician | Ipswich QLD | 0400 555 303 | jack.obrien.sparky@example.com

SUMMARY
Licensed electrician (QLD Electrical Licence 123456) with 8 years in commercial and industrial work since finishing my apprenticeship. Looking for a leading hand or senior electrician role in Brisbane's west.

EXPERIENCE
Electrician / Leading Hand, Stowe Australia, Brisbane (2021 - present)
- Lead a crew of 4 on commercial fit-outs up to $3M, including the Springfield Central office tower
- Install and test switchboards, LV distribution and emergency lighting to AS/NZS 3000
- Mentor 2 apprentices through their Cert III
Electrician, Ipswich Electrical Services (2018 - 2021)
- Domestic and light commercial installs, solar PV connections and fault finding
Apprentice Electrician, Ipswich Electrical Services (2014 - 2018)

QUALIFICATIONS
Certificate III in Electrotechnology Electrician (UEE30811), TAFE Queensland, 2018
QLD Electrical Licence (unrestricted)
White Card, Working at Heights, EWP licence (yellow card), Confined Spaces
LVR and CPR (renewed 2025)
Testing and tagging

SKILLS
Switchboard installation, cable pulling and termination, PLC basics (Allen-Bradley), fault finding, reading drawings, solar PV, data cabling (Cat6)

Driver licence: Open QLD C class, own tools and ute.`;

// A one-page PDF whose page content is the given (already deflated) stream.
export function pdfWith(content: Buffer): Uint8Array {
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content, Buffer.from("\nendstream")]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  const chunks = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let length = chunks[0]!.length;
  objects.forEach((object, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    chunks.push(chunk);
    length += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(chunks));
}

// A zip record's header: its signature, then zeros to its size.
function header(signature: number, size: number) {
  const h = Buffer.alloc(size);
  h.writeUInt32LE(signature, 0);
  return h;
}

// A zip of the given parts, each deflated.
export function zip(parts: { name: string; content: Buffer; data?: Buffer }[]): Uint8Array {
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

// A .docx with the paragraph count times.
export const docx = (paragraph: string, count = 1) =>
  zip([
    {
      name: "word/document.xml",
      content: Buffer.from(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${`<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`.repeat(count)}</w:body></w:document>`,
      ),
    },
  ]);

const realFetch = globalThis.fetch;

// Gemini answers every request with answer(), counted; every other request (Supabase) goes through.
export const gemini = (answer: () => Response | Promise<Response>) => {
  const calls = { count: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).includes("generativelanguage.googleapis.com")) return realFetch(input, init);
    calls.count++;
    return answer();
  }) as typeof fetch;
  return calls;
};
export const answerWith = (profile: unknown) =>
  Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(profile) }] } }] });

export const PROFILE = {
  level: "mid",
  years_experience: 8,
  suggested_roles: ["Electrician"],
  skills: [],
  experience: [],
  education: [],
  projects: [],
  contact: {},
  achievements: [],
  certifications: [],
};
