import { ThinkingLevel } from "@google/genai";
import { z } from "zod";
import { gemini, withRetriesAndFallback } from "../setup/geminiClient.js";
import { withGenerationLimit } from "./generationLimiter.js";
import { settings } from "../../../../../database/env.js";

// Asks GEMINI_MODEL (then GEMINI_FALLBACK_MODEL) for JSON matching the schema; Gemini keeps to it, so the answer isn't checked again.
export async function generateStructured<T extends z.ZodType>(schema: T, systemInstruction: string, contents: string): Promise<z.infer<T>> {
  const models = settings.geminiFallbackModel ? [settings.geminiModel, settings.geminiFallbackModel] : [settings.geminiModel];
  const response = await withRetriesAndFallback(models, (model) =>
    withGenerationLimit(() =>
      gemini.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          temperature: 0,
          seed: 7, // fixed, with temperature 0, so the same request gets the same answer
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: "application/json",
          // The schema's input side, before any trimming or filtering it does.
          responseJsonSchema: z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }),
        },
      }),
    ),
  );
  return JSON.parse(response.text!);
}
