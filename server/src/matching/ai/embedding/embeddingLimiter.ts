import { RateLimiter } from "../setup/rateLimiter.js";
import { settings } from "../../../../../database/env.js";

// Embedding requests: 12 at once, GEMINI_EMBED_TEXTS_PER_MINUTE texts a minute.
export const embeddingLimiter = new RateLimiter(() => ({ maxInFlight: 12, perMinute: settings.geminiEmbedTextsPerMinute }));
