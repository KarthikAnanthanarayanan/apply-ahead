# embedding

In: jobs' ads, titles and levels (nightly), and a user's confirmed profile (on confirm).
Out: vectors in `jobs.content_embedding`, `jobs.summary_embedding`, `title_embeddings`, `role_summaries` and `profiles.profile_embedding`.

1. `summaryText.ts` — the one-line "Role: … Level: …" summary of a job or of a user's role
2. `profileText.ts` — the text of a profile that is embedded, and its hash
3. `embedWithGemini.ts` — Gemini's embedding requests: paced and slot-limited, or through the nightly Batch API
4. `embedAndSave.ts` — embeds the job contents, job summaries, titles and role summaries not embedded yet, and saves them
5. `embedConfirmedProfile.ts` — on confirm: embeds the user's new role summaries, titles and profile, and saves their roles
