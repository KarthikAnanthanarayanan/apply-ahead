import { databasePool, supabase } from "../client.js";

const RESUME_BUCKET = "resumes";

export type ParseStatus = "parsing" | "ready" | "failed";

export interface ResumeRow {
  id: string;
  user_id: string;
  file_path: string; // <user id>/<the name it was uploaded under> (server/src/matching/profile/uploadResume.ts: resumeFilePath), kept once the file is deleted
  uploaded_at: string;
  parse_status: ParseStatus;
}

const RESUME_COLUMNS = "id, user_id, file_path, uploaded_at, parse_status";

// The user's newest upload, the one their profile comes from once it's parsed.
export async function loadLatestResume(userId: string): Promise<ResumeRow | null> {
  const { data, error } = await supabase
    .from("resumes")
    .select(RESUME_COLUMNS)
    .eq("user_id", userId)
    .order("uploaded_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data as ResumeRow | null;
}

export async function loadResume(id: string): Promise<ResumeRow | null> {
  const { data, error } = await supabase.from("resumes").select(RESUME_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(`Could not look up resume: ${error.message}`);
  return data as ResumeRow | null;
}

// The user's uploads of this file (the same bytes), newest first: at most one that didn't fail, and any that did.
export async function loadUploads(userId: string, fileHash: string): Promise<ResumeRow[]> {
  const { data, error } = await supabase
    .from("resumes")
    .select(RESUME_COLUMNS)
    .eq("user_id", userId)
    .eq("file_hash", fileHash)
    .order("uploaded_at", { ascending: false });
  if (error) throw new Error(`Could not look up resume: ${error.message}`);
  return data as ResumeRow[];
}

export async function loadLatestParsedProfile(userId: string): Promise<unknown> {
  const { data, error } = await supabase
    .from("resumes")
    .select("gemini_profile")
    .eq("user_id", userId)
    .eq("parse_status", "ready")
    .order("uploaded_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data?.gemini_profile;
}

export async function loadParsedProfile(resumeId: string): Promise<unknown> {
  const { data, error } = await supabase.from("resumes").select("gemini_profile").eq("id", resumeId).maybeSingle();
  if (error) throw new Error(`Could not load resume: ${error.message}`);
  return data?.gemini_profile;
}

// Adds the user's upload as a new resume, parsing: added false when it's this file's row that's already there (two
// uploads of a file at once make one row), null when they've uploaded limit resumes in the last 24 hours. The user's
// lock, held until commit, makes their uploads take turns, so each reads the rows the one before it saved.
export async function addResume(
  userId: string,
  filePath: string,
  fileHash: string,
  limit: number,
): Promise<{ row: ResumeRow; added: boolean } | null> {
  const client = await databasePool().connect();
  let broken = false;
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtextextended('add_resume ' || $1::text, 0))", [userId]);
    const { rows: uploaded } = await client.query<ResumeRow>(
      `select id, user_id, file_path, parse_status, to_json(uploaded_at) #>> '{}' as uploaded_at
       from resumes
       where user_id = $1 and file_hash = $2 and parse_status <> 'failed'`,
      [userId, fileHash],
    );
    if (uploaded[0]) {
      await client.query("commit");
      return { row: uploaded[0], added: false };
    }
    const { rows: added } = await client.query<ResumeRow>(
      `insert into resumes (user_id, file_path, file_hash)
       select $1::uuid, $2, $3
       where (select count(*) from resumes where user_id = $1 and uploaded_at > now() - interval '24 hours') < $4
       returning id, user_id, file_path, parse_status, to_json(uploaded_at) #>> '{}' as uploaded_at`,
      [userId, filePath, fileHash, limit],
    );
    await client.query("commit");
    return added[0] ? { row: added[0], added: true } : null;
  } catch (err) {
    await client.query("rollback").catch(() => (broken = true));
    throw err;
  } finally {
    client.release(broken); // a connection that can't even roll back isn't handed out again
  }
}

export async function deleteResume(resumeId: string): Promise<void> {
  const { error } = await supabase.from("resumes").delete().eq("id", resumeId);
  if (error) throw new Error(`Could not delete resume: ${error.message}`);
}

// Deletes a resume's file once it's done parsing: only its parse is kept, and its path for the name. A newer upload of
// the same name, still parsing, uses the same file, which is then left for it.
export async function deleteResumeFile(resume: Pick<ResumeRow, "id" | "user_id" | "file_path">): Promise<void> {
  const { count, error } = await supabase
    .from("resumes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", resume.user_id)
    .eq("file_path", resume.file_path)
    .eq("parse_status", "parsing")
    .neq("id", resume.id);
  if (error) throw new Error(`Could not check resume file: ${error.message}`);
  if (count) return;
  const { error: storageError } = await supabase.storage.from(RESUME_BUCKET).remove([resume.file_path]);
  if (storageError) throw new Error(`Could not delete resume file: ${storageError.message}`);
}

// The row's uploaded_at after the update, or null when the row is gone.
export async function updateResume(resumeId: string, changes: Partial<ResumeRow>): Promise<string | null> {
  const { data, error } = await supabase.from("resumes").update(changes).eq("id", resumeId).select("uploaded_at");
  if (error) throw new Error(`Could not update resume: ${error.message}`);
  return data.length === 0 ? null : (data[0]!.uploaded_at as string);
}

// False when the resume was deleted, or is no longer parsing.
export async function saveParsedProfile(resumeId: string, profile: unknown): Promise<boolean> {
  const { data, error } = await supabase
    .from("resumes")
    .update({ gemini_profile: profile, parse_status: "ready" })
    .eq("id", resumeId)
    .eq("parse_status", "parsing")
    .select("id");
  if (error) throw new Error(`Could not save parsed resume: ${error.message}`);
  return data.length > 0;
}

// Why it failed is only logged: the user is asked to upload a resume again, whatever the reason.
export async function markResumeFailed(resumeId: string, reason: string): Promise<void> {
  console.log(`resume ${resumeId}: failed: ${reason}`);
  const { error } = await supabase.from("resumes").update({ parse_status: "failed" }).eq("id", resumeId).eq("parse_status", "parsing");
  if (error) throw new Error(`Could not mark resume failed: ${error.message}`);
}

// The resumes uploaded before this one go: deleted after a day, until then kept without their parse to count towards
// the day's uploads, and their files deleted, but not a file a newer upload still parsing uses. Only older ones, never
// every other one: one uploaded since may be parsing.
export async function deleteOlderResumes(newestResume: ResumeRow): Promise<void> {
  const retired = await databasePool()
    .query<{ file_path: string }>(
      `with keep as (
         select user_id, uploaded_at from resumes where id = $1
       ),
       older as (
         select r.id, r.file_path, r.uploaded_at <= now() - interval '24 hours' as expired
         from resumes r, keep k
         where r.user_id = k.user_id and r.id <> $1 and r.uploaded_at < k.uploaded_at
       ),
       deleted as (
         delete from resumes r using older o where r.id = o.id and o.expired returning r.file_path
       ),
       failed as (
         update resumes r set parse_status = 'failed', gemini_profile = null
         from older o where r.id = o.id and not o.expired
         returning r.file_path
       )
       select distinct gone.file_path
       from (select file_path from deleted union all select file_path from failed) gone
       where not exists (
         select 1 from resumes p, keep k
         where p.user_id = k.user_id and p.file_path = gone.file_path and p.parse_status = 'parsing'
           and p.id <> $1 and p.id not in (select id from older)
       )`,
      [newestResume.id],
    )
    .catch((err: Error) => console.error(`user ${newestResume.user_id}: deleting previous resumes failed: ${err.message}`));
  if (!retired) return;
  const paths = retired.rows.map((row) => row.file_path).filter((path) => !path.endsWith("/")); // one uploaded without a name has no file
  if (paths.length === 0) return;
  const { error: storageError } = await supabase.storage.from(RESUME_BUCKET).remove(paths);
  if (storageError) {
    console.error(`user ${newestResume.user_id}: deleting previous resume files failed: ${storageError.message}`);
  }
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
