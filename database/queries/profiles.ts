import { type Database, databasePool, supabase } from "../client.js";

// resumes.user_id references profiles, so create profile first.
export async function createProfileIfMissing(userId: string): Promise<void> {
  const { error } = await supabase.from("profiles").upsert({ id: userId }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not create profile: ${error.message}`);
}

// Whether a confirmed user's matches are out of date: never scored in full, or a job changed or a model was saved since
// the last full run read them. False without a confirmed profile.
export async function areMatchesStale(userId: string, db: Database = databasePool()): Promise<boolean> {
  const { rows } = await db.query<{ stale: boolean | null }>(
    `select p.scored_at is null
              or exists (select 1 from jobs where changed_at > p.scored_at)
              or exists (select 1 from match_models where trained_at > p.scored_at) as stale
     from profiles p
     where p.id = $1 and p.level is not null and p.wanted_roles <> '{}'`,
    [userId],
  );
  return rows[0]?.stale === true;
}

// The profile the user confirmed, with wanted_roles in the order the user gave them.
export const loadProfile = (userId: string) =>
  selectProfile(userId, "level, years_experience, skills, education, experience, projects, wanted_roles");

// The profile with its roles' summaries and the hash of the profile whose embedding is saved.
export const loadProfileForMatching = (userId: string) =>
  selectProfile(userId, "level, years_experience, skills, education, experience, projects, profile_hash, wanted_roles, role_summaries");

async function selectProfile(userId: string, columns: string): Promise<unknown> {
  const { data, error } = await supabase.from("profiles").select(columns).eq("id", userId).maybeSingle();
  if (error) throw new Error(`Could not load profile: ${error.message}`);
  return data;
}

// Saves the profile's level, details and roles, each role without a summary until the prepare-matches job embeds it. The
// summaries, and the profile's hash with its embedding, are saved by server/src/matching/ai/embedding/embedConfirmedProfile.ts.
export async function saveProfile(
  userId: string,
  profile: {
    wanted_roles: string[];
    level: string;
    years_experience: number | null;
    skills: string[];
    education: unknown[];
    experience: unknown[];
    projects: unknown[];
  },
): Promise<void> {
  const { wanted_roles, level, years_experience, skills, education, experience, projects } = profile;
  const role_summaries = wanted_roles.map(() => null);
  const { error } = await supabase
    .from("profiles")
    .upsert(
      { id: userId, wanted_roles, role_summaries, level, years_experience, skills, education, experience, projects },
      { onConflict: "id" },
    );
  if (error) throw new Error(`Could not save profile: ${error.message}`);
}
