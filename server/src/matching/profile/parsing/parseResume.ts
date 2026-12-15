import { retrySave } from "../../../../../database/client.js";
import {
  deleteResumeFile,
  downloadResumeFile,
  loadResume,
  markResumeFailed,
  saveParsedProfile,
} from "../../../../../database/queries/resumes.js";
import { askGeminiForProfile } from "./askGeminiForProfile.js";
import { detectFormat, readers } from "./readResumeText.js";

export interface ParseResumeData {
  userId: string;
}

const MAX_TEXT_CHARS = 30_000; // 10 pages is max to keep gemini req small

// Parses the user's one resume, then deletes its file: only the parse is kept. An error fails the job for pg-boss to try
// again, and on the last attempt marks the resume failed, so the user is asked for it again. Saving and deleting check
// the row's file hash and status, so the parse of an upload replaced while it parsed is neither saved nor deletes the
// newer upload's file.
export async function parseResume({ userId }: ParseResumeData, lastAttempt: boolean): Promise<void> {
  const { file_path, file_hash } = (await loadResume(userId))!;
  try {
    const bytes = (await downloadResumeFile(file_path))!;
    const text = await readers.read(bytes, detectFormat(bytes)!);
    // Under 200 characters is a scan. A resume names a year and two of its headings, or one and a way to contact them:
    // an invoice, essay or form doesn't.
    if (
      text.length < 200 ||
      !YEAR.test(text) ||
      RESUME_SECTIONS.filter((section) => section.test(text)).length + Number(CONTACT.test(text)) < 2
    )
      throw new Error("not a resume");
    const profile = await askGeminiForProfile(`Resume:\n${text.slice(0, MAX_TEXT_CHARS)}`, { key: userId });
    await retrySave(() => saveParsedProfile(userId, file_hash, profile));
  } catch (err) {
    if (!lastAttempt) throw err;
    await markResumeFailed(userId, file_hash, (err as Error).message);
  }
  await retrySave(() => deleteResumeFile(userId, file_path)).catch(console.error);
}

const RESUME_SECTIONS: RegExp[] = [
  /\b(work |professional |employment |career |relevant )?(experience|employment|work history|career history)\b/i,
  /\b(education|qualifications|academic|degree|university|tafe|bachelor|diploma|certificate (i|ii|iii|iv)\b)/i,
  /\b(skills|competencies|expertise|technical skills|core skills)\b/i,
  /\b(projects|portfolio)\b/i,
  /\b(summary|profile|objective|about me)\b/i,
  /\b(certifications?|licen[cs]es?|registrations?)\b/i,
  /\b(referees|references)\b/i,
  /\b(volunteer(ing)?|achievements|awards|interests)\b/i,
];
const YEAR = /\b(19[6-9]\d|20[0-4]\d)\b/;
const CONTACT = /[\w.+-]+@[\w-]+\.[\w.]+|(\+?61|\b0)[2-478](\s?\d){8}\b|linkedin\.com/i;
