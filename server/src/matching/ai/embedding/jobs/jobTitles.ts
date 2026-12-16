import { databasePool } from "../../../../../../database/client.js";
import { dailyQuotaUsedUp } from "../../setup/geminiClient.js";
import { embedInBatches, summaryVector } from "../shared/embedInBatches.js";
import { similarityText } from "../shared/summaryText.js";

// Embeds every job title titleMatch compares that title_embeddings doesn't have yet.
export async function embedJobTitles(batchSize: number): Promise<number> {
  const { rows } = await databasePool().query<{ title: string }>(
    `select distinct j.clean_title as title from jobs j
     where j.clean_title is not null and not exists (select 1 from title_embeddings t where t.title = j.clean_title)`,
  );
  const result = await embedInBatches(
    rows.map((row) => row.title),
    similarityText,
    async (titles, vectors) => {
      await databasePool().query(
        "insert into title_embeddings (title, embedding) select * from unnest($1::text[], $2::halfvec[]) on conflict do nothing",
        [titles, vectors.map(summaryVector)],
      );
    },
    "titles",
    batchSize,
  );
  if (result.errors.length > 0) throw new Error(result.errors.join("; "));
  if (result.quotaReached) throw dailyQuotaUsedUp;
  return result.embedded;
}
