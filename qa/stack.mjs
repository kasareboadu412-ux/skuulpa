#!/usr/bin/env node
// Start / reset / stop the isolated Supabase stack the QA suite runs against.
//   node qa/stack.mjs up | reset | down
// Needs Docker. Everything listens on 127.0.0.1; nothing here reads .env.local.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const EXCLUDE = "studio,imgproxy,edge-runtime,logflare,vector,realtime,supavisor,postgres-meta,mailpit";
const env = {
  ...process.env,
  DO_NOT_TRACK: "1",
  // Docker Hub carries the same images as the default registry.
  SUPABASE_INTERNAL_IMAGE_REGISTRY: process.env.SUPABASE_INTERNAL_IMAGE_REGISTRY ?? "docker.io",
};

function cli(args, capture = false) {
  const r = spawnSync("npx", ["supabase", ...args, "--workdir", root + "/qa"], {
    cwd: root, env, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "ignore"] : ["ignore", "ignore", "inherit"],
  });
  if (r.status !== 0) { console.error(`supabase ${args[0]} failed`); process.exit(1); }
  return r.stdout;
}

const cmd = process.argv[2] ?? "up";
if (cmd === "down" || cmd === "reset") cli(["stop", "--no-backup"]);
if (cmd === "down") process.exit(0);

cli(["start", "-x", EXCLUDE]);
const status = Object.fromEntries(
  cli(["status", "-o", "env"], true).split("\n").map((l) => l.match(/^(\w+)="(.*)"$/)).filter(Boolean).map((m) => [m[1], m[2]])
);
if (!/^http:\/\/127\.0\.0\.1:/.test(status.API_URL) || !/@127\.0\.0\.1:/.test(status.DB_URL)) {
  throw new Error("Refusing to continue: the stack is not local.");
}

const db = new pg.Client({ connectionString: status.DB_URL });
await db.connect();
await db.query("create schema if not exists qa; create table if not exists qa.migrations (file text primary key)");
const done = new Set((await db.query("select file from qa.migrations")).rows.map((r) => r.file));
for (const file of readdirSync(join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort()) {
  if (done.has(file)) continue;
  await db.query(readFileSync(join(root, "supabase/migrations", file), "utf8"));
  await db.query("insert into qa.migrations values ($1)", [file]);
  console.log("migrated", file);
}
await db.query("notify pgrst, 'reload schema'");
await db.end();

writeFileSync(join(here, ".env.json"), JSON.stringify({
  NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  QA_DB_URL: status.DB_URL,
  NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3100",
  SUPER_ADMIN_EMAIL: "qa-bot-super@example.invalid",
  SUPER_ADMIN_BOOTSTRAP_SECRET: "qa-bootstrap",
  // Fake: signs webhook calls in tests. No spec calls Paystack itself.
  PAYSTACK_SECRET_KEY: "sk_test_qa_not_a_real_key",
}, null, 2));
console.log("QA stack ready:", status.API_URL);
