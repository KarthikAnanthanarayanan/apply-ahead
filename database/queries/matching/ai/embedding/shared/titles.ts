const SPACES = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

// function called before saving clean_title
export function normaliseTitle(title: string): string {
  return title
    .replace(/^ +| +$/g, "")
    .replace(SPACES, " ")
    .toLowerCase();
}
