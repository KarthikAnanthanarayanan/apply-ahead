import { loadProfile } from "../../../database/queries/profiles.js";
import { loadTailorJob } from "../../../database/queries/tailor.js";
import { jobLocation } from "../jobBoards/ingest/parse/australianLocation.js";
import { buildTailorPrompt, tailoredScore, tailorLinks } from "./tailorPrompt.js";

export type Tailored =
  | {
      ok: true;
      prompt: string;
      links: ReturnType<typeof tailorLinks>;
      score: number | null; // the user's saved match score for the job
      tailoredScore: number | null; // an estimate: see tailoredScore
    }
  | { ok: false; missing: "job" | "profile" };

// The Tailor resume dialog's prompt, links and scores for the user and job. The name and email come from the claims of
// the user's verified access token (their session), so they're never stored: the email, and the name Google or
// Microsoft gave in user_metadata.
export async function tailorResume(userId: string, jobId: string, claims: Record<string, unknown>): Promise<Tailored> {
  const [job, profile] = await Promise.all([loadTailorJob(userId, jobId), loadProfile(userId)]);
  if (!job) return { ok: false, missing: "job" };
  // A profile is confirmed once it has a level and roles: uploading a resume first makes it without them.
  if (!profile?.level || profile.wanted_roles.length === 0) return { ok: false, missing: "profile" };
  const metadata = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const name = [metadata.full_name, metadata.name].find((value): value is string => typeof value === "string") ?? "";
  const user = { name, email: typeof claims.email === "string" ? claims.email : "" };
  const location = jobLocation(job.city, job.state, job.work_mode === "remote");
  const prompt = buildTailorPrompt({ job: { title: job.title, company: job.company_name, location, ad: job.ad }, user, profile });
  return {
    ok: true,
    prompt,
    links: tailorLinks(prompt),
    score: job.match_score,
    tailoredScore: tailoredScore(job.match_score, job.ad, profile),
  };
}
