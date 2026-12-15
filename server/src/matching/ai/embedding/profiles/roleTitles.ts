import { normaliseTitle } from "../../../../../../database/queries/titles.js";
import { baseTitle } from "../../../../jobBoards/ingest/parse/levelAndPay.js";
import type { ConfirmedProfile } from "../../../profile/helpers/profileSchemas.js";
import { embedIfNew } from "../shared/embedIfNew.js";

// ("software engineer") -> [0.0871, 0.0034, -0.0629, ...], for each wanted role's title title_embeddings doesn't have yet.
export async function embedTitlesIfNew(profile: ConfirmedProfile): Promise<number> {
  const titles = profile.wanted_roles.map((role) => baseTitle(normaliseTitle(role))); // ["Software Engineer Intern", "Data Analyst Intern"] -> ["software engineer", "data analyst"]
  return embedIfNew(titles, "title_embeddings", "title", "titles", null);
}
