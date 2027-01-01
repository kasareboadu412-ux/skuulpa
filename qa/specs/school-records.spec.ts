import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { BASE, PASSWORD, addPupil, api, makeSchool, parentLogin, qaEmail, qaPhone, sql, staffLogin, uid, uiLogin, type Api, type School } from "../lib/fixtures";
import { matchSheet } from "../../src/lib/score-sheet";
import { guessCsvColumns, parseMomoCsv, parseMomoSms } from "../../src/lib/momo-parse";

// Owners: every agent in .claude/agents. One test per problem fixed from the P2 list in qa/REPORT.md.
test.describe.configure({ mode: "parallel" });
const SHOTS = "qa/artifacts/screens";

async function superAdmin() {
  const email = qaEmail("super");
  await (await api()).ok("POST", "/api/super-admin/bootstrap", { secret: "qa-bootstrap", email, password: PASSWORD, name: "Qa Super" });
  return { email, ...(await staffLogin(email)) };
}
const endPlan = (s: School, days: number, code = "premium") => sql(
  `update school_subscriptions set status='active', trial_ends_at=null, current_period_end=now() - $2 * interval '1 day',
   plan_id=(select id from subscription_plans where code=$3) where school_id=$1`, [s.schoolId, days, code]);
const card = (rows: Array<{ student_id: string }>, id: string) => rows.find((r) => r.student_id === id) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const exam = async (s: School, name: string, type: string) => (await s.owner.ok("POST", "/api/academics/assessments", {
  class_id: s.classA, subject_id: s.maths, term_id: s.term, name, type, max_score: 100 })).data.id as string;
const bill = async (s: School, kid: { id: string }, name: string, amount: number, category = "tuition") => {
  const fee = (await s.owner.ok("POST", "/api/fees/structures", { name, category, amount, frequency: "termly" })).data.id;
  return (await s.owner.ok("POST", "/api/fees/assignments", { student_id: kid.id, fee_structure_id: fee, term_id: s.term })).data.id as string;
};
const owed = async (s: School, id: string) => (await s.owner.ok("GET", `/api/fees/student-ledger/${id}`)).data.summary.outstanding_balance;

