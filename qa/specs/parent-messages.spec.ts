import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, addPupil, addStaff, api, makeSchool, parentLogin, qaEmail, rest, sql, staffLogin, uiLogin, type School } from "../lib/fixtures";

// Messages between parents and school, what stays on when a plan ends,
// extending plans without a payment, and disabling pupils.
// Owner: .claude/agents/academic-flow-agent.md
test.describe.configure({ mode: "parallel" });
const SHOTS = "qa/artifacts/screens";
const superAdmin = async () => {
  const email = qaEmail("super");
  await (await api()).ok("POST", "/api/super-admin/bootstrap", { secret: "qa-bootstrap", email, password: PASSWORD, name: "Qa Super" });
  return { email, ...(await staffLogin(email)) };
};
const setPlan = (s: School, status: string, days: number | null, code: string) => sql(
  `update school_subscriptions set status=$2, trial_ends_at=case when $2='trial' then now() + $3 * interval '1 day' end,
   current_period_end=now() + $3 * interval '1 day', plan_id=(select id from subscription_plans where code=$4) where school_id=$1`, [s.schoolId, status, days, code]);
const sub = async (s: School) => (await sql<{ status: string; code: string; d: number }>(
  `select x.status, p.code, round(extract(epoch from (case when x.status='trial' then trial_ends_at else current_period_end end) - now()) / 86400)::int d
   from school_subscriptions x join subscription_plans p on p.id = x.plan_id where school_id=$1`, [s.schoolId]))[0];

