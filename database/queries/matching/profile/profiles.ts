import { databasePool, supabase } from "../../../client.js";
import type { ConfirmedProfile } from "../../../../server/matching/profile/helpers/profileSchemas.js";

// resumes.user_id references profiles, so create profile first.
export async function createProfileIfMissing(userId: string): Promise<void> {
  const { error } = await supabase.from("profiles").upsert({ id: userId }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not create profile: ${error.message}`);
}

// Whether a confirmed user's matches are out of date: never scored in full, or a job changed or a model was saved since
// the last full run read them. False without a confirmed profile.
export async function areMatchesStale(userId: string): Promise<boolean> {
  const { rows } = await databasePool().query<{ stale: boolean | null }>(
    `select p.scored_at is null
              or exists (select 1 from jobs where changed_at > p.scored_at)
              or exists (select 1 from match_models where trained_at > p.scored_at) as stale
     from profiles p
     where p.id = $1 and p.level is not null and p.wanted_roles <> '{}'`,
    [userId],
  );
  return rows[0]?.stale === true;
}

// When the user's last matching run read the jobs, or null while one is under way or after one failed.
export async function saveScoredAt(userId: string, at: string | null): Promise<void> {
  await databasePool().query("update profiles set scored_at = $2 where id = $1", [userId, at]);
}

// The profile the user confirmed, with wanted_roles in the order the user gave them. Null until they confirm one: uploading a
// resume first makes the row without a level or roles.
export async function loadProfile(userId: string): Promise<ConfirmedProfile | null> {
  const { rows } = await databasePool().query<ConfirmedProfile>(
    `select level, years_experience, skills, education, experience, projects, contact, achievements, certifications, wanted_roles
     from profiles
     where id = $1 and level is not null and wanted_roles <> '{}'`,
    [userId],
  );
  return rows[0] ?? null;
}

// The confirmed profile with its roles' summaries and the hash of the profile whose embedding is saved.
type MatchingProfile = Pick<
  ConfirmedProfile,
  "level" | "years_experience" | "skills" | "education" | "experience" | "projects" | "wanted_roles"
> & {
  profile_hash: string | null;
  role_summaries: (string | null)[];
};

// Null as loadProfile.
export async function loadProfileForMatching(userId: string): Promise<MatchingProfile | null> {
  const { rows } = await databasePool().query<MatchingProfile>(
    `select level, years_experience, skills, education, experience, projects, profile_hash, wanted_roles, role_summaries
     from profiles
     where id = $1 and level is not null and wanted_roles <> '{}'`,
    [userId],
  );
  return rows[0] ?? null;
}

// Saves the profile's level, details and roles, each role without a summary until the prepare-matches job embeds it. The
// summaries, the profile's embedding and its hash are saved together by server/matching/ai/embedding/profiles/embedConfirmedProfile.ts.
export async function saveProfile(userId: string, profile: ConfirmedProfile): Promise<void> {
  const { wanted_roles, level, years_experience, skills, education, experience, projects, contact, achievements, certifications } = profile;
  const role_summaries = wanted_roles.map(() => null);
  const { error } = await supabase.from("profiles").upsert(
    {
      id: userId,
      wanted_roles,
      role_summaries,
      level,
      years_experience,
      skills,
      education,
      experience,
      projects,
      contact,
      achievements,
      certifications,
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(`Could not save profile: ${error.message}`);
}

export async function saveProfileEmbedding(userId: string, embedding: string): Promise<void> {
  await databasePool().query("update profiles set profile_embedding = $2 where id = $1", [userId, embedding]);
}

// Saves the profile's role summaries and the hash that marks it embedded.
export async function saveRoleSummariesAndHash(userId: string, summaries: string[], hash: string): Promise<void> {
  await databasePool().query("update profiles set role_summaries = $2::text[], profile_hash = $3 where id = $1", [userId, summaries, hash]);
}

// Each of these summaries role_summaries doesn't have yet, once.
export async function loadUnembeddedRoleSummaries(summaries: string[]): Promise<{ summary: string }[]> {
  const { rows } = await databasePool().query<{ summary: string }>(
    `select distinct summary
     from unnest($1::text[]) summary
     where not exists (select 1 from role_summaries r where r.summary = summary.summary)`,
    [summaries],
  );
  return rows;
}

// Saves these summaries' embeddings in role_summaries.
export async function saveRoleSummaryEmbeddings(rows: { summary: string; embedding: string }[]): Promise<void> {
  await databasePool().query(
    `insert into role_summaries (summary, embedding)
     select * from unnest($1::text[], $2::halfvec[])
     on conflict do nothing`,
    [rows.map((row) => row.summary), rows.map((row) => row.embedding)],
  );
}

// Each of these role titles title_embeddings doesn't have yet, once.
export async function loadUnembeddedRoleTitles(titles: string[]): Promise<{ title: string }[]> {
  const { rows } = await databasePool().query<{ title: string }>(
    `select distinct title
     from unnest($1::text[]) title
     where not exists (select 1 from title_embeddings t where t.title = title.title)`,
    [titles],
  );
  return rows;
}

// Saves these role titles' embeddings in title_embeddings, which jobs with that clean title read too.
export async function saveRoleTitleEmbeddings(rows: { title: string; embedding: string }[]): Promise<void> {
  await databasePool().query(
    `insert into title_embeddings (title, embedding)
     select * from unnest($1::text[], $2::halfvec[])
     on conflict do nothing`,
    [rows.map((row) => row.title), rows.map((row) => row.embedding)],
  );
}
