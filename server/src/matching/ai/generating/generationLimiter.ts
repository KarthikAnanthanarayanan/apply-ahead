import { RateLimiter } from "../setup/rateLimiter.js";
import { settings } from "../../../../../database/env.js";

// Generation requests: GEMINI_GENERATE_MAX_IN_FLIGHT at once, GEMINI_GENERATE_REQUESTS_PER_MINUTE a minute.
export const generationLimiter = new RateLimiter(() => ({
  maxInFlight: settings.geminiGenerateMaxInFlight,
  perMinute: settings.geminiGenerateRequestsPerMinute,
}));
