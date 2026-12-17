import { type Database, databasePool, supabase } from "../../../../client.js";

const RESUME_BUCKET = "resumes"; // each user's file is stored at their user id

export type ParseStatus = "parsing" | "ready" | "failed";

export interface ResumeRow {
  id: string;
  user_id: string;
  file_hash: string;
  uploaded_at: string;
  parse_status: ParseStatus;
  gemini_profile: unknown; // Gemini's reading once it's parsed; a new upload clears it
}

// The user's one resume.
export async function loadResume(userId: string, db: Database = databasePool()): Promise<ResumeRow | null> {
  const { rows } = await db.query<ResumeRow>(
    `select id, user_id, file_hash, to_json(uploaded_at) #>> '{}' as uploaded_at, parse_status, gemini_profile
     from resumes
     where user_id = $1`,
    [userId],
  );
  return rows[0] ?? null;
}

// Makes this upload the user's one resume, parsing: their earlier upload and its parse are replaced, and the parse is
// counted toward the day's. A day's window starts at its first parse and ends 24 hours later. Null, changing nothing,
// when limit parses have started in the window.
export async function replaceResume(userId: string, fileHash: string, limit: number): Promise<ResumeRow | null> {
  const { rows } = await databasePool().query<ResumeRow>(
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
     where r.parse_window_started_at is null or r.parse_window_started_at <= now() - interval '24 hours' or r.parses_today < $3
     returning id, user_id, file_hash, parse_status, gemini_profile, to_json(uploaded_at) #>> '{}' as uploaded_at`,
    [userId, fileHash, limit],
  );
  return rows[0] ?? null;
}

// Deletes the user's resume file once its parse is over, keeping the row, unless a newer upload, still parsing, has
// replaced the file.
export async function deleteResumeFile(userId: string, db: Database = databasePool()): Promise<void> {
  const { rows } = await db.query<{ parsing: boolean }>(
    `select exists (select 1 from resumes where user_id = $1 and parse_status = 'parsing') as parsing`,
    [userId],
  );
  if (rows[0]!.parsing) return;
  const { error: storageError } = await supabase.storage.from(RESUME_BUCKET).remove([userId]);
  if (storageError) throw new Error(`Could not delete resume file: ${storageError.message}`);
}

// False when the upload was replaced or deleted, or is no longer parsing.
export async function saveParsedProfile(
  userId: string,
  fileHash: string,
  profile: unknown,
  db: Database = databasePool(),
): Promise<boolean> {
  const { rowCount } = await db.query(
    `update resumes set gemini_profile = $3::jsonb, parse_status = 'ready'
     where user_id = $1 and file_hash = $2 and parse_status = 'parsing'`,
    [userId, fileHash, JSON.stringify(profile)],
  );
  return rowCount! > 0;
}

// The user is asked to upload a resume again, whatever the reason. An upload that has
// since replaced this one is left parsing.
export async function markResumeFailed(userId: string, fileHash: string, db: Database = databasePool()): Promise<void> {
  await db.query(`update resumes set parse_status = 'failed' where user_id = $1 and file_hash = $2 and parse_status = 'parsing'`, [
    userId,
    fileHash,
  ]);
}

export async function uploadResumeFile(userId: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await supabase.storage.from(RESUME_BUCKET).upload(userId, bytes, { contentType, upsert: true });
  if (error) throw new Error(`Could not store resume: ${error.message}`);
}

// The user's resume file, or null when there's none.
export async function downloadResumeFile(userId: string): Promise<Uint8Array | null> {
  const { data: file, error } = await supabase.storage.from(RESUME_BUCKET).download(userId);
  if (error && error.statusCode === "404") return null;
  if (error) throw new Error(`Could not download resume: ${error.message}`);
  return new Uint8Array(await file.arrayBuffer());
}