test("parent and teacher, parent and office: each message reaches the right people only", async () => {
  const [s, other] = await Promise.all([makeSchool("msg"), makeSchool("msg-other")]);
  const [ama, kofi, stranger] = await Promise.all([s.ama, s.kofi, other.ama].map((p) => parentLogin(p.phone, p.pin)));
  const teacherB = await addStaff(s.owner, "teacher");

  const list = (await ama.ok("GET", `/api/parent/messages?studentId=${s.ama.id}`)).conversations;
  expect(list.map((c: { to: string }) => c.to)).toEqual(["office", s.teacher.id]);
  expect(list[1].detail).toBe("Class teacher, Mathematics, English");

  // Parent → teacher
  const sent = await ama.ok("POST", "/api/parent/messages", { student_id: s.ama.id, to: s.teacher.id, body: "  Ama is unwell today.  " });
  const id = sent.thread_id as string;
  expect((await s.teacher.ok("GET", "/api/messages?unread=1")).unread).toBe(1);
  expect((await s.owner.ok("GET", "/api/messages?unread=1")).unread, "not the owner's").toBe(0);
  const seen = (await s.teacher.ok("GET", `/api/messages/${id}`)).messages;
  expect(seen.map((m: { body: string }) => m.body)).toEqual(["Ama is unwell today."]);
  expect((await s.teacher.ok("GET", "/api/messages?unread=1")).unread).toBe(0);
  // Reply
  await s.teacher.ok("POST", "/api/messages", { thread_id: id, body: "Thank you. Get well soon!" });
  expect((await ama.ok("GET", "/api/parent/messages?unread=1")).unread).toBe(1);
  expect((await ama.ok("GET", `/api/parent/messages/${id}`)).messages).toHaveLength(2);
  expect((await ama.ok("GET", "/api/parent/messages?unread=1")).unread).toBe(0);

  // Office: owner and admin share it, whoever starts.
  const office = (await ama.ok("POST", "/api/parent/messages", { student_id: s.ama.id, to: "office", body: "When does term end?" })).thread_id;
  expect((await s.admin.ok("GET", "/api/messages")).conversations).toHaveLength(1);
  expect((await s.owner.ok("POST", "/api/messages", { student_id: s.ama.id, body: "On 18 December." })).thread_id, "same conversation").toBe(office);

  // Nobody else
  for (const [who, c, path] of [
    ["another parent", kofi, `/api/parent/messages/${id}`], ["a parent elsewhere", stranger, `/api/parent/messages/${id}`],
    ["another teacher", teacherB, `/api/messages/${id}`], ["the owner", s.owner, `/api/messages/${id}`],
    ["the teacher, office", s.teacher, `/api/messages/${office}`], ["another school", other.owner, `/api/messages/${office}`],
  ] as const) expect((await c.call("GET", path)).status, who).toBe(404);
  expect((await teacherB.call("POST", "/api/messages", { thread_id: id, body: "x" })).status).toBe(404);
  expect((await other.owner.call("POST", "/api/messages", { thread_id: office, body: "x" })).status).toBe(404);
  expect((await other.owner.call("POST", "/api/messages", { student_id: s.ama.id, body: "x" })).status).toBe(404);
  expect((await s.teacher.call("POST", "/api/messages", { student_id: s.esi.id, body: "x" })).status, "not their class").toBe(403);
  expect((await s.accountant.call("GET", "/api/messages")).status).toBe(403);
  expect((await ama.call("POST", "/api/parent/messages", { student_id: s.kofi.id, to: "office", body: "x" })).status).toBe(403);
  for (const to of [teacherB.id, other.teacher.id]) expect((await ama.call("POST", "/api/parent/messages", { student_id: s.ama.id, to, body: "x" })).status).toBe(403);
  for (const body of ["", "   ", "x".repeat(2001), 5]) expect((await ama.call("POST", "/api/parent/messages", { student_id: s.ama.id, to: "office", body })).status).toBe(400);
  expect((await s.teacher.ok("GET", "/api/messages?pupils=1")).pupils.map((p: { name: string }) => p.name)).toEqual(["Ama Qabot", "Kofi Qabot"]);
  for (const t of ["messages", "message_threads"]) expect((await rest("GET", `/rest/v1/${t}?select=*`, ama.token)).rows).toBe(0);

  // A teacher who leaves the class: readable, closed for new messages.
  await s.owner.ok("PATCH", `/api/classes/${s.classA}`, { teacher_id: teacherB.id });
  for (const subject_id of [s.maths, s.english]) await s.owner.ok("PUT", "/api/subjects/assignments", { class_id: s.classA, subject_id, teacher_id: teacherB.id });
  const after = (await ama.ok("GET", `/api/parent/messages?studentId=${s.ama.id}`)).conversations;
  expect(after.map((c: { to: string; can_send: boolean }) => [c.to, c.can_send])).toEqual([["office", true], [teacherB.id, true], [s.teacher.id, false]]);
  expect((await s.teacher.call("POST", "/api/messages", { thread_id: id, body: "x" })).status).toBe(403);
  expect((await ama.call("POST", "/api/parent/messages", { student_id: s.ama.id, to: s.teacher.id, body: "x" })).status).toBe(403);
});

test("five first messages at once make one conversation and lose none", async () => {
  const s = await makeSchool("msg-race");
  const ama = await parentLogin(s.ama.phone, s.ama.pin);
  const sent = await Promise.all([1, 2, 3, 4, 5].map((n) => ama.ok("POST", "/api/parent/messages", { student_id: s.ama.id, to: "office", body: `Hello ${n}` })));
  expect(new Set(sent.map((r) => r.thread_id)).size).toBe(1);
  expect((await s.owner.ok("GET", `/api/messages/${sent[0].thread_id}`)).messages).toHaveLength(5);
});

