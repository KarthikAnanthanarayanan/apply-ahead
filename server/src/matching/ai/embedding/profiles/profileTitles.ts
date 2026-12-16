import { databasePool } from "../../../../../../database/client.js";
import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { baseTitle } from "../../../../jobBoards/ingest/parse/levelAndPay.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedContent } from "../shared/embedWithGemini.js";
import { similarityText } from "../shared/summaryText.js";

// Embeds the wanted roles' titles ("Software Engineer Intern" -> "software engineer") title_embeddings doesn't have yet.
export async function embedRoleTitles(profile: ConfirmedProfile): Promise<void> {
  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role))); // cached so just like before, we check before embedding

  const { rows } = await databasePool().query<{ title: string }>(
    "select distinct title from unnest($1::text[]) title where not exists (select 1 from title_embeddings t where t.title = title.title)",
    [titles],
  );

  if (rows.length === 0) return;
  const missing = rows.map((row) => row.title);
  const vectors = await embedContent(missing.map(similarityText));

  await databasePool().query(
    "insert into title_embeddings (title, embedding) select * from unnest($1::text[], $2::halfvec[]) on conflict do nothing",
    [missing, vectors.map((vector) => JSON.stringify(vector.slice(0, 128)))], // halfvec(128): the first dimensions rank as the whole does
  );
}
