import { databasePool, supabase } from "../../../../client.js";
import type { ResumeProfile } from "../../../../../server/matching/profile/helpers/profileSchemas.js";

const RESUME_BUCKET = "resumes"; // each user's file is stored at their user id

export type ParseStatus = "parsing" | "ready" | "failed";

// Thrown by replaceResume when the user has used up the day's parses.
export const dailyParsesUsedUp = new Error("The day's resume parses are used up");

export interface ResumeRow {
  id: string;
  user_id: string;
  file_hash: string;
  uploaded_at: string;
  parse_status: ParseStatus;
  gemini_profile: ResumeProfile | null; // Gemini's reading once it's parsed; a new upload clears it
}

// The user's one, latest resume (resume is loaded initially before conifrm then profile is loaded containing user edits)
export async function loadResume(userId: string): Promise<ResumeRow | null> {
  const { rows } = await databasePool().query<ResumeRow>(
    `select id, user_id, file_hash, to_json(uploaded_at) #>> '{}' as uploaded_at, parse_status, gemini_profile
     from resumes
     where user_id = $1`,
    [userId],
  );
  return rows[0] ?? null;
}

// just resets everything
export async function replaceResume(userId: string, fileHash: string, limit: number): Promise<void> {
  const { rowCount } = await databasePool().query(
    `insert into resumes as r (user_id, file_hash, parses_today, parse_window_started_at)
     values ($1, $2, 1, now())
     on conflict (user_id) do update set
       file_hash = excluded.file_hash,
       gemini_profile = null,
       parse_status = 'parsing',
       uploaded_at = now(),
       parses_today = case when r.parse_window_started_at > now() - interval '24 hours' then r.parses_today + 1 else 1 end,
       parse_window_started_at =
         case when r.parse_window_started_at > now() - interval '24 hours' then r.parse_window_started_at else now() end
     where r.parse_window_started_at is null or r.parse_window_started_at <= now() - interval '24 hours' or r.parses_today < $3`,
    [userId, fileHash, limit],
  );
  if (rowCount === 0) throw dailyParsesUsedUp;
}

// Deletes the user's resume file once its parse is over, keeping the row
export async function deleteResumeFile(userId: string): Promise<void> {
  const { rows } = await databasePool().query<{ parsing: boolean }>(
    `select exists (select 1 from resumes where user_id = $1 and parse_status = 'parsing') as parsing`,
    [userId],
  );

  if (rows[0]!.parsing) return; // a newer upload has replaced the file and is still being read
  const { error: storageError } = await supabase.storage.from(RESUME_BUCKET).remove([userId]);
  if (storageError) throw new Error(`Could not delete resume file: ${storageError.message}`);
}

// Saves nothing when the upload was replaced or deleted, or is no longer parsing.
export async function saveParsedProfile(userId: string, fileHash: string, profile: ResumeProfile): Promise<void> {
  await databasePool().query(
    `update resumes set gemini_profile = $3::jsonb, parse_status = 'ready'
     where user_id = $1 and file_hash = $2 and parse_status = 'parsing'`,
    [userId, fileHash, JSON.stringify(profile)],
  );
}

// on last try
export async function markResumeFailed(userId: string, fileHash: string): Promise<void> {
  await databasePool().query(
    `update resumes set parse_status = 'failed' where user_id = $1 and file_hash = $2 and parse_status = 'parsing'`,
    [userId, fileHash],
  );
}

export async function uploadResumeFile(userId: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await supabase.storage.from(RESUME_BUCKET).upload(userId, bytes, { contentType, upsert: true });
  if (error) throw new Error(`Could not store resume: ${error.message}`);
}

// The user's resume file, or null when there's none.
export async function downloadResumeFile(userId: string, fileHash?: string): Promise<Uint8Array | null> {
  const { data: file, error } = await supabase.storage.from(RESUME_BUCKET).download(userId, { cacheNonce: fileHash });
  if (error && error.statusCode === "404") return null;
  if (error) throw new Error(`Could not download resume: ${error.message}`);
  return new Uint8Array(await file.arrayBuffer());
}
