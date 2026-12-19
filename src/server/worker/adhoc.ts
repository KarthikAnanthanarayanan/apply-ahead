import type { PgBoss } from "pg-boss";
import { parseResume } from "../matching/profile/parsing/parseResume.js";
import { prepareMatches } from "../matching/profile/confirming/confirmProfile.js";
import { PARSE_RESUME, PREPARE_MATCHES } from "./queues.js";
import { isLastAttempt, workThrough } from "./boss.js";
import { settings } from "../../env/server.js";

// The work the API queues for a user: parsing their resume and preparing their matches.
export async function startAdhocWork(boss: PgBoss): Promise<void> {
  await workThrough<{ userId: string }>(boss, PARSE_RESUME, settings.resumeParseConcurrency, (job) =>
    parseResume(job.data.userId, isLastAttempt(job)),
  );
  await workThrough<{ userId: string }>(boss, PREPARE_MATCHES, settings.prepareMatchesConcurrency, (job) =>
    prepareMatches(job.data.userId),
  );
}
