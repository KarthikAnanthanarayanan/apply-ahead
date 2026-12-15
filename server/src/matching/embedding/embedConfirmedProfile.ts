import { normaliseTitle } from "../../../../database/queries/titles.js";
import { embedNew, embedTitles, queryText, toVector } from "./embedAndSave.js";
import { embedContent } from "./embedWithGemini.js";
import { loadLatestResumeProfile } from "../profile/loadParsedResume.js";
import { databasePool } from "../../../../database/client.js";
import { errorMessage } from "../../errorMessage.js";
import { personGrade } from "../profile/personStageAndGrade.js";
import type { ScoringProfile } from "../profile/profileSchemas.js";
import { profileDetails, profileHash, profileText } from "./profileText.js";
import { GRADE_WORDS, summaryText } from "./summaryText.js";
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

// Embeds only what's new for the confirmed profile. A role whose summary or title couldn't be embedded is saved without
// a summary, and the next confirm tries again. changed: a role's summary or the profile's embedding is new.
// saved: what the profile held before. onDemand: the user is waiting on it.
export async function embedConfirmedProfile(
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
            databasePool().query("update profiles set profile_embedding = $2, profile_hash = $3 where id = $1", [
              userId,
              toVector(vector!),
              hash,
            ]),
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
  await databasePool().query("update profiles set wanted_roles = $2::text[], role_summaries = $3::text[] where id = $1", [
    userId,
    roles.map((role) => role.title),
    roles.map((role) => role.summary),
  ]);
  const before = new Map((previousProfile?.wanted_roles ?? []).map((title, i) => [title, previousProfile?.role_summaries?.[i] ?? null]));
  const summaryChanged = roles.some((role) => before.get(role.title) !== role.summary);
  return { changed: embeddedProfile || summaryChanged, errors };
}