test("a plan that ended: a week of grace, then the Free limits and no extras, and nothing is deleted", async ({ page }) => {
  const s = await makeSchool("lapse");
  await endPlan(s, 2);
  expect((await s.owner.call("GET", "/api/bus/routes")).status).toBe(200);
  await uiLogin(page, { email: s.ownerEmail });
  await expect(page.getByText(/switch off on/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/plan-grace.png` });

  await endPlan(s, 9);
  expect((await s.owner.call("GET", "/api/bus/routes")).status).toBe(403);
  for (const path of ["/api/students", "/api/fees/payments", "/api/attendance"]) expect((await s.owner.call("GET", path)).status, path).toBe(200);
  const [{ max }] = await sql<{ max: number }>("select max_students max from subscription_plans where code='free'");
  await sql("insert into students(school_id,first_name,last_name,admission_number,parent_primary_phone) select $1,'Fill','Qabot','F'||n,'0209900001' from generate_series(1,$2) n", [s.schoolId, max]);
  const full = await s.owner.call("POST", "/api/students", { first_name: "Over", last_name: "Qabot", parent_primary_phone: qaPhone() });
  expect([full.status, full.body.code]).toEqual([403, "plan_limit"]);
  expect((await s.owner.ok("GET", "/api/students")).data.length).toBe(max + 3);

  const boss = await superAdmin();
  await boss.ok("PATCH", "/api/super-admin/schools", { id: s.schoolId, extend_trial_days: 10 });
  expect((await s.owner.call("GET", "/api/bus/routes")).status, "extending the trial brings the extras back").toBe(200);
  await endPlan(s, 9);
  const [{ id }] = await sql<{ id: string }>("select id from subscription_plans where code='enterprise'");
  await boss.ok("PATCH", "/api/super-admin/schools", { id: s.schoolId, plan_id: id });
  expect((await s.owner.call("GET", "/api/bus/routes")).status).toBe(200);
});

test("paying: renewing early adds time; it does not re-open a suspended school", async () => {
  const s = await makeSchool("pay");
  const [plan] = await sql<{ id: string; price: string }>("select id, price_monthly price from subscription_plans where code='basic'");
  const send = () => {
    const body = JSON.stringify({ event: "charge.success", data: { amount: Math.round(Number(plan.price) * 100), currency: "GHS", reference: `qa-${uid()}`, metadata: { school_id: s.schoolId, plan_id: plan.id, billing: "monthly" } } });
    return fetch(`${BASE}/api/paystack/webhook`, { method: "POST", body, headers: { "x-paystack-signature": createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!).update(body).digest("hex") } });
  };
  const daysLeft = async () => (await sql<{ d: number }>("select (current_period_end::date - current_date)::int d from school_subscriptions where school_id=$1", [s.schoolId]))[0].d;
  expect((await send()).status).toBe(200);
  expect(await daysLeft()).toBeLessThan(32);
  await sql("update schools set status='suspended' where id=$1", [s.schoolId]);
  expect((await send()).status).toBe(200);
  expect(await daysLeft()).toBeGreaterThan(57);
  expect((await sql<{ status: string }>("select status from schools where id=$1", [s.schoolId]))[0].status).toBe("suspended");
});

test("parents of a suspended school are shut out; a child at another school still shows", async () => {
  const [s, t] = await Promise.all([makeSchool("susp"), makeSchool("open")]);
  const both = await addPupil(s.owner, s.classA, "Both");
  const other = await addPupil(t.owner, t.classA, "Other", both.phone);
  const open = await parentLogin(s.ama.phone, s.ama.pin);
  const shared = await parentLogin(both.phone, both.pin);
  await sql("update schools set status='suspended' where id=$1", [s.schoolId]);
  expect((await open.ok("GET", "/api/parent/students")).students).toHaveLength(0);
  expect((await open.call("GET", `/api/parent/fees?studentId=${s.ama.id}`)).status).toBe(403);
  expect((await (await api()).call("POST", "/api/auth/login", { phone: s.ama.phone, pin: s.ama.pin, loginAs: "parent" })).status).toBe(403);
  expect((await shared.ok("GET", "/api/parent/students")).students.map((x: { id: string }) => x.id)).toEqual([other.id]);
  await parentLogin(both.phone, both.pin);
});

test("platform admin resets an owner's password and a two-school parent's PIN, in the browser", async ({ page }) => {
  const [s, t] = await Promise.all([makeSchool("recover"), makeSchool("recover2")]);
  const kid = await addPupil(s.owner, s.classA, "Twoschool");
  await addPupil(t.owner, t.classA, "Sibling", kid.phone);
  for (const who of [s, t]) expect((await who.owner.call("POST", "/api/super-admin/reset-parent-pin", { phone: kid.phone })).status).toBe(403);
  expect((await s.owner.call("POST", `/api/super-admin/schools/${s.schoolId}/reset-owner-password`)).status).toBe(403);
  expect((await s.owner.call("POST", `/api/students/${kid.id}/reset-pin`)).status).toBe(409);

  const boss = await superAdmin();
  await uiLogin(page, { email: boss.email });
  await page.goto("/super-admin/schools");
  await page.getByPlaceholder(/Search by name/).fill(s.name);
  const row = page.getByRole("row").filter({ hasText: s.name });
  await expect(row).toHaveCount(1);
  await row.getByTitle("Reset owner password").click();
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByText(s.ownerEmail).last()).toBeVisible();
  const password = (await page.locator("p.font-mono").last().textContent())!;
  await page.screenshot({ path: `${SHOTS}/owner-password.png`, animations: "disabled" });
  await page.getByRole("button", { name: "Done" }).click();
  await staffLogin(s.ownerEmail, password);
  expect((await (await api()).call("POST", "/api/auth/login", { email: s.ownerEmail, password: PASSWORD, loginAs: "staff" })).status).toBe(401);

  await page.getByRole("button", { name: /Reset a parent/ }).click();
  await page.getByLabel(/phone number/).fill(`+233 ${kid.phone.slice(1)}`);
  await page.getByRole("button", { name: "Reset PIN" }).click();
  await expect(page.getByText(/Twoschool Qabot/)).toBeVisible();
  const pin = (await page.locator("p.font-mono").textContent())!;
  const p = await parentLogin(kid.phone, pin);
  expect((await p.ok("GET", "/api/parent/students")).students).toHaveLength(2);
});

test("lists and totals go past 1,000 rows", async () => {
  const s = await makeSchool("big");
  await endPlan(s, -30, "enterprise");
  await sql("insert into students(school_id,class_id,first_name,last_name,admission_number,parent_primary_phone,enrollment_date) select $1,$2,'Big','Qabot','B'||n,'0209900002',current_date from generate_series(1,1100) n", [s.schoolId, s.classA]);
  await sql("insert into expenses(school_id,category,amount,date,description) select $1,'supplies',1,current_date,'x' from generate_series(1,1100)", [s.schoolId]);
  await sql("insert into assessments(class_id,subject_id,term_id,name,type,max_score) select $1,$2,$3,'a'||n,'test',10 from generate_series(1,1100) n", [s.classA, s.maths, s.term]);
  await sql("insert into attendance_records(student_id,class_id,date,status) select id,class_id,current_date,'present' from students where school_id=$1 and class_id is not null", [s.schoolId]);
  expect((await s.owner.ok("GET", "/api/students")).data).toHaveLength(1103);
  expect((await s.owner.ok("GET", "/api/academics/assessments")).data).toHaveLength(1100);
  expect((await s.owner.ok("GET", "/api/reports/enrollment")).data.summary.total_students).toBe(1103);
  expect((await s.owner.ok("GET", "/api/accounting")).data.expenses.total).toBe(1100);
  expect((await s.owner.ok("GET", "/api/expenses")).summary.total_expenses).toBe(1100);
  expect((await s.owner.ok("GET", "/api/dashboard/stats")).data.attendance.today.total).toBe(1103);
  const today = new Date().toISOString().slice(0, 10);
  expect((await s.owner.ok("GET", `/api/attendance?date=${today}&all=1`)).data).toHaveLength(1103);
  expect((await s.owner.ok("POST", "/api/messaging/send", { audience: "all", message: "hi" })).recipients.length).toBe(4);
});

test("signing out leaves the person's other devices signed in", async () => {
  const s = await makeSchool("devices");
  const [phone, laptop] = [await staffLogin(s.admin.email), await staffLogin(s.admin.email)];
  await phone.ok("POST", "/api/auth/logout");
  expect((await phone.call("GET", "/api/schools/me")).status).toBe(401);
  expect((await laptop.call("GET", "/api/schools/me")).status).toBe(200);
});

test("a missed exam counts as 0, but only once classmates have marks; a mark can be cleared", async ({ page }) => {
  const s = await makeSchool("marks");
  const [ca, ex] = [await exam(s, "Classwork", "test"), await exam(s, "Final", "exam")];
  const save = (id: string, scores: unknown[]) => s.teacher.ok("POST", "/api/academics/scores", { assessment_id: id, scores });
  const cards = async () => (await s.owner.ok("POST", "/api/academics/report-cards", { class_id: s.classA, term_id: s.term })).data;
  await save(ca, [{ student_id: s.ama.id, score: 90 }, { student_id: s.kofi.id, score: 60 }]);
  expect(Number(card(await cards(), s.ama.id).average_score)).toBe(90);
  await save(ex, [{ student_id: s.kofi.id, score: 60 }]);
  let rows = await cards();
  expect(Number(card(rows, s.ama.id).average_score)).toBe(27); // 90 × 30%
  expect(JSON.stringify(card(rows, s.ama.id))).toContain("Missed exam");
  expect(Number(card(rows, s.kofi.id).average_score)).toBe(60);

  // Kofi's exam mark was typed in by mistake: empty the box and save.
  await uiLogin(page, { email: s.teacher.email });
  await page.goto("/teacher/assessments");
  await page.getByText("Final").locator("xpath=ancestor::*[.//button][1]").getByRole("button", { name: /Enter Scores/ }).click();
  const box = page.getByText("Kofi Qabot").locator("xpath=..").getByRole("spinbutton");
  await expect(box).toHaveValue("60");
  await box.fill("");
  await page.getByRole("button", { name: "Save Scores" }).click();
  await expect(page.getByText(/cleared 1/)).toBeVisible();
  expect(await sql("select 1 from assessment_scores where assessment_id=$1", [ex])).toHaveLength(0);
  rows = await cards();
  expect(Number(card(rows, s.ama.id).average_score)).toBe(90);
});

test("deleting a class or school keeps marks and payments unless it is done on purpose", async () => {
  const s = await makeSchool("delete");
  const id = await exam(s, "Keep", "test");
  await s.owner.ok("POST", "/api/academics/scores", { assessment_id: id, scores: [{ student_id: s.ama.id, score: 5 }] });
  await sql("update students set class_id=null where school_id=$1", [s.schoolId]);
  expect((await s.owner.call("DELETE", `/api/classes/${s.classA}`)).status).toBe(409);
  const empty = (await s.owner.ok("POST", "/api/classes", { name: "Empty" })).data.id;
  await s.owner.ok("DELETE", `/api/classes/${empty}`);

  await s.owner.ok("POST", "/api/fees/payments", { student_id: s.ama.id, amount_paid: 10, payment_method: "cash" });
  await expect(sql("delete from students where id=$1", [s.ama.id])).rejects.toThrow(/fee_payments/);
  const boss = await superAdmin();
  const refused = await boss.call("DELETE", "/api/super-admin/schools", { id: s.schoolId });
  expect([refused.status, refused.body.code]).toEqual([409, "confirm_name"]);
  expect((await boss.call("DELETE", "/api/super-admin/schools", { id: s.schoolId, confirm_name: "wrong" })).status).toBe(409);
  expect(await sql("select 1 from fee_payments where student_id=$1", [s.ama.id])).toHaveLength(1);
  await boss.ok("DELETE", "/api/super-admin/schools", { id: s.schoolId, confirm_name: s.name });
  expect(await sql("select 1 from schools where id=$1", [s.schoolId])).toHaveLength(0);
  expect(await sql("select 1 from auth.users where email=$1", [s.ownerEmail])).toHaveLength(0);
});

test("switching term is all or nothing, and only within the school", async () => {
  const [s, t] = await Promise.all([makeSchool("term"), makeSchool("term2")]);
  const current = () => sql<{ id: string }>("select t.id from terms t join academic_years y on y.id=t.academic_year_id where y.school_id=$1 and t.is_current", [s.schoolId]);
  await expect(sql("select set_current_term($1,$2)", [s.schoolId, t.term])).rejects.toThrow(/Term not found/);
  expect((await current()).map((r) => r.id)).toEqual([s.term]);
  const [{ id: year }] = await sql<{ id: string }>("select id from academic_years where school_id=$1 and is_current", [s.schoolId]);
  const made = (await s.owner.ok("POST", "/api/terms", { academic_year_id: year, name: "Extra", start_date: "2027-05-01", end_date: "2027-07-01", is_current: true })).data;
  expect((await current()).map((r) => r.id)).toEqual([made.id]);
});

test("browser: refund, void and remove a fee; the early-payment discount goes with the refund", async ({ page }) => {
  const s = await makeSchool("refund");
  await bill(s, s.ama, "QA Tuition", 1000);
  const wrong = await bill(s, s.ama, "Wrong Fee", 77, "other");
  await s.owner.ok("POST", "/api/fees/payments", { student_id: s.ama.id, amount_paid: 1077, payment_method: "cash" });
  // The discount line as the app writes it when a bill is cleared early.
  const [{ id: early }] = await sql<{ id: string }>("insert into fee_structures(school_id,name,category,amount,frequency,is_active) values($1,'Early Payment Discount','tuition',0,'termly',false) returning id", [s.schoolId]);
  await sql("insert into fee_assignments(student_id,fee_structure_id,term_id,amount_after_discount) values($1,$2,$3,-50)", [s.ama.id, early, s.term]);
  await s.owner.ok("POST", "/api/fees/payments", { student_id: s.ama.id, amount_paid: 5, payment_method: "cash", status: "pending" });

  await uiLogin(page, { email: s.accountant.email });
  await page.goto("/dashboard/fees");
  await page.getByRole("button", { name: "Payment Ledger" }).click();
  await page.getByRole("button", { name: "Void" }).click();
  await page.getByRole("button", { name: "Void payment" }).click();
  await expect(page.getByText("Payment voided")).toBeVisible();
  await page.getByRole("button", { name: "Refund" }).click();
  await page.screenshot({ path: `${SHOTS}/refund.png`, animations: "disabled" });
  await page.getByLabel(/Reason/).fill("Left the school");
  await page.getByRole("button", { name: "Mark as refunded" }).click();
  await expect(page.getByText(/Early payment discount of .*50.* taken back/)).toBeVisible();
  await expect(page.getByText(/Refunded .* by Qa accountant: Left the school/)).toBeVisible();
  expect(await owed(s, s.ama.id)).toBe(1077);

  await page.getByRole("button", { name: "Student Fees" }).click();
  await page.getByRole("row", { name: /Ama/ }).getByRole("button", { name: "View fees" }).click();
  await page.getByRole("button", { name: "Remove Wrong Fee" }).click();
  await page.screenshot({ path: `${SHOTS}/remove-fee.png`, animations: "disabled" });
  await page.getByRole("button", { name: "Yes, remove" }).click();
  await expect(page.getByText("Fee removed")).toBeVisible();
  expect(await owed(s, s.ama.id)).toBe(1000);
  expect(await sql("select 1 from fee_assignments where id=$1", [wrong])).toHaveLength(0);

  // Not while money is on it, and not by a teacher or another school.
  const line = await bill(s, s.kofi, "Paid Fee", 20, "other");
  await s.owner.ok("POST", "/api/fees/payments", { student_id: s.kofi.id, amount_paid: 20, payment_method: "cash", fee_assignment_id: line });
  expect((await s.accountant.call("DELETE", `/api/fees/assignments/${line}`)).status).toBe(409);
  expect((await s.teacher.call("DELETE", `/api/fees/assignments/${line}`)).status).toBe(403);
  const other = await makeSchool("refund2");
  expect((await other.owner.call("DELETE", `/api/fees/assignments/${line}`)).status).toBe(404);
});

test("a child cannot be put on the same bus or meal plan twice, even in parallel", async () => {
  const s = await makeSchool("bus");
  const route = (await s.owner.ok("POST", "/api/bus/routes", { name: "R1", zones: [{ zone_name: "Z", fee: 100 }] })).data.id;
  const plan = (await s.owner.ok("POST", "/api/feeding/plans", { name: "Lunch", daily_rate: 10 })).data.id;
  const today = new Date().toISOString().slice(0, 10);
  const bus = () => s.owner.call("POST", "/api/bus/subscriptions", { student_id: s.ama.id, bus_route_id: route, start_date: today, zone_name: "Z", fee_amount: 100 });
  const meal = (start = today, end?: string) => s.owner.call("POST", "/api/feeding/subscriptions", { student_id: s.ama.id, feeding_plan_id: plan, start_date: start, end_date: end, days_per_week: 5 });
  for (const add of [bus, () => meal()]) {
    const r = await Promise.all(Array.from({ length: 4 }, add));
    expect(r.map((x) => x.status).sort(), JSON.stringify(r.map((x) => x.body.error))).toEqual([201, 409, 409, 409]);
  }
  expect((await meal("2020-01-01", "2020-03-01")).status, "past dates do not clash").toBe(201);
  const back = (await s.owner.ok("POST", "/api/bus/routes", { name: "R2", zones: [{ zone_name: "Z", fee: 100 }] })).data.id;
  const second = await s.owner.call("POST", "/api/bus/subscriptions", { student_id: s.ama.id, bus_route_id: back, start_date: today });
  expect(second.status, "a round trip on another route is a second bus").toBe(409);

  // Cancelling one service takes only its own charge off the bill.
  const [{ id }] = await sql<{ id: string }>("select id from bus_subscriptions where student_id=$1", [s.ama.id]);
  const before = await owed(s, s.ama.id);
  await s.owner.ok("DELETE", `/api/bus/subscriptions/${id}`);
  expect(await owed(s, s.ama.id)).toBe(before - 100);
});

test("MoMo statement: failed and reversed rows are left out; a split is saved whole or not at all", async () => {
  const head = ["Date", "Amount", "From Name", "Transaction ID", "Type", "Status"];
  const rows = [head, ["2026-12-01", "100", "A", "T1", "Payment", "Successful"], ["2026-12-01", "100", "B", "T2", "Payment", "Failed"], ["2026-12-01", "100", "C", "T3", "Payment", "Successful"], ["2026-12-02", "100", "C", "T3", "Reversal", "Successful"]];
  const { headerRow, columns } = guessCsvColumns(rows);
  expect(columns.status).toBe(5);
  expect(parseMomoCsv(rows, headerRow, columns).rows.map((r) => r.transaction_id)).toEqual(["T1"]);
  const sms = parseMomoSms("Payment of GHS 50.00 from AMA 0244123456 has been reversed. Transaction ID: 52018377461.");
  expect(sms.rows).toHaveLength(0);

  const s = await makeSchool("momo");
  const send = (second: number) => s.accountant.call("POST", "/api/fees/momo-import", { items: [{ row: 1, transaction_id: `55${Date.now()}`, date: "2026-12-01", network: "momomtn", reference: "fees", amount: 10 + second, allocations: [{ student_id: s.ama.id, amount: 10 }, { student_id: s.kofi.id, amount: second }] }] });
  await sql(`create or replace function qa_bot_refuse() returns trigger language plpgsql as $$ begin
    if new.amount_paid = 13.13 then raise exception 'qa refuses'; end if; return new; end $$`);
  await sql("drop trigger if exists qa_bot_refuse on fee_payments");
  await sql("create trigger qa_bot_refuse before insert on fee_payments for each row execute function qa_bot_refuse()");
  try {
    await send(13.13);
    expect(await sql("select 1 from fee_payments p join students k on k.id=p.student_id where k.school_id=$1", [s.schoolId])).toHaveLength(0);
  } finally { await sql("drop trigger qa_bot_refuse on fee_payments"); await sql("drop function qa_bot_refuse()"); }
  await send(20);
  expect(await sql("select 1 from fee_payments p join students k on k.id=p.student_id where k.school_id=$1", [s.schoolId])).toHaveLength(2);
});

test("browser: a parent replaces the PIN the school gave them", async ({ browser }) => {
  const s = await makeSchool("pin");
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const phone = await parentLogin(s.ama.phone, s.ama.pin);
  for (const bad of ["123456", "111111", s.ama.phone.slice(-6), "12345", s.ama.pin]) {
    expect((await phone.call("POST", "/api/parent/pin", { current_pin: s.ama.pin, new_pin: bad })).status, bad).toBe(400);
  }
  expect((await phone.call("POST", "/api/parent/pin", { current_pin: "000001", new_pin: "482913" })).status).toBe(400);

  await uiLogin(page, s.ama);
  await page.getByText("Choose your own PIN").click();
  await page.getByLabel("Current PIN").fill(s.ama.pin);
  await page.getByLabel("New PIN (6 digits)").fill("482913");
  await page.getByLabel("New PIN again").fill("482913");
  await page.locator("#change-pin").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/change-pin.png` });
  await page.getByRole("button", { name: "Change PIN" }).click();
  await expect(page.getByText(/PIN changed/)).toBeVisible();
  await page.goto("/parent/fees");
  await expect(page).toHaveURL(/\/parent\/fees/); // still signed in here
  await expect(page.getByText("Choose your own PIN")).toHaveCount(0);
  expect((await phone.call("GET", "/api/parent/students")).status, "other devices are signed out").toBe(401);
  expect((await (await api()).call("POST", "/api/auth/login", { phone: s.ama.phone, pin: s.ama.pin, loginAs: "parent" })).status).toBe(401);
  await parentLogin(s.ama.phone, "482913");
});

