import { setTimeout as sleep } from "node:timers/promises";
import { JobState } from "@google/genai";
import { gemini, withRetries } from "../../setup/geminiClient.js";
import { withBatchEmbedLimit } from "../jobs/batchEmbedLimiter.js";
import { withEmbedContentLimit } from "../profiles/embedContentLimiter.js";
import { settings } from "../../../../../env/server.js";

const EMBEDDING_DIMENSIONS = 768; // the vector(768) columns; gemini-embedding-2 returns these unit length

const BATCH_POLL_MS = 30_000;
const BATCH_DONE = new Set<string>([
  JobState.JOB_STATE_SUCCEEDED,
  JobState.JOB_STATE_FAILED,
  JobState.JOB_STATE_CANCELLED,
  JobState.JOB_STATE_EXPIRED,
]);

// Embed using Gemini's Batch API
// texts sent:   ["title: Graduate Nurse | text: ...", "title: Data Analyst | text: ...", ...]   (300)
// returns:      [[0.0213, -0.1187, ...], [0.0871, 0.0034, ...], ...]                           (300 vectors)
export async function embedByBatch(texts: string[]): Promise<(number[] | undefined)[]> {
  // already batched before it gets here
  const batchJob = await withRetries(settings.geminiEmbeddingModel, () =>
    // wrapper for 3 expo retries passing in the model to store when a certain model blocked you out
    withBatchEmbedLimit(texts.length, async () => {
      // THROWS THE ERROR TO WITHRETRIES so we handle stuff there for pg boss to throw (remember, throw goes to the nearest top level catch)
      let batchJob = await gemini.batches.createEmbeddings({
        model: settings.geminiEmbeddingModel,
        src: {
          inlinedRequests: {
            contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
            config: { outputDimensionality: EMBEDDING_DIMENSIONS },
          },
        },
      });

      // continously loop over to check for batch jobs
      while (!BATCH_DONE.has(batchJob.state ?? "")) {
        await sleep(BATCH_POLL_MS);
        batchJob = await gemini.batches.get({ name: batchJob.name! });
      }

      return batchJob; // batchJob = batchJob (inner is assigned to outer, fucking idiotic)
    }),
  );

  if (batchJob.state !== JobState.JOB_STATE_SUCCEEDED)
    throw new Error(`Gemini batch ${batchJob.name} ended ${batchJob.state}: ${batchJob.error?.message ?? "no reason given"}`); // throw error to be caught in withRetries

  return batchJob.dest!.inlinedEmbedContentResponses!.map((inlinedResponse) => inlinedResponse.response?.embedding?.values);
}

// One embedding per profile component
// texts sent:   ["task: sentence similarity | query: Role: data analyst. Level: entry.", "task: search result | query: Level: entry\nEducation: ..."]
// returns:      [[0.0213, -0.1187, ...], [-0.0145, 0.0732, ...]]   (one 768-number vector per text, in the same order)
export async function embedContent(texts: string[]): Promise<number[][]> {
  const response = await withRetries(settings.geminiEmbeddingModel, () =>
    withEmbedContentLimit(texts.length, () =>
      gemini.models.embedContent({
        // different API connection to above
        model: settings.geminiEmbeddingModel,
        contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS },
      }),
    ),
  );
  return response.embeddings!.map((embedding) => embedding.values!);
}
