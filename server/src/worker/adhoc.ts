import type { Job, JobWithMetadata, PgBoss } from "pg-boss";
import { parseResume, type ParseResumeData } from "../matching/profile/parsing/parseResume.js";
import { prepareMatches, type PrepareMatchesData } from "../matching/profile/confirming/confirmProfile.js";
import { NOTIFY_POLLING_SECONDS, PARSE_RESUME, PREPARE_MATCHES } from "./queues.js";
import { isLastAttempt, logFailure } from "./boss.js";
import { settings } from "../../../database/env.js";

// The work the API queues for a user: parsing their resume and preparing their matches.
export async function startAdhocWork(boss: PgBoss): Promise<void> {
  await boss.work(
    PARSE_RESUME,
    { includeMetadata: true, localConcurrency: settings.resumeParseConcurrency, notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS },
    ([job]: JobWithMetadata<ParseResumeData>[]) => logFailure(job!.name, () => parseResume(job!.data, isLastAttempt(job!))),
  );
  await boss.work(PREPARE_MATCHES, { notifyPollingIntervalSeconds: NOTIFY_POLLING_SECONDS }, ([job]: Job<PrepareMatchesData>[]) =>
    logFailure(job!.name, () => prepareMatches(job!.data)),
  );
}
