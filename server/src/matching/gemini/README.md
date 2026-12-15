# gemini

In: a generation request (`profile/`) or an embedding request (`embedding/embedWithGemini.ts`).
Out: Gemini's answer, or an error saying Gemini is busy, refused, or out of its daily quota.

1. `geminiClient.ts` — the one client: request timeout, busy/refused/daily-quota errors, retry delays, daily quota tracking
2. `generate.ts` — generation: a fair line per user, retries and the fallback model, JSON checked against a schema
