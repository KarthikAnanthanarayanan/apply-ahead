import type { PgBoss } from "pg-boss";
import { scoreAndTell } from "../matching/scoring/scoringEvents.js";
import { parseResume } from "../matching/profile/parseResume.js";
import { readers } from "../matching/profile/extractText.js";
import type { ParseResumeData } from "../matching/profile/resumes.js";
import { NOTIFY_POLLING_SECONDS, PARSE_RESUME, SCORE_MATCHES, isLastAttempt, logFailure, queueForUser } from "./queues.js";
import { settings } from "../env/settings.js";

// The work the API queues for a user: scoring their matches and parsing their resume.
export async function startAdhocWork(boss: PgBoss): Promise<void> {
  // At most four users scored at once, sharing DATABASE_CONNECTIONS.
  const scoreOptions = { includeMetadata: true, localConcurrency: 4 } as const;
  await boss.work<{ userId: string; incremental?: boolean }, void, { includeMetadata: true }>(SCORE_MATCHES, scoreOptions, ([job]) => {
    const { userId, incremental } = job!.data;
    return logFailure(job!.name, () => scoreAndTell({ userId, incremental, runId: job!.id, lastAttempt: isLastAttempt(job!) }));
  });

  readers.warm();
  const parseOptions = {
    includeMetadata: true,
    localConcurrency: settings.resumeParseConcurrency,
    notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS,
  } as const;
  await boss.work<ParseResumeData, void, { includeMetadata: true }>(PARSE_RESUME, parseOptions, ([job]) =>
    logFailure(job!.name, () => parseResume((data) => queueForUser(boss, PARSE_RESUME, data), job!.data, isLastAttempt(job!))),
  );
}
