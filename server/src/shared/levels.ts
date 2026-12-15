// Entry covers students, interns, graduates and juniors; senior covers leads, managers and executives.
export const LEVELS = ["entry", "mid", "senior"] as const;
export type Level = (typeof LEVELS)[number];
