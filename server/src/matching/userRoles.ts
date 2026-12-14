import { loadProfileForScoring } from "../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../database/queries/titles.js";
import { embedNew, embedTitles, queryText, toVector } from "../ai/embeddings.js";
import { embedContent } from "../ai/embed.js";
import { loadLatestResumeProfile } from "../resumes/resumes.js";
import { query } from "../shared/database.js";
import { errorMessage } from "../shared/utils.js";
import { personGrade } from "./factChecks.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema, type ScoringProfile } from "./profileText.js";
import { GRADE_WORDS, summaryText } from "./signals.js";
import { baseTitle } from "../jobBoards/ingest/parse/titleWithoutLevel.js";

// What a scoring run compares, embedded when the user confirms their profile so the run itself calls no AI: each role's
// summary (role_summaries) and title (title_embeddings), once for every user with it, and the profile's text.

// What role_summaries or title_embeddings has after embedding: none of them on a failure.
const storedAfter = (errors: string[], what: string, embedding: Promise<{ errors: string[]; stored: Set<string> }>) =>
  embedding.then(
    (result) => {
      errors.push(...result.errors.map((error) => `embedding their ${what} failed: ${error}`));
      return result.stored;
    },
    (err) => {
      errors.push(`embedding their ${what} failed: ${errorMessage(err)}`);
      return new Set<string>();
    },
  );

// Embeds only what's new for the confirmed profile. A role whose summary or title couldn't be embedded is saved without
// a summary, and the next confirm tries again. changed: a role's summary or the profile's embedding is new.
// saved: what the profile held before. onDemand: the user is waiting on it.
export async function prepareScoring(
  userId: string,
  profile: Pick<ScoringProfile, "wanted_roles" | "level"> & Partial<Pick<ScoringProfile, "education" | "experience" | "projects">>,
  saved: { wanted_roles?: string[] | null; role_summaries?: (string | null)[] | null; profile_hash?: string | null } | null,
  onDemand: boolean,
): Promise<{ changed: boolean; errors: string[] }> {
  const errors: string[] = [];
  const parsed = await loadLatestResumeProfile(userId).catch((err) => {
    errors.push(`loading their resume failed: ${errorMessage(err)}`);
    return null;
  });
  const details = profileDetails(profile, parsed);
  // Each role's summary, in the user's order, at their grade: a role written two ways that normalise alike has one.
  const normalised = [...new Set(profile.wanted_roles.map(normaliseTitle).filter(Boolean))];
  const grade = personGrade({ level: details.level, yearsExperience: details.years_experience }, normalised);
  const summaryOf = new Map(normalised.map((title) => [title, summaryText(title, GRADE_WORDS[grade])]));
  const summaries = profile.wanted_roles.map((role) => summaryOf.get(normaliseTitle(role))!);
  const text = profileText(details);
  const hash = profileHash(text);

  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role)));
  const [stored, storedTitles, embeddedProfile] = await Promise.all([
    storedAfter(errors, "role summaries", embedNew(summaries, "role_summaries", "summary", "role summaries", null, onDemand)),
    storedAfter(errors, "role titles", embedTitles(titles, null, onDemand)),
    hash === saved?.profile_hash
      ? false
      : embedContent([queryText(text)], onDemand)
          .then(([vector]) =>
            query("update profiles set profile_embedding = $2, profile_hash = $3 where id = $1", [userId, toVector(vector!), hash]),
          )
          .then(
            () => true,
            (err) => {
              errors.push(`embedding their profile failed: ${errorMessage(err)}`);
              return false;
            },
          ),
  ]);

  const roles = profile.wanted_roles.map((title, i) => ({
    title,
    summary: stored.has(summaries[i]!) && storedTitles.has(titles[i]!) ? summaries[i]! : null,
  }));
  await query("update profiles set wanted_roles = $2::text[], role_summaries = $3::text[] where id = $1", [
    userId,
    roles.map((role) => role.title),
    roles.map((role) => role.summary),
  ]);
  const before = new Map((saved?.wanted_roles ?? []).map((title, i) => [title, saved?.role_summaries?.[i] ?? null]));
  const summaryChanged = roles.some((role) => before.get(role.title) !== role.summary);
  return { changed: embeddedProfile || summaryChanged, errors };
}

// Embeds the missing role summaries at the worker's start: those whose embedding failed at confirm, or a migration cleared.
export async function fillMissingSummaries(): Promise<{ users: number; errors: string[] }> {
  const { rows } = await query<{ id: string }>("select id from profiles where array_position(role_summaries, null) is not null", []);
  const users = rows.map((row) => row.id);
  const errors: string[] = [];
  for (const userId of users) {
    const profile = ScoringProfileSchema.safeParse(await loadProfileForScoring(userId));
    if (!profile.success) continue;
    const prepared = await prepareScoring(userId, profile.data, profile.data, false);
    errors.push(...prepared.errors.map((error) => `user ${userId}: ${error}`));
  }
  return { users: users.length, errors };
}
