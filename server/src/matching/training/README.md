# training

In: `job_matches`' feedback (jobs applied to, and jobs seen near the top without applying).
Out: a new `match_models` version, when its weights make no more mistakes than the ones in use.

1. `lessonsFromFeedback.ts` — each user's feedback as weighted GOOD/BAD lessons, after the safety guards
2. `learnWeights.ts` — learns weights from the lessons, and judges a set of weights by its mistake score
3. `retrainFromUsers.ts` — the nightly retrain: learns, checks the result on the newest feedback, saves it
