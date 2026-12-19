import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import "../../../../../../env/server.js";
import pg from "pg";
import {
  loadProfile,
  loadProfileForMatching,
  areMatchesStale,
  saveProfile,
} from "../../../../../../database/queries/matching/profile/profiles.js";
import { embedConfirmedProfile } from "../embedConfirmedProfile.js";

const { DATABASE_URL } = process.env;
const PROFILE = {
  level: "entry" as const,
  years_experience: null,
  skills: [],
  education: [{ qualification: "Bachelor of Nursing", institution: "Deakin University", graduation_year: 2025, completed: true }],
  experience: [],
  projects: [],
  contact: {},
  achievements: [],
  certifications: [],
};

// Gemini, answering each embedContent request with one embedding per text, and remembering the texts; or failing every
// request for one kind of text (failing). The database is still asked through fetch.
type Kind = "role summaries" | "role titles" | "profile";
const realFetch = globalThis.fetch;
let asked: string[][] = [];
function gemini(failing: Kind | null = null) {
  asked = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes(":batchEmbedContents")) return realFetch(input, init);
    const texts = (JSON.parse(String(init!.body)).requests as { content: { parts: { text: string }[] } }[]).map(
      (request) => request.content.parts[0]!.text,
    );
    if (kindOf(texts) === failing) return Response.json({ error: { code: 400, message: "Gemini is down" } }, { status: 400 });
    asked.push(texts);
    return Response.json({ embeddings: texts.map(() => ({ values: Array.from({ length: 768 }, (_, k) => k / 768) })) });
  }) as typeof fetch;
}

// What one request's texts are of: the profile's text (a search query), the roles' summaries or their titles.
function kindOf(texts: string[]): Kind {
  if (texts[0]!.startsWith("task: search result")) return "profile";
  return texts[0]!.includes("| query: Role: ") ? "role summaries" : "role titles";
}

// The user's saved roles, summaries, whether their profile has an embedding and the hash saved with it.
async function saved(client: pg.Client, user: string) {
  return (
    await client.query<{ wanted_roles: string[]; role_summaries: (string | null)[]; embedded: boolean; profile_hash: string | null }>(
      "select wanted_roles, role_summaries, profile_embedding is not null as embedded, profile_hash from profiles where id = $1",
      [user],
    )
  ).rows[0]!;
}

describe("embedConfirmedProfile", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();
  const run = `t${user.replace(/-/g, "").slice(0, 10)}`; // in every role, so the summaries and titles are this test's own
  const profile = { ...PROFILE, wanted_roles: [`Registered Nurse ${run}`, `Midwife ${run}`, `registered  nurse ${run}`] };

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'entry')", [user]);
  });

  // Only now: a run that failed at its first failure still has requests to make, which would reach the real Gemini.
  after(async () => {
    globalThis.fetch = realFetch;
    await client.query("delete from auth.users where id = $1", [user]);
    await client.query("delete from role_summaries where summary like $1", [`%${run}%`]);
    await client.query("delete from title_embeddings where title like $1", [`%${run}%`]);
    await client.end();
  });

  it("writes each role's summary at their level, the embedding and the hash together, embedding what's new", async () => {
    await saveProfile(user, profile);
    gemini();
    await embedConfirmedProfile(user, profile, "first");
    const { role_summaries, embedded, profile_hash } = await saved(client, user);
    const [nurse, midwife] = role_summaries;
    assert.match(nurse!, new RegExp(`^Role: registered nurse ${run}\\..* Level: entry\\.$`), "entry, with no resume's years");
    assert.match(midwife!, new RegExp(`^Role: midwife ${run}\\.`));
    assert.deepEqual(role_summaries, [nurse, midwife, nurse], "a role written twice has one summary");
    assert.equal(embedded, true);
    assert.equal(profile_hash, "first", "the hash saved with the embedding");
    assert.deepEqual(asked.map((texts) => texts.length).sort(), [1, 2, 2], "two summaries, two titles and the profile's text, each once");
  });

  it("embeds only the profile's text when the summaries and titles are stored", async () => {
    gemini();
    await embedConfirmedProfile(user, profile, "first");
    assert.deepEqual(asked.map(kindOf), ["profile"]);
  });

  for (const failing of ["role summaries", "role titles", "profile"] as const)
    it(`throws when embedding the ${failing} fails, leaving the hash and the roles without summaries`, async () => {
      const roles = { ...profile, wanted_roles: [`Astronaut ${failing} ${run}`] };
      await saveProfile(user, roles);
      gemini(failing);
      await assert.rejects(embedConfirmedProfile(user, roles, "second"));
      const { role_summaries, profile_hash } = await saved(client, user);
      assert.deepEqual(role_summaries, [null]);
      assert.equal(profile_hash, "first", "the old hash stays, so the profile counts as unprepared");
    });

  it("embeds on a retry only what's still missing", async () => {
    const roles = { ...profile, wanted_roles: [`Cosmonaut ${run}`] };
    await saveProfile(user, roles);
    await client.query("update profiles set profile_embedding = null where id = $1", [user]);
    gemini("role summaries");
    await assert.rejects(embedConfirmedProfile(user, roles, "third"));
    // It throws at the first failure, while the title and the profile are still being embedded and saved.
    const waitingFor = `select not exists (select 1 from title_embeddings where title = $2)
      or (select profile_embedding is null from profiles where id = $1) as waiting`;
    while ((await client.query(waitingFor, [user, `cosmonaut ${run}`])).rows[0].waiting) await new Promise((done) => setTimeout(done, 10));
    gemini();
    await embedConfirmedProfile(user, roles, "third");
    assert.deepEqual(asked.map(kindOf).sort(), ["profile", "role summaries"], "the title was stored by the failed run");
    const { role_summaries, profile_hash } = await saved(client, user);
    assert.match(role_summaries[0]!, new RegExp(`^Role: cosmonaut ${run}\\.`));
    assert.equal(profile_hash, "third");
  });
});

// Against the database: loading through the Data API, with a user committed for it and deleted after.
describe("profiles' roles", { skip: !DATABASE_URL && "DATABASE_URL isn't set" }, () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  const user = randomUUID();

  before(async () => {
    await client.connect();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [user, `${user}@example.test`]);
    await client.query("insert into profiles (id, level) values ($1, 'mid')", [user]);
  });

  after(async () => {
    await client.query("delete from auth.users where id = $1", [user]);
    await client.end();
  });

  it("is where the profile loaders read the roles from, in the user's order", async () => {
    await client.query("update profiles set wanted_roles = $2, role_summaries = $3 where id = $1", [
      user,
      ["Midwife", "Nurse"],
      [null, null],
    ]);
    const profile = (await loadProfileForMatching(user))!;
    assert.deepEqual(profile.wanted_roles, ["Midwife", "Nurse"]);
    assert.deepEqual(profile.role_summaries, [null, null]);
    assert.equal(await areMatchesStale(user), true, "a user with a level and roles, never scored, is scored");
    await client.query("update profiles set wanted_roles = '{}', role_summaries = '{}' where id = $1", [user]);
    assert.equal(await loadProfile(user), null, "a profile without roles isn't confirmed");
    assert.equal(await areMatchesStale(user), false, "not one without roles");
  });

  it("live on the profile: no link table or settings table holds them", async () => {
    const { rows: tables } = await client.query(
      "select to_regclass('public.settings') as settings, to_regclass('public.user_role_summaries') as roles",
    );
    assert.deepEqual(tables[0], { settings: null, roles: null });
  });
});
