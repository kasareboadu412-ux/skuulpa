import { expect, test } from "@playwright/test";
import { addPupil, makeSchool, parentLogin, sql, uid, uiLogin, type Pupil, type School } from "../lib/fixtures";

// Owner: .claude/agents/finance-flow-agent.md
let s: School;
test.beforeAll(async () => { s = await makeSchool("finance"); });

const structure = async (name: string, amount: number, extra = {}) =>
  (await s.accountant.ok("POST", "/api/fees/structures", { name, category: "tuition", amount, frequency: "termly", ...extra })).data.id as string;
const assign = async (student: Pupil, fee: string) =>
  (await s.accountant.ok("POST", "/api/fees/assignments", { student_id: student.id, fee_structure_id: fee, term_id: s.term })).data.id as string;
const pay = (student: Pupil, amount_paid: unknown, extra = {}) =>
  s.accountant.call("POST", "/api/fees/payments", { student_id: student.id, amount_paid, payment_method: "cash", ...extra });
const ledger = async (student: Pupil) => (await s.accountant.ok("GET", `/api/fees/student-ledger/${student.id}`)).data.summary;

test("browser journey: bursar creates a fee, bills a class, takes a part payment; parent sees the balance", async ({ browser }) => {
  test.setTimeout(120_000);
  const j = await makeSchool("fees-ui");
  const page = await (await browser.newContext()).newPage();
  await uiLogin(page, { email: j.accountant.email });
  await page.getByRole("button", { name: "Add Fee Structure" }).click();
  await page.getByLabel("Fee Name").fill("QA Tuition");
  await page.getByLabel("Amount (GH₵)").fill("1000.50");
  await page.getByRole("button", { name: /^(Save|Create|Add)/ }).last().click();
  await expect(page.getByText("Fee structure created")).toBeVisible();

  await page.getByRole("button", { name: "Assign", exact: true }).click();
  const choose = async (label: string, option: RegExp | string) => { await page.getByLabel(label).click(); await page.getByRole("option", { name: option }).first().click(); };
  await choose("Class", "QA Class 1");
  await choose("Term", /current|1st Term|2nd Term|3rd Term/);
  await choose("Fee Structure", /QA Tuition/);
  await page.getByRole("button", { name: /Assign/ }).last().click();
  await expect(page.getByText("Assigned to 2 student(s)")).toBeVisible();

  await page.getByRole("button", { name: "Record Payment" }).first().click();
  await page.getByLabel("Search Student").fill("Ama");
  await page.getByRole("button", { name: /Ama Qabot/ }).click();
  await page.getByLabel("Amount (GH₵)").fill("400.25");
  // Impatient double click must not take the money twice.
  await page.getByRole("button", { name: /Record/ }).last().dblclick();
  await expect(page.getByText(/Payment recorded/).first()).toBeVisible();
  expect(await sql("select 1 from fee_payments where student_id=$1", [j.ama.id])).toHaveLength(1);

  const parent = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await uiLogin(parent, j.ama);
  await parent.goto("/parent/fees");
  await expect(parent.getByText(/600\.25/).first()).toBeVisible();
});

test("part, then full payment: ledger, staff list and parent agree to the pesewa", async () => {
  const kid = await addPupil(s.owner, s.classA, "Penny");
  await assign(kid, await structure("Rounding", 100.1));
  for (const amt of [33.37, 33.37, 33.36]) expect((await pay(kid, amt)).status).toBe(201);
  expect(await ledger(kid)).toMatchObject({ total_charged: 100.1, total_paid: 100.1, outstanding_balance: 0 });
  const list = await s.accountant.ok("GET", `/api/fees/assignments?student_id=${kid.id}`);
  expect(list.paid_by_student[kid.id]).toBe(100.1);
  const p = await parentLogin(kid.phone, kid.pin);
  const { summary } = await p.ok("GET", `/api/parent/fees?studentId=${kid.id}`);
  expect(summary.balance).toBe(0);
});

test("invalid payment amounts are refused and nothing is stored", async () => {
  const kid = await addPupil(s.owner, s.classA, "Neg");
  await assign(kid, await structure("Inval", 50));
  for (const amount of [0, -5, "-5", "NaN", "abc", 0.004, 1e12, null]) {
    expect((await pay(kid, amount)).status, String(amount)).toBe(400);
  }
  expect(await sql("select 1 from fee_payments where student_id=$1", [kid.id])).toHaveLength(0);
});

test("negative fees and expenses are refused", async () => {
  for (const amount of [-100, "NaN", "abc"]) {
    expect((await s.accountant.call("POST", "/api/fees/structures", { name: "Neg", category: "other", amount })).status, `fee ${amount}`).toBe(400);
    expect((await s.accountant.call("POST", "/api/expenses", { category: "other", amount })).status, `expense ${amount}`).toBe(400);
  }
  const id = await structure("Edit", 10);
  expect((await s.accountant.call("PATCH", `/api/fees/structures/${id}`, { amount: -1 })).status).toBe(400);
});

