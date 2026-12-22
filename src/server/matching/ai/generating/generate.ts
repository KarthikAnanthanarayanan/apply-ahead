import { ThinkingLevel } from "@google/genai";
import { z } from "zod";
import { gemini, withRetries } from "../setup/geminiClient.js";
import { withGenerationLimit } from "./generationLimiter.js";
import { settings } from "../../../../env/server.js";

// Asks GEMINI_MODEL for JSON matching the schema, and checks the answer against it before it's used.
export async function generateStructured<T extends z.ZodType>(schema: T, systemInstruction: string, contents: string): Promise<z.infer<T>> {
  const response = await withRetries(settings.geminiModel, () =>
    withGenerationLimit(() =>
      gemini.models.generateContent({
        model: settings.geminiModel,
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
  return schema.parse(JSON.parse(response.text!));
}
