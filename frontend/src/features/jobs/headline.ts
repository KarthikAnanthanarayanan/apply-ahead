import { countFormatter } from "../../lib/format";

// The lines the Jobs headline types in turn. It settles on the last line, except while matching, when it keeps going.
export function headlineLines({
  ready,
  matching,
  totalJobs,
}: {
  ready: boolean; // a confirmed profile
  matching: boolean; // a matching run is going
  totalJobs: number | null; // open jobs, from /stats
}): string[] {
  if (!ready)
    return ["Straight from Aus employers", "The best side of the job market", "Shortlisted for you", "Your next role starts here"];
  if (matching)
    return [
      totalJobs ? `Reading ${countFormatter(totalJobs)} jobs for you` : "Reading every open job for you",
      "Matching each one to your profile",
      "Putting your best fits first",
      "Finding your first matches",
    ];
  return [
    "Your shortlist is ready",
    "Every Australian job",
    "Every Australian internship",
    "Jobs shortlisted for you",
    "Your shortlist is ready",
  ];
}