test("on screen: a parent on a phone writes, the teacher answers, the parent sees it", async ({ browser }) => {
  const s = await makeSchool("msg-ui");
  const kwame = await addPupil(s.owner, s.classA, "Kwame", s.ama.phone);
  const phone = await (await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2 })).newPage();
  const desk = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const nav = (p: Page) => p.getByRole("link", { name: /Messages/ }).filter({ visible: true });
  await Promise.all([uiLogin(phone, s.ama), uiLogin(desk, { email: s.teacher.email })]);
  await nav(phone).click();
  await phone.getByRole("button", { name: /Class teacher/ }).click();
  await phone.getByLabel("Message", { exact: true }).fill("Good morning. Does Ama need a new maths book?");
  await phone.getByRole("button", { name: "Send" }).click();
  await expect(phone.getByText("Does Ama need a new maths book?").filter({ visible: true })).toBeVisible();

  await desk.reload();
  await expect(nav(desk)).toContainText("1 new");
  await nav(desk).click();
  await desk.getByRole("button", { name: /Parent of Ama/ }).click();
  await desk.getByLabel("Message", { exact: true }).fill("Yes please, book 2.");
  await desk.getByRole("button", { name: "Send" }).click();
  await expect(desk.locator("p", { hasText: /^Yes please, book 2\.$/ })).toBeVisible();
  await expect(nav(desk)).not.toContainText("new");
  await desk.screenshot({ path: `${SHOTS}/messages-teacher.png` });

  // The open conversation picks the answer up by itself.
  await expect(phone.locator("p", { hasText: /^Yes please, book 2\.$/ })).toBeVisible({ timeout: 15_000 });
  await phone.screenshot({ path: `${SHOTS}/messages-parent.png` });
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  // "New message" about a pupil goes on with the conversation there is.
  await desk.getByRole("button", { name: "New message" }).click();
  await desk.getByLabel("Find a pupil").fill("ama q");
  await desk.getByRole("dialog").getByRole("button", { name: /Ama/ }).click();
  await expect(desk.locator("p", { hasText: /^Yes please, book 2\.$/ })).toBeVisible();

  // News about the other child points there.
  await s.owner.ok("POST", "/api/messages", { student_id: kwame.id, body: "Kwame won a prize." });
  await phone.reload();
  const hint = phone.getByRole("button", { name: /New message about/ });
  await expect(hint).toBeVisible();
  await hint.click();
  await expect(phone.getByText("Kwame won a prize.")).toBeVisible();
});

test("a plan that ended keeps the parent portal, messages and homework; suspension stops them", async ({ page }) => {
  const s = await makeSchool("always-on");
  await setPlan(s, "active", -30, "premium");
  expect((await s.owner.call("GET", "/api/bus/routes")).status, "the plan really is off").toBe(403);
  const ama = await parentLogin(s.ama.phone, s.ama.pin);
  const hw = (await s.teacher.ok("POST", "/api/homework", { class_id: s.classA, subject_id: s.maths, title: "Sums", due_date: "2027-03-01" })).data.id;
  const talk = (await ama.ok("POST", "/api/parent/messages", { student_id: s.ama.id, to: s.teacher.id, body: "Hello" })).thread_id;
  const forTeacher = ["/api/homework", `/api/homework/${hw}/submissions`, "/api/behavior", "/api/messages", `/api/messages/${talk}`, "/api/classes", "/api/subjects"];
  const forParent = ["attendance", "fees", "results", "homework", "announcements", "behavior", "messages"].map((p) => `/api/parent/${p}?studentId=${s.ama.id}`);
  await s.teacher.ok("POST", "/api/messages", { thread_id: talk, body: "Hello too" });
  for (const p of forTeacher) expect((await s.teacher.call("GET", p)).status, p).toBe(200);
  for (const p of forParent) expect((await ama.call("GET", p)).status, p).toBe(200);
  expect((await ama.ok("GET", `/api/parent/homework?studentId=${s.ama.id}`)).homework).toHaveLength(1);
  await uiLogin(page, { email: s.ownerEmail });
  for (const name of ["Parent Messages", "Messaging", "Classes"]) await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Bus", exact: true })).toHaveCount(0);

  await sql("update schools set status='suspended' where id=$1", [s.schoolId]);
  for (const p of forTeacher) expect((await s.teacher.call("GET", p)).status, p).toBe(403);
  for (const p of forParent) expect((await ama.call("GET", p)).status, p).toBe(403);
  expect((await ama.call("GET", `/api/parent/messages/${talk}`)).status).toBe(404);
  expect((await ama.ok("GET", "/api/parent/messages?unread=1")).unread).toBe(0);
  expect((await ama.call("POST", "/api/parent/messages", { student_id: s.ama.id, to: "office", body: "x" })).status).toBe(403);
  expect((await s.teacher.call("POST", "/api/messages", { thread_id: talk, body: "x" })).status).toBe(403);
});

