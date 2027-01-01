import { expect, test } from "@playwright/test";
import { addPupil, api, makeSchool, parentLogin, qaEmail, qaPhone, sql, uiLogin, type School } from "../lib/fixtures";

// Owner: .claude/agents/academic-flow-agent.md
let s: School;
test.beforeAll(async () => { s = await makeSchool("academic"); });

const assessment = async (name: string, type: string, max: number, subject: string) =>
  (await s.teacher.ok("POST", "/api/academics/assessments", { class_id: s.classA, subject_id: subject, term_id: s.term, name, type, max_score: max, date: "2026-12-01" })).data.id as string;

test("browser journey: enrol → attendance → scores → report card → parent sees it", async ({ browser }) => {
  test.setTimeout(120_000);
  const j = await makeSchool("journey");
  const phone = qaPhone();

  // Owner enrols a pupil and adds a teacher through the forms.
  const owner = await (await browser.newContext()).newPage();
  await uiLogin(owner, { email: j.ownerEmail });
  await owner.goto("/dashboard/students");
  await owner.getByRole("button", { name: "Add Student" }).first().click();
  await owner.getByLabel("First Name *").fill("Abena");
  await owner.getByLabel("Last Name *").fill("Journey");
  await owner.getByLabel("Class", { exact: true }).click();
  await owner.getByRole("option", { name: "QA Class 1" }).click();
  await owner.getByLabel("Parent Primary Phone *").fill(phone);
  const created = owner.waitForResponse((r) => r.url().endsWith("/api/students") && r.request().method() === "POST");
  await owner.getByRole("button", { name: /^(Save|Add|Create)/ }).last().click();
  const { parent_login } = await (await created).json();
  await expect(owner.getByRole("cell", { name: "Abena Journey" })).toBeVisible();

  await owner.goto("/dashboard/teachers");
  await owner.getByRole("button", { name: "Add Teacher" }).click();
  const dialog = owner.getByRole("dialog");
  const field = (label: string) => dialog.locator("div").filter({ has: owner.getByText(label, { exact: true }) }).last().locator("input");
  const email = qaEmail("ui-teacher");
  await field("First Name").fill("Uiteach");
  await field("Last Name").fill("Er");
  await field("Phone").fill(qaPhone());
  await field("Email").fill(email);
  await dialog.getByRole("button", { name: "Add Teacher" }).click();
  await expect(owner.getByText("Temporary password", { exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Done" }).click();
  await expect(owner.getByRole("cell", { name: email })).toBeVisible();

  // Class teacher marks the register, including an excused pupil.
  const teacher = await (await browser.newContext()).newPage();
  await uiLogin(teacher, { email: j.teacher.email });
  await teacher.goto("/teacher/attendance");
  const row = (name: string) => teacher.locator("div.rounded-md.border").filter({ hasText: name });
  await row("Kofi").getByRole("button", { name: "Absent" }).click();
  await row("Abena").getByRole("button", { name: "Excused" }).click();
  await teacher.getByRole("button", { name: "Save Attendance" }).click();
  await expect(teacher.getByText(/Attendance saved \(3 students\)/)).toBeVisible();
  await teacher.reload();
  await expect(teacher.getByText("Excused", { exact: true }).first().locator("..")).toContainText("1");

  // …creates an assessment and enters scores.
  await teacher.goto("/teacher/assessments");
  await teacher.getByRole("button", { name: "New Assessment" }).click();
  await teacher.getByPlaceholder("e.g. Midterm Exam").fill("QA Exam");
  const pick = async (label: string, option: string) => {
    await teacher.locator("div.space-y-2").filter({ has: teacher.getByText(label, { exact: true }) }).last().getByRole("combobox").click();
    await teacher.getByRole("option", { name: option, exact: true }).click();
  };
  await pick("Type", "Exam");
  await pick("Class", "QA Class 1");
  await pick("Subject", "Mathematics");
  await teacher.locator("div.space-y-2").filter({ has: teacher.getByText("Max Score", { exact: true }) }).last().locator("input").fill("50");
  await teacher.getByRole("button", { name: /^Create/ }).last().click();
  await expect(teacher.getByText("Assessment created")).toBeVisible();
  await teacher.getByRole("button", { name: /Enter Scores/ }).click();
  const inputs = teacher.locator("input[type=number]");
  await expect(inputs).toHaveCount(3);
  for (let i = 0; i < 3; i++) await inputs.nth(i).fill("40");
  await teacher.getByRole("button", { name: /Save .*Scores|Save Scores/ }).click();
  await expect(teacher.getByText("Saved 3 scores")).toBeVisible();

  // Owner generates report cards; the parent opens theirs.
  await owner.goto("/dashboard/academics");
  await owner.getByRole("tab", { name: "Report Cards" }).click();
  await owner.getByRole("combobox").first().click();
  await owner.getByRole("option", { name: "QA Class 1" }).click();
  if (!(await owner.getByRole("combobox").nth(1).innerText()).includes("current")) {
    await owner.getByRole("combobox").nth(1).click();
    await owner.getByRole("option", { name: /current/ }).click();
  }
  await owner.getByRole("button", { name: /Generate/ }).click();
  await expect(owner.getByText("Generated 3 report card(s)")).toBeVisible();

  const parent = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await uiLogin(parent, { phone, pin: parent_login.pin });
  await parent.goto("/parent/results");
  await expect(parent.getByText("Mathematics").first()).toBeVisible();
  await expect(parent.getByText(/80(\.0+)?%/).first()).toBeVisible();
});

test("report card maths: 30/70 weighting, averages, shared positions", async () => {
  const [ca, exam, eng] = [await assessment("CA", "test", 20, s.maths), await assessment("Exam", "exam", 100, s.maths), await assessment("Eng", "exam", 50, s.english)];
  const save = (id: string, ama: number, kofi: number) => s.teacher.ok("POST", "/api/academics/scores", { assessment_id: id, scores: [{ student_id: s.ama.id, score: ama }, { student_id: s.kofi.id, score: kofi }] });
  await save(ca, 15, 10); await save(exam, 80, 60); await save(eng, 25, 40);
  const { data } = await s.owner.ok("POST", "/api/academics/report-cards", { class_id: s.classA, term_id: s.term });
  const card = (id: string) => data.find((c: { student_id: string }) => c.student_id === id);
  // Ama: maths 75%*.3 + 80%*.7 = 78.5, English 50 → 64.25. Kofi: 50*.3+60*.7 = 57, 80 → 68.5.
  expect(Number(card(s.ama.id).average_score)).toBe(64.25);
  expect(Number(card(s.kofi.id).average_score)).toBe(68.5);
  expect([card(s.kofi.id).overall_position, card(s.ama.id).overall_position]).toEqual([1, 2]);
  const p = await parentLogin(s.ama.phone, s.ama.pin);
  const res = await p.ok("GET", `/api/parent/results?studentId=${s.ama.id}`);
  expect(Number(res.reportCards[0].average_score)).toBe(64.25);
});

test("bad scores are rejected", async () => {
  const id = await assessment("Bounds", "quiz", 10, s.english);
  for (const score of [-1, 11, "abc", "NaN"]) {
    expect((await s.teacher.call("POST", "/api/academics/scores", { assessment_id: id, student_id: s.ama.id, score })).status, String(score)).toBe(400);
  }
});

test("teachers can only work on classes they teach", async () => {
  const other = (await s.owner.ok("POST", "/api/academics/assessments", { class_id: s.classB, subject_id: s.maths, term_id: s.term, name: "B", type: "test", max_score: 10 })).data.id;
  for (const [path, body] of [
    ["attendance", { class_id: s.classB, date: "2026-12-02", records: [] }],
    ["academics/assessments", { class_id: s.classB, name: "x", type: "test", max_score: 10 }],
    ["academics/scores", { assessment_id: other, scores: [{ student_id: s.esi.id, score: 1 }] }],
    ["academics/scores", { assessment_id: other, student_id: s.esi.id, score: 1 }],
    ["academics/report-cards", { class_id: s.classB, term_id: s.term }],
    ["academics/schemes", { class_id: s.classB, title: "x" }],
    ["homework", { class_id: s.classB, title: "x" }],
    ["behavior", { student_id: s.esi.id, type: "star", description: "x" }],
  ] as const) {
    expect((await s.teacher.call("POST", `/api/${path}`, body)).status, path).toBe(403);
  }
});

test("attendance: re-marking a day corrects it instead of duplicating", async () => {
  const mark = (status: string) => s.teacher.ok("POST", "/api/attendance", { class_id: s.classA, date: "2026-12-03", records: [{ student_id: s.ama.id, status }] });
  await mark("absent"); await mark("present");
  const rows = await sql<{ status: string }>("select status from attendance_records where student_id=$1 and date='2026-12-03'", [s.ama.id]);
  expect(rows).toEqual([{ status: "present" }]);
});

test("attendance cannot be taken for a future date", async () => {
  const d = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  expect((await s.teacher.call("POST", "/api/attendance", { class_id: s.classA, date: d, records: [] })).status).toBe(400);
});

test("regenerating an old class does not wipe the card of a pupil with no scores there", async () => {
  const j = await makeSchool("promote");
  const mk = async (classId: string, pupil: string, score: number) => {
    const id = (await j.owner.ok("POST", "/api/academics/assessments", { class_id: classId, subject_id: j.maths, term_id: j.term, name: "E", type: "exam", max_score: 100 })).data.id;
    await j.owner.ok("POST", "/api/academics/scores", { assessment_id: id, scores: [{ student_id: pupil, score }] });
  };
  await mk(j.classA, j.ama.id, 90); await mk(j.classB, j.esi.id, 50);
  await j.owner.ok("POST", "/api/academics/report-cards", { class_id: j.classA, term_id: j.term });
  await j.owner.ok("PATCH", `/api/students/${j.ama.id}`, { class_id: j.classB }); // promoted
  await j.owner.ok("POST", "/api/academics/report-cards", { class_id: j.classB, term_id: j.term });
  const [card] = await sql<{ average_score: string }>("select average_score from report_cards where student_id=$1", [j.ama.id]);
  expect(Number(card.average_score)).toBe(90);
});

test("public admission form → accept → pupil enrolled with a working parent login", async () => {
  const phone = qaPhone();
  const { data } = await (await api()).ok("POST", "/api/admissions", {
    school_id: s.schoolId, child_first_name: "Adm", child_last_name: "Qabot", parent_first_name: "Pa", parent_last_name: "Rent", parent_phone: phone, applied_class_id: s.classB,
  });
  const res = await s.owner.ok("PATCH", "/api/admissions", { id: data.id, status: "accepted" });
  const p = await parentLogin(phone, res.parent_login.pin);
  expect((await p.ok("GET", "/api/parent/students")).students).toHaveLength(1);
});

test("homework: teacher sets it, parent sees it", async () => {
  await s.teacher.ok("POST", "/api/homework", { class_id: s.classA, subject_id: s.maths, title: "QA sums", due_date: "2027-06-01" });
  const p = await parentLogin(s.ama.phone, s.ama.pin);
  expect(JSON.stringify(await p.ok("GET", `/api/parent/homework?studentId=${s.ama.id}`))).toContain("QA sums");
});

test("switching term leaves exactly one current, even when two admins click at once", async () => {
  const j = await makeSchool("terms");
  for (let i = 0; i < 5; i++) {
    await Promise.all([j.owner, j.admin].map((who, k) => who.call("PATCH", `/api/terms/${j.terms[(i + k) % 3].id}`, { is_current: true })));
    const rows = await sql("select 1 from terms t join academic_years y on y.id=t.academic_year_id where y.school_id=$1 and t.is_current", [j.schoolId]);
    expect(rows).toHaveLength(1);
  }
});

test("siblings share one parent login", async () => {
  const one = await addPupil(s.owner, s.classA, "Twin1");
  const two = await addPupil(s.owner, s.classB, "Twin2", one.phone);
  expect(two.pin).toBe("");
  const p = await parentLogin(one.phone, one.pin);
  expect((await p.ok("GET", "/api/parent/students")).students).toHaveLength(2);
});

test("an admin runs the school day: enrol, register, marks, report card, payment", async () => {
  const s = await makeSchool("admin-day");
  const kid = await addPupil(s.admin, s.classA, "Adwoa");
  await s.admin.ok("POST", "/api/attendance", { class_id: s.classA, date: "2026-12-01", records: [{ student_id: kid.id, status: "late" }] });
  const exam = (await s.admin.ok("POST", "/api/academics/assessments", { class_id: s.classA, subject_id: s.maths, term_id: s.term, name: "Exam", type: "exam", max_score: 50 })).data.id;
  await s.admin.ok("POST", "/api/academics/scores", { assessment_id: exam, scores: [{ student_id: kid.id, score: 40 }] });
  const card = await s.admin.ok("POST", "/api/academics/report-cards", { student_id: kid.id, term_id: s.term, headteacher_remarks: "Well done" });
  expect(card.data).toMatchObject({ average_score: 80, overall_position: 1, headteacher_remarks: "Well done" });
  await s.admin.ok("POST", "/api/fees/payments", { student_id: kid.id, amount_paid: 25, payment_method: "cash" });
  const p = await parentLogin(kid.phone, kid.pin);
  expect((await p.ok("GET", `/api/parent/attendance?studentId=${kid.id}`)).summary).toMatchObject({ total: 1, late: 1 });
  expect((await p.ok("GET", `/api/parent/fees?studentId=${kid.id}`)).summary.balance).toBe(-25);
});
