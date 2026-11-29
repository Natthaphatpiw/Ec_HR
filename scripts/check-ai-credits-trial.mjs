// Applies v8 to an in-memory PGlite and checks AI credits: a free trial gets
// 20 credits once for its whole trial (no monthly reset); paid plans stay monthly.
// Usage: PGLITE_MODULE_PATH=/tmp/x/node_modules/@electric-sql/pglite node scripts/check-ai-credits-trial.mjs
// No Supabase environment or connection is used.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const repo = fileURLToPath(new URL("..", import.meta.url));
if (!process.env.PGLITE_MODULE_PATH) throw new Error("Set PGLITE_MODULE_PATH to a temporary PGlite installation; no real DB connection is accepted.");
const { PGlite } = createRequire(import.meta.url)(process.env.PGLITE_MODULE_PATH);
const db = new PGlite();
await db.exec(`CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;`);
// PGlite lacks hashtextended (real Postgres has it); a test-only stand-in.
await db.exec(`CREATE OR REPLACE FUNCTION hashtextended(t text, s integer) RETURNS bigint LANGUAGE sql AS $$ SELECT hashtext(t)::bigint $$;`);
for (const f of ["supabase/schema.sql", "supabase/migrations/v3_saas_multitenant.sql", "supabase/migrations/v8_ai_credit_packages.sql"]) {
  await db.exec(readFileSync(`${repo}/${f}`, "utf8"));
}
// Twice: the migration must stay idempotent.
await db.exec(readFileSync(`${repo}/supabase/migrations/v8_ai_credit_packages.sql`, "utf8"));
const trial = (await db.query(`INSERT INTO organizations (name, tier, trial_started_at, trial_ends_at)
  VALUES ('Trial', 'free', NOW() - INTERVAL '40 days', NOW() - INTERVAL '10 days' + INTERVAL '30 days') RETURNING id`)).rows[0].id;
const paid = (await db.query(`INSERT INTO organizations (name, tier) VALUES ('Paid', 'starter') RETURNING id`)).rows[0].id;
const use = async (org, n, key) => (await db.query(`SELECT * FROM consume_ai_credits($1, $2, 'line_assistant', $3)`, [org, n, key])).rows[0];
let r;
for (let i = 0; i < 20; i++) r = await use(trial, 1, `k${i}`);
assert.equal(r.allowed, true); assert.equal(r.credit_limit, 20); assert.equal(r.remaining_credits, 0);
r = await use(trial, 1, "k20"); assert.equal(r.allowed, false, "21st credit refused");
r = await use(trial, 1, "k5"); assert.equal(r.allowed, true, "idempotent retry not charged again"); assert.equal(r.used_credits, 20);
const status = (await db.query(`SELECT * FROM get_ai_credit_status($1)`, [trial])).rows[0];
assert.equal(status.remaining_credits, 0);
const usage = (await db.query(`SELECT period_start::text, period_end::text FROM organization_ai_credit_usage WHERE org_id = $1`, [trial])).rows;
assert.equal(usage.length, 1, "one bucket for the whole trial");
r = await use(paid, 3, "p1"); assert.equal(r.credit_limit, 200); assert.equal(r.remaining_credits, 197);
console.log("AI credit checks passed: trial gets 20 credits once for the whole trial, 21st refused, retries not charged twice, paid plan monthly 200.");