test("a resent payment (same idempotency key) is recorded once, even in parallel", async () => {
  const kid = await addPupil(s.owner, s.classA, "Twice");
  await assign(kid, await structure("Once", 500));
  const key = `qa-${uid()}`;
  const all = await Promise.all(Array.from({ length: 5 }, () => pay(kid, 500, { idempotency_key: key })));
  expect(all.every((r) => r.status < 300), JSON.stringify(all.map((r) => r.status))).toBe(true);
  expect(new Set(all.map((r) => r.body.data.receipt_number)).size).toBe(1);
  expect((await ledger(kid)).total_paid).toBe(500);
});

test("a MoMo payment typed by hand is not counted again when the statement is imported", async () => {
  const kid = await addPupil(s.owner, s.classA, "Momo");
  await assign(kid, await structure("MomoFee", 500));
  const id = `77${Date.now()}`;
  expect((await pay(kid, 500, { payment_method: "momomtn", momo_reference: id })).status).toBe(201);
  const r = await s.accountant.call("POST", "/api/fees/momo-import", { items: [{ row: 1, transaction_id: id, date: "2026-12-01", network: "momomtn", reference: "fees", amount: 500, allocations: [{ student_id: kid.id, amount: 500 }] }] });
  expect(r.status).toBeLessThan(500);
  expect((await ledger(kid)).total_paid).toBe(500);
});

test("same fee twice for one child and term is not double billed", async () => {
  const fee = await structure("Dup", 70);
  const kid = await addPupil(s.owner, s.classB, "Dup");
  await assign(kid, fee);
  await s.accountant.call("POST", "/api/fees/assignments", { student_id: kid.id, fee_structure_id: fee, term_id: s.term });
  await s.accountant.call("POST", "/api/fees/assignments", { bulk: true, class_id: s.classB, fee_structure_id: fee, term_id: s.term });
  expect((await ledger(kid)).total_charged).toBe(70);
});

test("a payment cannot be attached to another child's fee", async () => {
  const one = await addPupil(s.owner, s.classA, "Mine"), two = await addPupil(s.owner, s.classA, "Theirs");
  const theirs = await assign(two, await structure("Cross", 20));
  expect((await pay(one, 20, { fee_assignment_id: theirs })).status).toBe(400);
});

test("refund restores the balance; pending money does not count", async () => {
  const kid = await addPupil(s.owner, s.classA, "Refund");
  await assign(kid, await structure("Ref", 200));
  // New pupils are billed the class's other fees too, so settle the whole bill.
  const bill = (await ledger(kid)).outstanding_balance;
  const { body } = await pay(kid, bill);
  expect((await ledger(kid)).outstanding_balance).toBe(0);
  await s.accountant.ok("PATCH", `/api/fees/payments/${body.data.id}`, { status: "refunded" });
  await pay(kid, 50, { status: "pending" });
  expect(await ledger(kid)).toMatchObject({ outstanding_balance: bill, pending_payments: 50 });
});

test("a one-time fee can be created from the form", async ({ page }) => {
  await uiLogin(page, { email: s.accountant.email });
  await page.getByRole("button", { name: "Add Fee Structure" }).click();
  await page.getByLabel("Fee Name").fill("Uniform");
  await page.getByLabel("Amount (GH₵)").fill("80");
  await page.getByLabel("Frequency").click();
  await page.getByRole("option", { name: "One-time" }).click();
  await page.getByRole("button", { name: /^(Save|Create|Add)/ }).last().click();
  await expect(page.getByText("Fee structure created")).toBeVisible();
});

test("payroll: same month posts once even when run in parallel; no negative pay", async () => {
  const j = await makeSchool("payroll");
  const cfg = (extra = {}) => ({ teacher_id: j.teacher.id, teacher_name: "Qa teacher", basic_salary: 5000, transport_allowance: 0, housing_allowance: 0, medical_allowance: 0, responsibility_allowance: 0, other_allowance: 0, custom_deductions: [], ...extra });
  await j.accountant.ok("PUT", "/api/payroll", { configs: [cfg()] });
  const runs = await Promise.all(Array.from({ length: 4 }, () => j.accountant.call("POST", "/api/payroll", { period: "November 2026", month: "2026-11" })));
  expect(runs.filter((r) => r.status === 201), JSON.stringify(runs.map((r) => r.status))).toHaveLength(1);
  const rows = await sql<{ amount: string }>("select amount from expenses where school_id=$1 and category='salary' order by amount desc", [j.schoolId]);
  // Net pay, then PAYE 779.75 + staff SSNIT 275 + the school's own SSNIT 650: 5,650 in all.
  expect(rows.map((r) => Number(r.amount))).toEqual([3945.25, 1704.75]);
  expect((await j.accountant.call("PUT", "/api/payroll", {})).status, "an empty save must not wipe profiles").toBe(400);
  await j.accountant.ok("PUT", "/api/payroll", { configs: [cfg({ basic_salary: 1000, custom_deductions: [{ name: "Loan", type: "fixed", value: 1500 }] })] });
  expect((await j.accountant.call("POST", "/api/payroll", { period: "December 2026", month: "2026-12" })).status).toBe(400);
});
