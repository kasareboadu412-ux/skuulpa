import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { api, makeSchool, staffLogin, sql, uiLogin, PASSWORD, type School } from "../lib/fixtures";

// Owner: .claude/agents/ux-console-agent.md
const SHOTS = "qa/artifacts/screens";
const OFFICE = ["", "/academics", "/admissions", "/attendance", "/billing", "/bus", "/classes", "/expenses", "/feeding", "/fees", "/inbox", "/messaging", "/payroll", "/reports", "/settings", "/students", "/teachers"].map((p) => `/dashboard${p}`);
const PAGES = {
  owner: OFFICE,
  admin: OFFICE,
  accountant: ["/dashboard/fees", "/dashboard/expenses", "/dashboard/payroll", "/dashboard/reports"],
  teacher: ["", "/assessments", "/attendance", "/behavior", "/classes", "/homework", "/messages", "/payslips", "/schemes", "/students"].map((p) => `/teacher${p}`),
  parent: ["", "/attendance", "/fees", "/homework", "/messages", "/more", "/results"].map((p) => `/parent${p}`),
  super: ["", "/plans", "/schools", "/settings"].map((p) => `/super-admin${p}`),
};
type Role = keyof typeof PAGES;
// Every test only reads, or works on its own worker's school.
test.describe.configure({ mode: "parallel" });

let s: School;
test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  s = await makeSchool("ux-a-school-with-quite-a-long-name");
  // Enough data that every list has rows.
  const fee = (await s.owner.ok("POST", "/api/fees/structures", { name: "Tuition", category: "tuition", amount: 900 })).data.id;
  await s.owner.ok("POST", "/api/fees/assignments", { bulk: true, class_id: s.classA, fee_structure_id: fee, term_id: s.term });
  await s.owner.ok("POST", "/api/fees/payments", { student_id: s.ama.id, amount_paid: 300, payment_method: "cash" });
  await s.owner.ok("POST", "/api/expenses", { amount: 120, category: "supplies", description: "Chalk" });
  await s.teacher.ok("POST", "/api/homework", { class_id: s.classA, subject_id: s.maths, title: "Sums", due_date: "2027-03-01" });
  await s.teacher.ok("POST", "/api/attendance", { class_id: s.classA, date: "2026-12-01", records: [] });
  const t = (await s.teacher.ok("POST", "/api/academics/assessments", { class_id: s.classA, subject_id: s.maths, term_id: s.term, name: "Test 1", type: "exam", max_score: 20 })).data.id;
  await s.teacher.ok("POST", "/api/academics/scores", { assessment_id: t, scores: [{ student_id: s.ama.id, score: 15 }] });
  await s.owner.ok("POST", "/api/academics/report-cards", { class_id: s.classA, term_id: s.term });
});

async function login(page: Page, role: Role) {
  if (role === "super") {
    const email = `qa-bot-super-${s.schoolId.slice(0, 8)}@example.invalid`;
    if ((await sql("select 1 from auth.users where email=$1", [email])).length === 0) {
      await (await api()).call("POST", "/api/super-admin/bootstrap", { secret: "qa-bootstrap", email, password: PASSWORD, name: "Qa Super" });
    }
    await staffLogin(email);
    return uiLogin(page, { email });
  }
  return uiLogin(page, role === "parent" ? s.ama : { email: role === "owner" ? s.ownerEmail : s[role].email });
}

/** Problems seen while the page is in use. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text().slice(0, 200)}`); });
  page.on("pageerror", (e) => problems.push(`uncaught: ${e.message.slice(0, 200)}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return problems;
}

for (const [device, viewport] of [["desktop", { width: 1280, height: 800 }], ["mobile", { width: 375, height: 667 }]] as const) {
  for (const role of Object.keys(PAGES) as Role[]) {
    test(`${role} ${device}: every page is clean`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      await login(page, role);
      const problems = watch(page);
      const found: string[] = [];
      for (const path of PAGES[role]) {
        problems.length = 0;
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(new URL(page.url()).pathname, "redirected away").toBe(path);
        await page.screenshot({ path: `${SHOTS}/${role}-${device}${path.replace(/\//g, "_")}.png` });
        const dom = await page.evaluate(() => {
          const out: string[] = [];
          const over = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          if (over > 1) out.push(`page scrolls sideways by ${over}px`);
          for (const img of Array.from(document.images)) if (img.complete && img.naturalWidth === 0) out.push(`broken image ${img.src.slice(0, 80)}`);
          for (const b of Array.from(document.querySelectorAll<HTMLElement>("button, a[href]"))) {
            if (b.offsetParent && !b.innerText.trim() && !b.getAttribute("aria-label") && !b.title && !b.querySelector("img[alt], .sr-only") && !(b as HTMLButtonElement).labels?.length) {
              out.push(`control without a name: ${b.querySelector("svg")?.getAttribute("class")?.match(/lucide-[\w-]+/)?.[0] ?? b.tagName}`);
            }
          }
          for (const a of Array.from(document.querySelectorAll("a[href='#'], a[href='']"))) out.push(`dead link: ${a.textContent}`);
          return [...new Set(out)];
        });
        found.push(...[...new Set(problems), ...dom].map((x) => `${path}: ${x}`));
      }
      expect(found).toEqual([]);
    });
  }
}

/** Choosing what is already chosen changes nothing, and rightly so. */
const ALREADY_CHOSEN = /^(All|Monthly|Bus Routes|Overview|Feeding Plans|Fee Structures|Setup|Present)$/;
// Known open issue, see qa/REPORT.md. Remove the line once it is built.
const KNOWN = /only says "coming soon"/;

