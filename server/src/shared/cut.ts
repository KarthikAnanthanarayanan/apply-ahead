import { z } from "zod";

// Lists and text over their limit are cut to it, not refused. maxItems still tells Gemini the limit.
export const upTo = <T extends z.ZodType>(entry: T, max: number) =>
  z
    .array(entry)
    .meta({ maxItems: max })
    .transform((items) => items.slice(0, max));

export const textUpTo = (max: number) => z.string().transform((value) => value.slice(0, max));