test("admission numbers: many pupils at once all differ, and two schools may use the same one", async () => {
  const [s, t] = await Promise.all([makeSchool("adm"), makeSchool("adm2")]);
  await Promise.all(Array.from({ length: 12 }, (_, i) => addPupil(s.owner, s.classA, `Race${i}`)));
  const rows = await sql<{ n: string }>("select admission_number n from students where school_id=$1", [s.schoolId]);
  expect(new Set(rows.map((r) => r.n)).size).toBe(15);
  const typed = (who: Api) => who.call("POST", "/api/students", { first_name: "Typed", last_name: "Qabot", parent_primary_phone: qaPhone(), admission_number: "001" });
  expect((await typed(s.owner)).status).toBe(201);
  expect((await typed(t.owner)).status).toBe(201);
  expect((await typed(s.owner)).status).toBe(409);
});

test("one number typed three ways is one family", async () => {
  const s = await makeSchool("phones");
  const local = qaPhone();
  const first = await addPupil(s.owner, s.classA, "One", local);
  await addPupil(s.owner, s.classA, "Two", `+233 ${local.slice(1, 3)} ${local.slice(3)}`);
  await addPupil(s.owner, s.classA, "Three", `233${local.slice(1)}`);
  // Older rows may have no link to the login, only the number.
  await sql("update students set parent_user_id=null where school_id=$1 and first_name='Two'", [s.schoolId]);
  const p = await parentLogin(local, first.pin);
  const { students } = await p.ok("GET", "/api/parent/students");
  expect(students).toHaveLength(3);
  for (const k of students) expect((await p.call("GET", `/api/parent/fees?studentId=${k.id}`)).status).toBe(200);
});

