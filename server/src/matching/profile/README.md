# profile

In: a resume file the user uploads, then the roles, level and details they confirm.
Out: the parsed resume (`resumes`) and the confirmed profile (`profiles`), with a scoring run queued.

1. `uploadResume.ts` — checks the file, stores it under the name it was uploaded under, and queues its parse
2. `parseResume.ts` — the queued parse: fetches the file, checks it reads as a resume, saves Gemini's reading, deletes the file
3. `readResumeText.ts` — a PDF's or .docx's text, read in worker threads with capped memory and time
4. `askGeminiForProfile.ts` — the parsing instruction, and Gemini's reading of the text with the candidate's name kept out
5. `loadParsedResume.ts` — the newest upload's status for the page, and the newest parsed resume for the later steps
6. `confirmProfile.ts` — saves what the user confirmed, embeds it (`embedding/embedConfirmedProfile.ts`) and queues scoring when it changed

Used by every step:

- `profileSchemas.ts` — every shape a profile takes: Gemini's parse, a stored parse, what the user confirms, what scoring reads
- `personStageAndGrade.ts` — a person's study stage and seniority grade, from their education, level and years
