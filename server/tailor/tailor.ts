import { loadProfile } from "../../database/queries/profiles.js";
import { loadTailorJob, markTailored } from "../../database/queries/tailor.js";
import { buildTailorPrompt, tailorLinks } from "./tailorPrompt.js";

// returns prompt to put into the gpt and cluade buttons
export async function tailorResume(userId: string, jobId: string, claims: Record<string, unknown>) {
  // [
  //   { title: "Winter Software Engineering Intern 2027", company_name: "Harbourline Payments", ad: "Join our payments..." },  → job
  //   { level: "entry", skills: ["Java", "PostgreSQL", ...], experience: [...], projects: [...] },                                       → profile
  // ]
  const [job, profile] = await Promise.all([loadTailorJob(jobId), loadProfile(userId)]);
  if (!job) return { ok: false, missing: "job" } as const;

  // A profile is confirmed once it has a level and roles FOR THE OTHERS JOB FEED
  if (!profile?.level || profile.wanted_roles.length === 0) return { ok: false, missing: "profile" } as const;
  // validate user
  const metadata = (claims.user_metadata ?? {}) as Record<string, unknown>;
  const name = [metadata.full_name, metadata.name].find((value): value is string => typeof value === "string") ?? "";
  const user = { name, email: typeof claims.email === "string" ? claims.email : "" };
  const prompt = buildTailorPrompt({ job: { title: job.title, company: job.company_name, ad: job.ad }, user, profile });

  await markTailored(userId, jobId);
  return { ok: true as const, prompt, links: tailorLinks(prompt) };
}
