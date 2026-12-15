import { databasePool } from "../../../../../../database/client.js";
import { embedIfNew } from "../shared/embedIfNew.js";

// Embeds every job title titleMatch compares that title_embeddings doesn't have yet.
export async function embedJobTitles(batchSize: number): Promise<number> {
  const { rows } = await databasePool().query<{ title: string }>(
    `select distinct j.clean_title as title from jobs j
     where j.clean_title is not null and not exists (select 1 from title_embeddings t where t.title = j.clean_title)`,
    [],
  );
  return embedIfNew(
    rows.map((row) => row.title),
    "title_embeddings",
    "title",
    "titles",
    batchSize,
  );
}
