import { retrySave } from "../../../../database/client.js";
import {
  deleteOlderResumes,
  deleteResumeFile,
  downloadResumeFile,
  loadLatestResume,
  loadResume,
  markResumeFailed,
  type ResumeRow,
  saveParsedProfile,
} from "../../../../database/queries/resumes.js";
import { askGeminiForProfile } from "./askGeminiForProfile.js";
import { GeminiDailyQuotaError, GeminiRefusedError } from "../gemini/geminiClient.js";
import { FairLine } from "../gemini/generate.js";
import { detectFormat, READERS, readers } from "./readResumeText.js";
import { UNSUPPORTED_FILE } from "./uploadResume.js";
import { errorMessage } from "../../errorMessage.js";

export interface ParseResumeData {
  userId: string;
  resumeId: string;
  reparse?: boolean; // a file read before and failed, uploaded again: its Gemini request waits behind first uploads
}

const MIN_TEXT_CHARS = 200; // less than this is a scanned or image-only resume
const MAX_TEXT_CHARS = 30_000; // about 10 pages, keeps one Gemini request small

const SCANNED_FILE = "No text was found in the file. Upload a resume with selectable text, not a scan.";
const GEMINI_FAILED = "We couldn't read your resume just now. Please upload it again.";
const SUPERSEDED = "A newer resume was uploaded.";
const NOT_A_RESUME = "This doesn't look like a resume. Upload one with your experience, education or skills.";
const FILE_GONE = "We couldn't find the file. Please upload it again.";
class UnparseableResume extends Error {}

// Files read at once, one per reader thread of up to 256 MB (readResumeText.ts): reading a file takes a few
// milliseconds once its thread is up, so many uploads at once queue here briefly, the user's first upload first.
const reading = new FairLine(() => ({ maxInFlight: READERS, perWindow: Number.MAX_SAFE_INTEGER }));

// Resumes this process has already asked Gemini to read: asking again (pg-boss retrying the job) is a retry, which
// waits behind first uploads. Forgotten once the resume is parsed or has failed for good.
const askedBefore = new Set<string>();

export async function parseResume(
  queueParse: (data: ParseResumeData) => Promise<void>,
  { userId, resumeId, reparse }: ParseResumeData,
  lastAttempt: boolean,
): Promise<void> {
  const resume = await loadResume(resumeId);
  if (!resume || resume.parse_status !== "parsing") {
    console.log(`resume ${resumeId}: deleted or already parsed, skipping`);
    return;
  }
  if (await supersede(queueParse, resume)) return;

  let profile;
  try {
    const text = await reading.run({ key: userId }, async () => {
      const bytes = await downloadResumeFile(resume.file_path);
      if (!bytes) throw new UnparseableResume(FILE_GONE);
      const format = detectFormat(bytes);
      if (!format) throw new UnparseableResume(UNSUPPORTED_FILE);
      let text: string;
      try {
        text = await readers.read(bytes, format);
      } catch (err) {
        // The reader's own reasons are told to the user; other errors, which can hold server paths, only logged.
        const reason = errorMessage(err);
        if (READER_REASONS.some((pattern) => pattern.test(reason))) throw new UnparseableResume(`The file couldn't be read: ${reason}`);
        console.warn(`resume text extraction failed: ${reason}`);
        throw new UnparseableResume("The file couldn't be read.");
      }
      if (text.length < MIN_TEXT_CHARS) throw new UnparseableResume(SCANNED_FILE);
      // Whether the text reads as a resume, checked before Gemini is asked to read it: it names at least two of a
      // resume's sections and a year, or one section, a year and a way to contact them. An invoice, essay or form doesn't.
      const sections = RESUME_SECTIONS.filter((section) => section.test(text)).length;
      if (!YEAR.test(text) || !(sections >= 2 || (sections === 1 && CONTACT.test(text)))) throw new UnparseableResume(NOT_A_RESUME);
      return text;
    });
    const requester = { key: userId, again: reparse === true || askedBefore.has(resume.id) };
    askedBefore.add(resume.id);
    profile = await askGeminiForProfile(`Resume:\n${text.slice(0, MAX_TEXT_CHARS)}`, requester);
  } catch (err) {
    if (err instanceof UnparseableResume) {
      await markResumeFailed(resume.id, err.message);
      await deleteFile(resume);
      return;
    }
    if (!(await loadResume(resume.id))) {
      askedBefore.delete(resume.id);
      console.log(`resume ${resume.id}: deleted while it was being parsed`);
      await deleteFile(resume);
      return;
    }
    // Neither a retry within the day nor a pg-boss retry gets past every model refusing (the fallback included) or
    // the daily quota, so the user is told now instead of after every retry fails.
    const refused = err instanceof GeminiDailyQuotaError || err instanceof GeminiRefusedError;
    if (lastAttempt || refused) {
      askedBefore.delete(resume.id);
      await markResumeFailed(resume.id, GEMINI_FAILED);
      await deleteFile(resume);
    }
    if (refused) return;
    throw err;
  }
  askedBefore.delete(resume.id);

  if (await supersede(queueParse, resume)) return;
  const saved = await retrySave(() => saveParsedProfile(resume.id, profile));
  if (!saved) {
    console.log(`resume ${resume.id}: deleted while it was being parsed`);
    await deleteFile(resume);
    return;
  }
  await deleteFile(resume);
  await deleteOlderResumes(resume);
  console.log(`user ${userId}: resume ${resume.id} parsed`);
}

// The headings a resume has, at least two of which it names.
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

// When a newer upload exists, marks this one failed and makes sure the newest one is queued.
async function supersede(queueParse: (data: ParseResumeData) => Promise<void>, resume: ResumeRow): Promise<boolean> {
  const latest = await loadLatestResume(resume.user_id);
  if (!latest || latest.id === resume.id) return false;
  console.log(`resume ${resume.id}: replaced by newer upload ${latest.id}, discarding`);
  await markResumeFailed(resume.id, SUPERSEDED);
  await deleteFile(resume);
  if (latest.parse_status === "parsing") await queueParse({ userId: resume.user_id, resumeId: latest.id });
  return true;
}

// A resume's file is needed only while it parses: it's deleted as soon as the parse is saved, or the resume fails for
// good, is replaced by a newer upload or is deleted. Only the parse is kept, and the file's path for its name.
async function deleteFile(resume: ResumeRow): Promise<void> {
  await retrySave(() => deleteResumeFile(resume)).catch((err) =>
    console.error(`resume ${resume.id}: deleting its file failed: ${errorMessage(err)}`),
  );
}

const READER_REASONS = [/^reading it took longer than/, /^it needed too much memory$/, /^the reader stopped/, /^The file/];
