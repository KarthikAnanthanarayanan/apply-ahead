import { databasePool, supabase } from "../client.js";

const RESUME_BUCKET = "resumes";

export type ParseStatus = "parsing" | "ready" | "failed";

export interface ResumeRow {
  id: string;
  user_id: string;
  file_path: string; // the user id (older uploads: <user id>/<file name>), kept once the file is deleted
  file_hash: string;
  uploaded_at: string;
  parse_status: ParseStatus;
}

const RESUME_COLUMNS = "id, user_id, file_path, file_hash, uploaded_at, parse_status";

// The user's one resume: their latest upload.
export async function loadResume(userId: string): Promise<ResumeRow | null> {
  const { data, error } = await supabase.from("resumes").select(RESUME_COLUMNS).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data as ResumeRow | null;
}

// Gemini's reading of the user's resume, once it's parsed.
export async function loadParsedProfile(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("user_id", userId)
    .eq("parse_status", "ready")
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data?.gemini_profile;
}

// Makes this upload the user's one resume, parsing: their earlier upload and its parse are replaced, and the parse is
// counted toward the day's. A day's window starts at its first parse and ends 24 hours later. Null, changing nothing,
// when limit parses have started in the window.
export async function replaceResume(userId: string, fileHash: string, limit: number): Promise<ResumeRow | null> {
  const { rows } = await databasePool().query<ResumeRow>(
    `insert into resumes as r (user_id, file_path, file_hash, parses_today, parse_window_started_at)
     values ($1::uuid, $1::text, $2, 1, now())
     on conflict (user_id) do update set
       file_path = excluded.file_path,
       file_hash = excluded.file_hash,
       gemini_profile = null,
       parse_status = 'parsing',
       uploaded_at = now(),
       parses_today = case when r.parse_window_started_at > now() - interval '24 hours' then r.parses_today + 1 else 1 end,
       parse_window_started_at =
         case when r.parse_window_started_at > now() - interval '24 hours' then r.parse_window_started_at else now() end
     where r.parse_window_started_at is null or r.parse_window_started_at <= now() - interval '24 hours' or r.parses_today < $3
     returning id, user_id, file_path, file_hash, parse_status, to_json(uploaded_at) #>> '{}' as uploaded_at`,
    [userId, fileHash, limit],
  );
  return rows[0] ?? null;
}

// Deletes a resume's file once its parse is over, unless a newer upload, still parsing, uses the same path.
export async function deleteResumeFile(userId: string, filePath: string): Promise<void> {
  const { count, error } = await supabase
    .from("resumes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("file_path", filePath)
    .eq("parse_status", "parsing");
  if (error) throw new Error(`Could not check resume file: ${error.message}`);
  if (count) return;
  const { error: storageError } = await supabase.storage.from(RESUME_BUCKET).remove([filePath]);
  if (storageError) throw new Error(`Could not delete resume file: ${storageError.message}`);
}

// False when the upload was replaced or deleted, or is no longer parsing.
export async function saveParsedProfile(userId: string, fileHash: string, profile: unknown): Promise<boolean> {
  const { data, error } = await supabase
    .from("resumes")
    .update({ gemini_profile: profile, parse_status: "ready" })
    .eq("user_id", userId)
    .eq("file_hash", fileHash)
    .eq("parse_status", "parsing")
    .select("id");
  if (error) throw new Error(`Could not save parsed resume: ${error.message}`);
  return data.length > 0;
}

// Why it failed is only logged: the user is asked to upload a resume again, whatever the reason. An upload that has
// since replaced this one is left parsing.
export async function markResumeFailed(userId: string, fileHash: string, reason: string): Promise<void> {
  console.log(`user ${userId}: resume failed: ${reason}`);
  const { error } = await supabase
    .from("resumes")
    .update({ parse_status: "failed" })
    .eq("user_id", userId)
    .eq("file_hash", fileHash)
    .eq("parse_status", "parsing");
  if (error) throw new Error(`Could not mark resume failed: ${error.message}`);
}

export async function uploadResumeFile(filePath: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await supabase.storage.from(RESUME_BUCKET).upload(filePath, bytes, { contentType, upsert: true });
  if (error) throw new Error(`Could not store resume: ${error.message}`);
}

// The file's bytes, or null when there's no file at the path.
export async function downloadResumeFile(filePath: string): Promise<Uint8Array | null> {
  const { data: file, error } = await supabase.storage.from(RESUME_BUCKET).download(filePath);
  if (error && (error as { statusCode?: string }).statusCode === "404") return null;
  if (error) throw new Error(`Could not download resume: ${error.message}`);
  return new Uint8Array(await file.arrayBuffer());
}
