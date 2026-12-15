# matching

How a resume becomes a user's ranked jobs. The folders in pipeline order:

1. `profile/` — resume upload → parsed resume → confirmed profile
2. `embedding/` — jobs and confirmed profiles → embeddings
3. `scoring/` — embeddings → each user's scored matches (SQL only, no Gemini)
4. `training/` — users' applies → new match model weights

`gemini/` is the Gemini client that `profile/` and `embedding/` use.

Each folder's `tests/` holds a test named for each file, plus tests of the database queries the folder relies on.
