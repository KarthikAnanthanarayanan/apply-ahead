import { loadProfileForScoring } from "../../../../database/queries/profiles.js";
import { normaliseTitle } from "../../../../database/queries/titles.js";
import { embedNew, embedTitles, queryText, toVector } from "../embedding/embedAndSave.js";
import { embedContent } from "../embedding/geminiEmbed.js";
import { loadLatestResumeProfile } from "../profile/resumes.js";
import { runQuery } from "../../env/database.js";
import { errorMessage } from "../../env/errorMessage.js";
import { personGrade } from "../profile/personStageAndGrade.js";
import { profileDetails, profileHash, profileText, ScoringProfileSchema, type ScoringProfile } from "../embedding/profileText.js";
import { GRADE_WORDS, summaryText } from "../embedding/summaryText.js";
import { baseTitle } from "../../jobBoards/ingest/parse/levelAndPay.js";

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

// Embeds the missing role summaries at the worker's start: those whose embedding failed at confirm, or a migration cleared.
export async function fillMissingSummaries(): Promise<{ users: number; errors: string[] }> {
  const { rows } = await runQuery<{ id: string }>("select id from profiles where array_position(role_summaries, null) is not null", []);
  const userIds = rows.map((row) => row.id);
  const errors: string[] = [];
  for (const userId of userIds) {
    const profile = ScoringProfileSchema.safeParse(await loadProfileForScoring(userId));
    if (!profile.success) continue;
    const prepared = await prepareScoring(userId, profile.data, profile.data, false);
    errors.push(...prepared.errors.map((error) => `user ${userId}: ${error}`));
  }
  return { users: userIds.length, errors };
}

// Embeds only what's new for the confirmed profile. A role whose summary or title couldn't be embedded is saved without
// a summary, and the next confirm tries again. changed: a role's summary or the profile's embedding is new.
// saved: what the profile held before. onDemand: the user is waiting on it.
export async function prepareScoring(
  userId: string,
  profile: Pick<ScoringProfile, "wanted_roles" | "level"> & Partial<Pick<ScoringProfile, "education" | "experience" | "projects">>,
  previousProfile: { wanted_roles?: string[] | null; role_summaries?: (string | null)[] | null; profile_hash?: string | null } | null,
  onDemand: boolean,
): Promise<{ changed: boolean; errors: string[] }> {
  const errors: string[] = [];
  const parsedResume = await loadLatestResumeProfile(userId).catch((err) => {
    errors.push(`loading their resume failed: ${errorMessage(err)}`);
    return null;
  });
  const details = profileDetails(profile, parsedResume);
  // Each role's summary, in the user's order, at their grade: a role written two ways that normalise alike has one.
  const normalised = [...new Set(profile.wanted_roles.map(normaliseTitle).filter(Boolean))];
  const grade = personGrade(details.level, details.years_experience);
  const summaryOf = new Map(normalised.map((title) => [title, summaryText(title, GRADE_WORDS[grade])]));
  const summaries = profile.wanted_roles.map((role) => summaryOf.get(normaliseTitle(role))!);
  const text = profileText(details);
  const hash = profileHash(text);

  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role)));
  const [storedSummaries, storedTitles, embeddedProfile] = await Promise.all([
    storedAfter(errors, "role summaries", embedNew(summaries, "role_summaries", "summary", "role summaries", null, onDemand)),
    storedAfter(errors, "role titles", embedTitles(titles, null, onDemand)),
    hash === previousProfile?.profile_hash
      ? false
      : embedContent([queryText(text)], onDemand)
          .then(([vector]) =>
            runQuery("update profiles set profile_embedding = $2, profile_hash = $3 where id = $1", [userId, toVector(vector!), hash]),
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
    summary: storedSummaries.has(summaries[i]!) && storedTitles.has(titles[i]!) ? summaries[i]! : null,
  }));
  await runQuery("update profiles set wanted_roles = $2::text[], role_summaries = $3::text[] where id = $1", [
    userId,
    roles.map((role) => role.title),
    roles.map((role) => role.summary),
  ]);
  const before = new Map((previousProfile?.wanted_roles ?? []).map((title, i) => [title, previousProfile?.role_summaries?.[i] ?? null]));
  const summaryChanged = roles.some((role) => before.get(role.title) !== role.summary);
  return { changed: embeddedProfile || summaryChanged, errors };
}
