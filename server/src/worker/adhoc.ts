import type { JobWithMetadata, PgBoss } from "pg-boss";
import { scoreAndTell } from "../matching/scoring/scoringEvents.js";
import { parseResume } from "../matching/profile/parseResume.js";
import { readers } from "../matching/profile/extractText.js";
import type { ParseResumeData } from "../matching/profile/resumes.js";
import { NOTIFY_POLLING_SECONDS, PARSE_RESUME, SCORE_MATCHES } from "./queues.js";
import { isLastAttempt, logFailure } from "./boss.js";
import { queueForUser } from "./userJobs.js";
import { settings } from "../env/settings.js";

// The work the API queues for a user for scoring their matches and parsing their resume.
export async function startAdhocWork(boss: PgBoss): Promise<void> {
  readers.warm();
  await boss.work(
    PARSE_RESUME,
    { includeMetadata: true, localConcurrency: settings.resumeParseConcurrency, notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS },
    ([job]: JobWithMetadata<ParseResumeData>[]) =>
      logFailure(job!.name, () => parseResume((data) => queueForUser(boss, PARSE_RESUME, data), job!.data, isLastAttempt(job!))),
  );

  await boss.work(
    SCORE_MATCHES,
    { includeMetadata: true, localConcurrency: 4 },
    ([job]: JobWithMetadata<{ userId: string; incremental?: boolean }>[]) => {
      const { userId, incremental } = job!.data;
      return logFailure(job!.name, () => scoreAndTell({ userId, incremental, runId: job!.id, lastAttempt: isLastAttempt(job!) }));
    },
  );
}
