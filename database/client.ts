import { requireEnv } from "./env.js";
import { createClient } from "@supabase/supabase-js";

const [SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY] = requireEnv("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");

// Remember the backend key bypasses RLS and never expose to the browser.
export const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
