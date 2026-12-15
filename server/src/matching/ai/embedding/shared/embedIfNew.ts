import { supabase } from "../../../../../../database/client.js";
import { quotedList, requestSizedBatches } from "../../../../../../database/queries/quotedList.js";
import { dailyQuotaUsedUp } from "../../setup/geminiClient.js";
import { embedInBatches, summaryVector } from "./embedInBatches.js";
import { similarityText } from "./summaryText.js";

// Embeds the texts a table keyed by text (role_summaries, title_embeddings) doesn't have yet, saving each batch as it's
// embedded, and says how many it embedded. Throws once every batch was tried when one failed or Gemini's daily quota ran
// out: the batches saved stay. A text another save added first keeps its own embedding.
export async function embedIfNew(texts: string[], table: string, key: string, label: string, batchSize: number | null): Promise<number> {
  const distinct = [...new Set(texts)];
  const stored = new Set<string>();
  for (const batch of requestSizedBatches(distinct)) {
    const { data, error } = await supabase.from(table).select(key).filter(key, "in", quotedList(batch));
    if (error) throw new Error(`Could not load ${table}: ${error.message}`);
    for (const row of data as unknown as Record<string, string>[]) stored.add(row[key]!);
  }
  const result = await embedInBatches(
    distinct.filter((text) => !stored.has(text)),
    similarityText,
    async (batch, vectors) => {
      const rows = batch.map((text, i) => ({ [key]: text, embedding: summaryVector(vectors[i]!) }));
      const { error } = await supabase.from(table).upsert(rows, { onConflict: key, ignoreDuplicates: true });
      if (error) throw new Error(`Could not save ${table}: ${error.message}`);
    },
    label,
    batchSize,
  );
  if (result.errors.length > 0) throw new Error(result.errors.join("; "));
  if (result.quotaReached) throw dailyQuotaUsedUp;
  return result.embedded;
}
