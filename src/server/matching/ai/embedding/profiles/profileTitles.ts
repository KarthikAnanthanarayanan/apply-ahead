import { loadUnembeddedRoleTitles, saveRoleTitleEmbeddings } from "../../../../../database/queries/matching/profile/profiles.js";
import { normaliseTitle } from "../../../../../database/queries/matching/ai/embedding/shared/titles.js";
import { baseTitle } from "../../../../jobBoards/ingest/parse/levelAndPay.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedContent } from "../shared/embedWithGemini.js";
import { similarityText } from "../shared/summaryText.js";

// Embeds the wanted roles' titles ("Software Engineer Intern" -> "software engineer") title_embeddings doesn't have yet.
export async function embedRoleTitles(profile: ConfirmedProfile): Promise<void> {
  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role))); // cached so just like before, we check before embedding
  const rows = await loadUnembeddedRoleTitles(titles);

  if (rows.length === 0) return;
  const vectors = await embedContent(rows.map((row) => similarityText(row.title)));

  await saveRoleTitleEmbeddings(rows.map((row, i) => ({ title: row.title, embedding: JSON.stringify(vectors[i]!.slice(0, 128)) }))); // halfvec(128): the first dimensions rank as the whole does
}