test("teachers see who their colleagues are, not their phone or email", async () => {
  const s = await makeSchool("staff");
  for (const who of [s.teacher, s.accountant]) {
    const { data } = await who.ok("GET", "/api/teachers");
    expect(data.length).toBeGreaterThan(2);
    expect(JSON.stringify(data)).not.toMatch(/"(phone|email|user_id|salary)"|@example/);
  }
  expect(JSON.stringify((await s.owner.ok("GET", "/api/teachers")).data)).toContain(s.teacher.email);
});

test("score sheet rows are matched here, and only when they fit one pupil", () => {
  const p = (id: string, first_name: string, last_name: string, admission_number: string | null = null) => ({ id, first_name, last_name, admission_number });
  const roster = [p("1", "Ama", "Mensah", "QA-2026-0001"), p("2", "Kwame", "Boateng"), p("3", "Kofi", "Owusu"), p("4", "Kofi Yaw", "Owusu"), p("5", "Esi", "Addo")];
  const r = matchSheet([
    { name: "MENSAH AMA", score: 50 }, { name: "Kwame Boatang", score: 200 }, { name: "Kofi Owusu", score: "70" },
    { name: "Yaw Owusu", score: 1 }, { name: "Kofi", score: 9 }, { name: "Esi Addo", score: 5 }, { name: "Addo Esi", score: 6 }, { admission_number: "qa 2026 9999", score: 3 },
  ], roster, 100);
  expect(Object.fromEntries(r.scores.map((x) => [x.student_id, x.score]))).toEqual({ 1: 50, 2: null, 3: 70, 4: 1 });
  expect(r.unmatched).toEqual(["Kofi", "qa 2026 9999", "Esi Addo", "Addo Esi"]);
});
