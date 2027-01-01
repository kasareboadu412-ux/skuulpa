import { expect, test } from "@playwright/test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { api, makeSchool, parentLogin, staffLogin, PASSWORD } from "../lib/fixtures";

// Calls every route and method as every role with a made-up id and an empty
// body. 401/403 = turned away, 501 = needs a key that tests do not have. Anything else = got past the role check.
// Writes qa/artifacts/matrix.md, the table in qa/REPORT.md.
// Owner: .claude/agents/auth-rbac-agent.md
const PUBLIC = ["POST /api/admissions", "GET /api/schools/lookup"];
const SKIP = /auth\/|webhook|bootstrap|paystack/;
test("route to role matrix", async () => {
  test.setTimeout(300_000);
  const s = await makeSchool("matrix");
  const email = `qa-bot-matrix-${s.schoolId.slice(0, 8)}@example.invalid`;
  await (await api()).ok("POST", "/api/super-admin/bootstrap", { secret: "qa-bootstrap", email, password: PASSWORD, name: "Qa" });
  const who = { "signed out": await api(), parent: await parentLogin(s.ama.phone, s.ama.pin), teacher: s.teacher, accountant: s.accountant, admin: s.admin, owner: s.owner, "super admin": await staffLogin(email) };
  const rows = [`| Route | Method | ${Object.keys(who).join(" | ")} |`, `|---|---|${Object.keys(who).map(() => "---").join("|")}|`];
  for (const file of (readdirSync("src/app/api", { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => `src/app/api/${f}`).sort()) {
    const path = file.replace(/^src\/app/, "").replace(/\/route\.ts$/, "");
    if (SKIP.test(path)) continue;
    for (const [, method] of readFileSync(file, "utf8").matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)/g)) {
      const url = path.replace(/\[\w+\]/g, "00000000-0000-4000-8000-000000000000");
      const cells: string[] = [];
      const open = PUBLIC.includes(`${method} ${path}`);
      for (const c of Object.values(who)) {
        const r = await c.call(method, url, method === "GET" ? undefined : {});
        cells.push(r.status === 401 || r.status === 403 ? "–" : r.status >= 500 && r.status !== 501 ? `⚠ ${r.status}` : "✓");
      }
      if (!open) expect.soft(cells[0], `${method} ${path} signed out`).toBe("–");
      expect.soft(cells.filter((c) => c.startsWith("⚠")), `${method} ${path} crashes`).toEqual([]);
      rows.push(`| \`${path.replace("/api/", "")}\` | ${method} | ${cells.join(" | ")} |`);
    }
  }
  mkdirSync("qa/artifacts", { recursive: true });
  writeFileSync("qa/artifacts/matrix.md", rows.join("\n") + "\n");
});
