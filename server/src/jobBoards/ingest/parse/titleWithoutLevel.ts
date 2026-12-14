// A normalised title without its stage and seniority words, as matching compares titles: "graduate software engineer"
// and "senior software engineer" are both "software engineer", so a role matches a job of any level (the level is
// compared apart). A title of nothing but such words is kept whole.
const EDGE_PUNCTUATION = /^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g;
const STAGE_WORDS = /\b(graduates?|grads?|interns?|internships?|junior|senior|trainees?)\b/g;

export function baseTitle(normalised: string): string {
  const base = normalised
    .replace(STAGE_WORDS, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(EDGE_PUNCTUATION, "");
  return /\p{L}/u.test(base) ? base : normalised;
}