test("super admin extends a plan that was not paid for", async ({ page }) => {
  const [s, boss] = await Promise.all([makeSchool("extend"), superAdmin()]);
  const extend = (extend_days: unknown, more = {}) => boss.call("PATCH", "/api/super-admin/schools", { id: s.schoolId, extend_days, ...more });
  // Ended long ago: counted from today, and it is still the same plan.
  await setPlan(s, "active", -40, "premium");
  expect((await extend(30)).status).toBe(200);
  expect(await sub(s)).toEqual({ status: "active", code: "premium", d: 30 });
  expect((await s.owner.call("GET", "/api/bus/routes")).status).toBe(200);
  // Still running: added to the end.
  expect((await extend(10)).status).toBe(200);
  expect((await sub(s)).d).toBe(40);
  // A trial stays a trial.
  await setPlan(s, "trial", 5, "free");
  expect((await extend(7)).status).toBe(200);
  expect(await sub(s)).toEqual({ status: "trial", code: "free", d: 12 });
  // Another plan for a set time, after the old one ended.
  await setPlan(s, "trial", -20, "free");
  const [{ id }] = await sql<{ id: string }>("select id from subscription_plans where code='basic'");
  expect((await extend(60, { plan_id: id })).status).toBe(200);
  expect(await sub(s)).toMatchObject({ code: "basic", d: 60 });
  for (const bad of [-1, 1.5, "abc", 4000]) expect((await extend(bad)).status, String(bad)).toBe(400);
  expect((await s.owner.call("PATCH", "/api/super-admin/schools", { id: s.schoolId, extend_days: 30 })).status).toBe(403);

  await setPlan(s, "active", -40, "premium");
  await uiLogin(page, { email: boss.email });
  await page.goto("/super-admin/schools");
  await page.getByPlaceholder(/Search by name/).fill(s.name);
  await expect(page.getByText("(1)")).toBeVisible();
  await page.getByTitle("Manage or extend plan").first().click();
  await page.getByRole("button", { name: "90 days" }).click();
  await expect(page.getByText(/^Ended on .* New end date: /)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/extend-plan.png` });
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByText(`${s.name} updated`)).toBeVisible();
  expect(await sub(s)).toEqual({ status: "active", code: "premium", d: 90 });
  await setPlan(s, "active", null, "premium");
  expect((await extend(30)).status, "a plan without an end is not cut short").toBe(400);
});

test("pupils can't be deleted, only disabled and enabled again", async ({ page }) => {
  const s = await makeSchool("disable");
  const ama = await parentLogin(s.ama.phone, s.ama.pin);
  expect((await s.owner.call("DELETE", `/api/students/${s.ama.id}`)).status).toBe(405);
  await s.owner.ok("POST", "/api/fees/payments", { student_id: s.ama.id, amount_paid: 50, payment_method: "cash" });
  const talk = (await ama.ok("POST", "/api/parent/messages", { student_id: s.ama.id, to: "office", body: "Hi" })).thread_id;
  await uiLogin(page, { email: s.ownerEmail });
  await page.goto("/dashboard/students");
  const row = page.getByRole("row", { name: /Ama Qabot/ });
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await row.getByRole("button", { name: "Disable" }).click();
  await page.screenshot({ path: `${SHOTS}/disable-student.png` });
  await page.getByRole("button", { name: "Disable student" }).click();
  await expect(row.getByText("Disabled", { exact: true })).toBeVisible();
  expect((await ama.ok("GET", "/api/parent/students")).students).toHaveLength(0);
  expect((await s.owner.call("POST", "/api/messages", { thread_id: talk, body: "x" })).status).toBe(409);
  await row.getByRole("button", { name: "Enable" }).click();
  await page.getByRole("button", { name: "Enable student" }).click();
  await expect(row.getByText("Active", { exact: true })).toBeVisible();
  expect((await ama.ok("GET", "/api/parent/students")).students).toHaveLength(1);
  expect(await sql("select 1 from fee_payments where student_id=$1", [s.ama.id])).toHaveLength(1);
});
