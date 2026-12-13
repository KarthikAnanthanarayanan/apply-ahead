// A job title as employers type it, tidied once as the job is fetched: without stars, exclamation marks and emoji, and in
// title case when it's all capitals.

const DECORATION = /[*!\p{Extended_Pictographic}\uFE0F]+/gu;
const DANGLING = /^[\s\-–—|:,/]+|[\s\-–—|:,/]+$/g;

export function tidyTitle(title: string): string {
  const tidy = title.replace(DECORATION, " ").replace(/\s+/g, " ").replace(DANGLING, "");
  // All capitals, with a word long enough not to be an acronym ("CRA II/ SCRA" isn't shouting), goes in title case;
  // words of up to three letters stay as written ("RN", "ICU", "HR").
  const letters = tidy.replace(/[^\p{L}]/gu, "");
  if (letters !== letters.toUpperCase() || letters === letters.toLowerCase() || !/\p{L}{5,}/u.test(tidy)) return tidy || title.trim();
  return tidy.replace(/\p{L}[\p{L}']{3,}/gu, (word) => word[0] + word.slice(1).toLowerCase());
}

// A normalised title without its stage and seniority words, as matching compares titles: "graduate software engineer"
// and "senior software engineer" are both "software engineer", so a role matches a job of any level (the level is
// compared apart). A title of nothing but such words is kept whole.
const STAGE_WORDS = /\b(graduates?|grads?|interns?|internships?|junior|senior|trainees?)\b/g;

export function baseTitle(normalised: string): string {
  const base = normalised
    .replace(STAGE_WORDS, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(DANGLING, "");
  return /\p{L}/u.test(base) ? base : normalised;
}
