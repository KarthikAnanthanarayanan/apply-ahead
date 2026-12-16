import { databasePool } from "../../../../../../database/client.js";
import { embedByBatch } from "../shared/embedWithGemini.js";
import { MAX_TEXTS_IN_FLIGHT } from "./batchEmbedLimiter.js";

// Embeds the job titles titleMatch compares that title_embeddings doesn't have yet.
export async function embedJobTitles(): Promise<void> {
  while (true) {
    const { rows } = await databasePool().query<{ title: string }>(
      `select distinct j.clean_title as title from jobs j
       where j.clean_title is not null and not exists (select 1 from title_embeddings t where t.title = j.clean_title)
       limit $1`,
      [MAX_TEXTS_IN_FLIGHT], // one batch
    );

    if (rows.length === 0) return;
    const missing = rows.map((row) => row.title);
    const vectors = await embedByBatch(missing.map((title) => `task: sentence similarity | query: ${title}`));

    await databasePool().query(
      "insert into title_embeddings (title, embedding) select * from unnest($1::text[], $2::halfvec[]) on conflict do nothing",
      [missing, vectors.map((vector) => JSON.stringify(vector.slice(0, 128)))], // halfvec(128): the first dimensions rank as the whole does
    );
  }
}
