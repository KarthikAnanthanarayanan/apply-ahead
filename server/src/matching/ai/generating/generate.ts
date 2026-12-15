import { type GenerateContentParameters, type GenerateContentResponse, ThinkingLevel } from "@google/genai";
import { z } from "zod";
import { geminiClient, withRetriesAndFallback } from "../setup/geminiClient.js";
import { RateLimiter } from "../setup/rateLimiter.js";
import { settings } from "../../../../../database/env.js";

const generationLimiter = new RateLimiter(() => ({
  maxInFlight: settings.geminiGenerateMaxInFlight,
  perMinute: settings.geminiGenerateRequestsPerMinute,
}));

// Asks Gemini to output JSON matching the schema, and validates its answer with it.
export async function generateStructured<T extends z.ZodType>(
  schema: T,
  systemInstruction: string,
  contents: string,
  requester?: string, // unused: requests wait first come, first served
): Promise<z.infer<T>> {
  const response = await generateContent({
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
  });

  let json: unknown;
  try {
    json = JSON.parse(response.text ?? "");
  } catch {
    throw new Error(`Gemini returned invalid JSON (finish reason ${response.candidates?.[0]?.finishReason})`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Gemini's answer failed validation: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

// Asks GEMINI_MODEL, then GEMINI_FALLBACK_MODEL with the same request if it keeps refusing.
export async function generateContent(params: Omit<GenerateContentParameters, "model">): Promise<GenerateContentResponse> {
  const models = settings.geminiFallbackModel ? [settings.geminiModel, settings.geminiFallbackModel] : [settings.geminiModel];
  return withRetriesAndFallback(models, (model) =>
    generationLimiter.run(() => geminiClient().models.generateContent({ ...params, model })),
  );
}