// Not the super admin: those buttons switch plans and schools off for every other test.
for (const role of ["owner", "admin", "accountant", "teacher", "parent"] as const) for (const path of PAGES[role]) {
  test(`${role} ${path}: every button does something`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await login(page, role);
    await context.grantPermissions(["geolocation"]);
    // Nothing may reach a payment gateway or any other outside service.
    await context.route((url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost", (r) => r.abort());
    await context.route("**/api/paystack/**", (r) => r.fulfill({ status: 501, json: { error: "Payments are off in tests" } }));
    await context.route(/\/api\/(messaging\/send|notifications\/send)/, (r) => r.fulfill({ status: 501, json: { error: "Messages are off in tests" } }));
    let activity = false;
    const mark = () => { activity = true; };
    await page.exposeFunction("__qaPrint", mark);
    await page.addInitScript(() => { window.print = () => void (window as unknown as { __qaPrint: () => void }).__qaPrint(); });
    page.on("dialog", (d) => { mark(); void d.dismiss(); });
    const problems = watch(page);
    const dead: string[] = [];
    {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const count = await page.locator("main button:visible:enabled").count();
      for (let i = 0; i < Math.min(count, 12); i++) {
        const button = page.locator("main button:visible:enabled").nth(i);
        if (!(await button.count())) break;
        const name: string = (await button.innerText()).trim() || (await button.getAttribute("aria-label")) || (await button.locator("svg").first().getAttribute("class").catch(() => "")) || "?";
        const before = await page.evaluate(() => document.body.innerHTML);
        activity = false;
        page.on("request", mark); context.on("page", mark); page.on("download", mark); page.on("filechooser", mark);
        problems.length = 0;
        await button.click({ timeout: 3000 }).catch((e) => dead.push(`${path} "${name}": cannot be clicked (${String(e.message).split("\n")[0]})`));
        await page.waitForTimeout(250);
        const after = await page.evaluate(() => document.body.innerHTML).catch(() => "navigated");
        if (!activity && before === after && !ALREADY_CHOSEN.test(name)) dead.push(`${path} "${name}": nothing happens`);
        if (/coming soon/i.test(after) && !/coming soon/i.test(before)) dead.push(`${path} "${name}": only says "coming soon"`);
        for (const p of problems) if (/uncaught|^5\d\d|console/.test(p) && !/^501 /.test(p)) dead.push(`${path} "${name}": ${p}`);
        page.off("request", mark); context.off("page", mark); page.off("download", mark); page.off("filechooser", mark);
        for (const extra of context.pages().slice(1)) await extra.close();
        if (activity || before !== after) { await page.goto(path); await page.waitForLoadState("networkidle"); }
      }
    }
    expect([...new Set(dead)].filter((d) => !KNOWN.test(d))).toEqual([]);
  });
}

test("an owner whose paid plan ran out can renew it", async ({ page }) => {
  await sql(
    `update school_subscriptions set status='active', trial_ends_at=null, current_period_end=now() - interval '1 day',
     plan_id=(select id from subscription_plans where price_monthly > 0 and is_active order by price_monthly limit 1) where school_id=$1`, [s.schoolId]);
  await login(page, "owner");
  let asked = 0;
  await page.route("**/api/paystack/**", (r) => { asked++; return r.fulfill({ status: 501, json: { error: "Payments are off in tests" } }); });
  await page.goto("/dashboard/billing");
  await page.getByRole("button", { name: "Renew" }).click();
  await expect.poll(() => asked).toBe(1);
});
