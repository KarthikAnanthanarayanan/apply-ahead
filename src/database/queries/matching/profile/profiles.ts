import { databasePool, supabase } from "../../../client.js";
import { MIN_YOURS } from "../../../../server/matching/matching/matchingSql.js";
import type { ConfirmedProfile } from "../../../../server/matching/profile/helpers/profileSchemas.js";

// resumes.user_id references profiles, so create profile first.
export async function createProfileIfMissing(userId: string): Promise<void> {
  // userId is created by supabaseAuth when user first signs in
  const { error } = await supabase.from("profiles").upsert({ id: userId }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not create profile: ${error.message}`);
}

// decides if studnet's matches need rescoring when they open the app
// 1. jobs have changed after profile being scored
// 2. models have changed since profile been scored
// 3. less than 250 matches
export async function areMatchesStale(userId: string): Promise<boolean> {
  const { rows } = await databasePool().query<{ stale: boolean | null }>(
    `select p.scored_at is null
              or exists (select 1 from jobs where changed_at > p.scored_at)
              or exists (select 1 from match_models where trained_at > p.scored_at)
              or (select count(*) from job_matches
                  where user_id = p.id and match_score is not null and applied_at is null) < $2 as stale
     from profiles p
     where p.id = $1 and p.level is not null and p.wanted_roles <> '{}'`,
    [userId, MIN_YOURS],
  );
  return rows[0]?.stale === true;
}

// When the user's last matching run scores the jobs, or null while one is under way or after one failed.
export async function saveScoredAt(userId: string, at: string | null): Promise<void> {
  await databasePool().query("update profiles set scored_at = $2 where id = $1", [userId, at]);
}

export type DigestUser = { id: string; email: string; name: string | null; email_at: Date };

// for emails
export async function loadDigestUsers(): Promise<DigestUser[]> {
  const { rows } = await databasePool().query<DigestUser>(
    `select p.id, u.email, coalesce(nullif(p.contact ->> 'name', ''), u.raw_user_meta_data ->> 'full_name') as name, p.email_at
     from profiles p
     join auth.users u on u.id = p.id
     where p.email_at < now() - interval '4 days'
     order by p.email_at
     limit 45`,
  );
  return rows;
}

// load profile for displaying in ui after user confirmed
export async function loadProfile(userId: string): Promise<ConfirmedProfile | null> {
  const { rows } = await databasePool().query<ConfirmedProfile>(
    `select level, years_experience, skills, education, experience, projects, contact, achievements, certifications, wanted_roles
     from profiles
     where id = $1 and level is not null and wanted_roles <> '{}'`, // means it hasn't been confirmed yet and maybe even being parsed atm
    [userId],
  );
  return rows[0] ?? null;
}

// Only select cols matching need of each query, that's why the pick is there
type MatchingProfile = Pick<
  ConfirmedProfile,
  "level" | "years_experience" | "skills" | "education" | "experience" | "projects" | "wanted_roles"
> & {
  profile_hash: string | null;
  role_summaries: (string | null)[];
};

// returns null exactly in the same cases as loadPropfile, just some cols stripped away
export async function loadProfileForMatching(userId: string): Promise<MatchingProfile | null> {
  const { rows } = await databasePool().query<MatchingProfile>(
    `select level, years_experience, skills, education, experience, projects, profile_hash, wanted_roles, role_summaries
     from profiles
     where id = $1 and level is not null and wanted_roles <> '{}'`,
    [userId],
  );
  return rows[0] ?? null;
}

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

// only save after title, role, summaires are embedded
export async function saveRoleSummariesAndHash(userId: string, summaries: string[], hash: string): Promise<void> {
  await databasePool().query("update profiles set role_summaries = $2::text[], profile_hash = $3 where id = $1", [userId, summaries, hash]);
}

type RoleSummaryRow = { summary: string };
type RoleTitleRow = { title: string };

// do we need to embed these check
export async function loadUnembeddedRoleSummaries(summaries: string[]): Promise<RoleSummaryRow[]> {
  const { rows } = await databasePool().query<RoleSummaryRow>(
    `select distinct summary
     from unnest($1::text[]) summary
     where not exists (select 1 from role_summaries r where r.summary = summary.summary)`,
    [summaries],
  );
  return rows;
}

export async function saveRoleSummaryEmbeddings(rows: (RoleSummaryRow & { embedding: string })[]): Promise<void> {
  await databasePool().query(
    `insert into role_summaries (summary, embedding)
     select * from unnest($1::text[], $2::halfvec[])
     on conflict do nothing`,
    [rows.map((row) => row.summary), rows.map((row) => row.embedding)],
  );
}

// do we need to embed this title check
export async function loadUnembeddedRoleTitles(titles: string[]): Promise<RoleTitleRow[]> {
  const { rows } = await databasePool().query<RoleTitleRow>(
    `select distinct title
     from unnest($1::text[]) title
     where not exists (select 1 from title_embeddings t where t.title = title.title)`,
    [titles],
  );
  return rows;
}

export async function saveRoleTitleEmbeddings(rows: (RoleTitleRow & { embedding: string })[]): Promise<void> {
  await databasePool().query(
    `insert into title_embeddings (title, embedding)
     select * from unnest($1::text[], $2::halfvec[])
     on conflict do nothing`,
    [rows.map((row) => row.title), rows.map((row) => row.embedding)],
  );
}
