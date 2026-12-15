import { z } from "zod";

// cuts for zod
export const upTo = <T extends z.ZodType>(entry: T, max: number) =>
  z
    .array(entry)
    .meta({ maxItems: max })
    .transform((items) => items.slice(0, max));

export const textUpTo = (max: number) => z.string().transform((value) => value.slice(0, max));
