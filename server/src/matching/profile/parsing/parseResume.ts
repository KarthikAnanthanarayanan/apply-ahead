import { retrySave } from "../../../../../database/client.js";
import {
  deleteResumeFile,
  downloadResumeFile,
  loadResume,
  markResumeFailed,
  saveParsedProfile,
} from "../../../../../database/queries/resumes.js";
import { askGeminiForProfile } from "./askGeminiForProfile.js";
import { detectFormat, readResumeText } from "./readResumeText.js";

export interface ParseResumeData {
  userId: string;
}

const MAX_TEXT_CHARS = 30_000; // 10 pages is max to keep gemini req small

// Parse resume for
export async function parseResume({ userId }: ParseResumeData, lastAttempt: boolean): Promise<void> {
  const { file_hash } = (await loadResume(userId))!;
  try {
    const bytes = (await downloadResumeFile(userId))!;
    const text = await readResumeText(bytes, detectFormat(bytes)!);
    // just some validation
    if (
      text.length < 200 ||
      !YEAR.test(text) ||
      RESUME_SECTIONS.filter((section) => section.test(text)).length + Number(CONTACT.test(text)) < 2
    )
      throw new Error("not a resume");
    const profile = await askGeminiForProfile(`Resume:\n${text.slice(0, MAX_TEXT_CHARS)}`, userId);
    await retrySave(() => saveParsedProfile(userId, file_hash, profile));
  } catch (err) {
    if (!lastAttempt) throw err;
    await markResumeFailed(userId, file_hash, (err as Error).message);
  }
  await retrySave(() => deleteResumeFile(userId)).catch(console.error); // delete to free up space for privacy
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
