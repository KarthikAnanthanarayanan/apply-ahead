import { spawnSync } from "node:child_process";

// Runs the command after it with the settings node's --env-file loaded. The Supabase CLI looks for its .env.local only
// next to its config, not in secrets/. WSLENV names the settings wsl.exe passes on into Linux.
const [command, ...args] = process.argv.slice(2);
const names = Object.keys(process.env).filter((name) => name.startsWith("SUPABASE_"));
const env = { ...process.env, WSLENV: [process.env.WSLENV, ...names].filter(Boolean).join(":") };
const { status, error } = spawnSync(command, args, { stdio: "inherit", env });
if (error) throw error;
process.exit(status ?? 1);
