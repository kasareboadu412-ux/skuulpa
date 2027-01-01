import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { ANON, BASE, PASSWORD, addPupil, api, makeSchool, parentLogin, qaEmail, qaPhone, rest, sql, staffLogin, uid, uiLogin, type Api, type School } from "../lib/fixtures";

// Owner: .claude/agents/auth-rbac-agent.md
let a: School, b: School;
test.beforeAll(async () => { [a, b] = await Promise.all([makeSchool("auth-a"), makeSchool("auth-b")]); });

test.describe("sign-up, login, session", () => {
  test("register a school in the browser, land on the dashboard, log out", async ({ page }) => {
    const email = qaEmail("signup");
    await page.goto("/auth/register");
    await page.getByLabel("School Name *").fill(`qa-bot-signup-${uid()}`);
    await page.getByLabel("Your Name *").fill("Qa Signup");
    await page.getByLabel("Email *").fill(email);
    await page.getByLabel("Password *", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm Password *").fill(PASSWORD);
    await page.getByRole("button", { name: "Create School" }).click();
    await page.waitForURL("**/dashboard");
    await page.getByRole("button", { name: /Qa Signup/ }).click();
    await page.getByRole("menuitem", { name: /sign out/i }).click();
    await page.waitForURL("**/auth/login**");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/login/);
  });

  test("schools with the same initials can register at the same moment", async () => {
    const all = await Promise.all(Array.from({ length: 4 }, async () => (await api()).call("POST", "/api/auth/register", {
      name: "Qa Race", email: qaEmail("race"), schoolName: `qa-bot-race-${uid()}`, password: PASSWORD,
    })));
    expect(all.map((r) => r.status), JSON.stringify(all.map((r) => r.body.error))).toEqual([200, 200, 200, 200]);
  });

  test("the new school's current academic year contains today", async () => {
    const [y] = await sql<{ ok: boolean }>(
      "select current_date between start_date and end_date as ok from academic_years where school_id=$1 and is_current", [a.schoolId]);
    expect(y.ok).toBe(true);
  });

  for (const [role, home] of [["owner", "/dashboard"], ["admin", "/dashboard"], ["accountant", "/dashboard/fees"], ["teacher", "/teacher"], ["parent", "/parent"]] as const) {
    test(`${role} logs in through the form and is kept out of other roles' pages`, async ({ page }) => {
      const who = role === "owner" ? { email: a.ownerEmail } : role === "parent" ? a.ama : { email: a[role].email };
      await uiLogin(page, who);
      await expect(page).toHaveURL(new RegExp(`${home}$`));
      const foreign = { owner: ["/teacher", "/parent"], admin: ["/teacher", "/parent"], accountant: ["/dashboard", "/dashboard/settings", "/dashboard/students", "/teacher"], teacher: ["/dashboard", "/dashboard/fees", "/parent"], parent: ["/dashboard", "/teacher"] }[role];
      for (const path of foreign) {
        await page.goto(path);
        await expect(page, path).toHaveURL(new RegExp(`${home}$`));
      }
    });
  }

  test("wrong password, wrong PIN and a parent on the staff form are refused", async () => {
    const x = await api();
    expect((await x.call("POST", "/api/auth/login", { email: a.ownerEmail, password: "wrong-pass", loginAs: "staff" })).status).toBe(401);
    expect((await x.call("POST", "/api/auth/login", { phone: a.ama.phone, pin: "0000000", loginAs: "parent" })).status).toBe(401);
    expect((await x.call("POST", "/api/auth/login", { email: `parent_${a.ama.phone}@skuulr.parent`, password: `skuulr-pin:${a.ama.pin}`, loginAs: "staff" })).status).toBeGreaterThanOrEqual(400);
  });

  test("a cookie copied before logout is dead afterwards, and so is a revoked session", async ({ playwright }) => {
    const s = await staffLogin(a.admin.email);
    const stolen = await playwright.request.newContext({ baseURL: BASE, storageState: await s.ctx.storageState() });
    expect((await stolen.get("/api/schools/me")).status()).toBe(200);
    await s.ok("POST", "/api/auth/logout");
    expect((await stolen.get("/api/schools/me")).status()).toBe(401);
  });

  test("staff invite, password reset and suspension", async () => {
    const email = qaEmail("invite");
    const made = await a.owner.ok("POST", "/api/teachers", { first_name: "In", last_name: "Vite", phone: qaPhone(), email });
    const first = await staffLogin(email, made.temp_password);
    const { data } = await a.owner.ok("POST", `/api/teachers/${made.data.id}/reset-password`);
    expect((await (await api()).call("POST", "/api/auth/login", { email, password: made.temp_password, loginAs: "staff" })).status).toBe(401);
    await staffLogin(email, data.temp_password);
    await a.owner.ok("PATCH", `/api/teachers/${made.data.id}`, { status: "suspended" });
    expect((await first.call("GET", "/api/students")).status).toBeGreaterThanOrEqual(401);
  });
});

test.describe("role checks on the API", () => {
  const P = async () => parentLogin(a.ama.phone, a.ama.pin);

  test("signed-out callers get 401 everywhere", async () => {
    const x = await api();
    for (const path of ["students", "teachers", "classes", "fees/payments", "fees/assignments", "expenses", "payroll", "attendance", "academics/scores", "academics/report-cards", "admissions", "behavior", "homework", "messaging/balance", "billing/me", "dashboard/stats", "reports/fees", "parent/students", "super-admin/schools", "super-admin/stats", "schools"]) {
      expect((await x.call("GET", `/api/${path}`)).status, path).toBe(401);
    }
  });

  test("parents cannot use staff or platform APIs", async () => {
    const p = await P();
    for (const path of ["students", "teachers", "fees/payments", "expenses", "payroll", "academics/scores", "dashboard/stats", "super-admin/schools"]) {
      expect((await p.call("GET", `/api/${path}`)).status, path).toBe(403);
    }
  });

  test("teachers cannot reach money, payroll, settings or staff management", async () => {
    const t = a.teacher;
    for (const [m, path, body] of [
      ["GET", "expenses"], ["POST", "expenses", { amount: 5, category: "other" }], ["GET", "accounting"], ["GET", "payroll"],
      ["GET", "fees/payments"], ["GET", "fees/assignments"], ["GET", `fees/student-ledger/${a.ama.id}`], ["GET", "reports/fees"],
      ["POST", "fees/structures", { name: "x", category: "other", amount: 1 }],
      ["POST", "fees/payments", { student_id: a.ama.id, amount_paid: 1 }],
      ["POST", "teachers", { first_name: "x", last_name: "y", phone: "1" }],
      ["POST", `teachers/${a.admin.id}/reset-password`],
      ["PATCH", `teachers/${a.teacher.id}`, { role: "admin" }],
      ["PATCH", "schools", { id: a.schoolId, name: "qa-bot-hacked" }],
      ["POST", "teachers/attendance", { teacher_id: a.teacher.id, date: "2027-01-01", clock_in_time: "07:00:00" }],
      ["GET", "super-admin/schools"],
    ] as Array<[string, string, unknown?]>) {
      expect((await t.call(m, `/api/${path}`, body)).status, `${m} ${path}`).toBe(403);
    }
  });

  test("accountants cannot manage staff, grades or school settings", async () => {
    for (const [m, path, body] of [
      ["POST", "teachers", { first_name: "x", last_name: "y", phone: "1" }],
      ["PATCH", "schools", { id: a.schoolId, name: "qa-bot-hacked" }],
      ["POST", `teachers/${a.admin.id}/reset-password`],
      ["POST", "academics/assessments", { class_id: a.classA, name: "x", type: "test", max_score: 10 }],
      ["POST", "academics/report-cards", { class_id: a.classA, term_id: a.term }],
    ] as Array<[string, string, unknown?]>) {
      expect((await a.accountant.call(m, `/api/${path}`, body)).status, `${m} ${path}`).toBe(403);
    }
  });

  test("an admin cannot reset the owner's password or promote to owner", async () => {
    const owner = (await sql<{ id: string }>("select id from teachers where email=$1", [a.ownerEmail]))[0].id;
    // Own session: the sign-out test above ends every session of this admin.
    const admin = await staffLogin(a.admin.email);
    expect((await admin.call("POST", `/api/teachers/${owner}/reset-password`)).status).toBe(403);
    await admin.call("PATCH", `/api/teachers/${a.teacher.id}`, { role: "proprietor" });
    const [u] = await sql<{ role: string }>("select raw_app_meta_data->>'role' as role from auth.users where email=$1", [a.teacher.email]);
    expect(u.role).toBe("teacher");
  });

  test("the SMS key and payroll never reach a teacher or accountant-only caller", async () => {
    await a.owner.ok("PATCH", "/api/schools", { id: a.schoolId, settings: { arkesel_api_key: "qa-secret-sms-key" } });
    await a.owner.ok("PUT", "/api/payroll", { configs: [{ teacher_id: a.teacher.id, teacher_name: "qa-secret-salary", basic_salary: 1000, transport_allowance: 0, housing_allowance: 0, medical_allowance: 0, responsibility_allowance: 0, other_allowance: 0, custom_deductions: [] }] });
    for (const path of ["classes", `schools?id=${a.schoolId}`, "schools/me", "teachers", "teachers/me", "students", "attendance", "academics/assessments"]) {
      expect(JSON.stringify((await a.teacher.call("GET", `/api/${path}`)).body), path).not.toMatch(/qa-secret-/);
    }
  });

  test("nobody can register the platform owner's or a parent's login email", async () => {
    await sql("delete from auth.users where email='qa-bot-super@example.invalid'");
    const reg = (email: string) => api().then((x) => x.call("POST", "/api/auth/register", { name: "Qa Evil", email, schoolName: `qa-bot-evil-${uid()}`, password: PASSWORD }));
    expect((await reg("qa-bot-super@example.invalid")).status).toBeGreaterThanOrEqual(400);
    const [listed] = await sql<{ email: string }>("select email from super_admins limit 1");
    expect((await reg(listed.email)).status).toBeGreaterThanOrEqual(400);
    await sql("delete from auth.users where email=$1", [listed.email]);
    expect((await reg(`parent_${qaPhone()}@skuulr.parent`)).status).toBeGreaterThanOrEqual(400);
    expect((await a.owner.call("POST", "/api/teachers", { first_name: "x", last_name: "y", phone: "1", email: "qa-bot-super@example.invalid" })).status).toBeGreaterThanOrEqual(400);
  });

  test("super admin works; school staff are refused", async () => {
    await sql("delete from auth.users where email='qa-bot-super@example.invalid'");
    const x = await api();
    await x.ok("POST", "/api/super-admin/bootstrap", { secret: "qa-bootstrap", email: "qa-bot-super@example.invalid", password: PASSWORD, name: "Qa Super" });
    const s = await staffLogin("qa-bot-super@example.invalid");
    const list = await s.ok("GET", `/api/super-admin/schools?search=${encodeURIComponent(a.name)}`);
    expect(JSON.stringify(list)).toContain(a.name);
    expect((await a.owner.call("GET", "/api/super-admin/schools")).status).toBe(403);
  });
});

test.describe("one school cannot touch another", () => {
  test("foreign ids in paths, queries and bodies are refused or return nothing", async () => {
    const o: Api = a.owner;
    const assess = (await b.teacher.ok("POST", "/api/academics/assessments", { class_id: b.classA, subject_id: b.maths, term_id: b.term, name: "B test", type: "test", max_score: 10 })).data.id;
    const fee = (await b.owner.ok("POST", "/api/fees/structures", { name: "B fee", category: "other", amount: 10 })).data.id;
    const myFee = (await o.ok("POST", "/api/fees/structures", { name: "A fee", category: "other", amount: 10 })).data.id;
    const myAssess = (await a.teacher.ok("POST", "/api/academics/assessments", { class_id: a.classA, subject_id: a.maths, term_id: a.term, name: "A test", type: "test", max_score: 10 })).data.id;
    for (const [m, path, body] of [
      ["GET", `students/${b.ama.id}`], ["PATCH", `students/${b.ama.id}`, { first_name: "Hacked" }], ["PATCH", `students/${b.ama.id}`, { status: "withdrawn" }],
      ["POST", "students", { first_name: "x", last_name: "y", class_id: b.classA, parent_primary_phone: qaPhone() }],
      ["PATCH", `classes/${b.classA}`, { name: "Hacked" }], ["PATCH", `classes/${a.classA}`, { teacher_id: b.teacher.id }], ["DELETE", `classes/${b.classA}`],
      ["PATCH", `teachers/${b.teacher.id}`, { status: "suspended" }], ["POST", `teachers/${b.teacher.id}/reset-password`],
      ["PATCH", `terms/${b.term}`, { is_current: true }],
      ["GET", `fees/student-ledger/${b.ama.id}`], ["PATCH", `fees/structures/${fee}`, { amount: 1 }],
      ["POST", "fees/assignments", { student_id: b.ama.id, fee_structure_id: myFee, term_id: a.term }],
      ["POST", "fees/assignments", { student_id: a.ama.id, fee_structure_id: fee, term_id: a.term }],
      ["POST", "fees/assignments", { student_id: a.ama.id, fee_structure_id: myFee, term_id: b.term }],
      ["POST", "fees/assignments", { bulk: true, class_id: a.classA, fee_structure_id: myFee, term_id: b.term }],
      ["POST", "fees/payments", { student_id: b.ama.id, amount_paid: 5 }],
      ["POST", "attendance", { class_id: b.classA, date: "2026-12-01", records: [] }],
      ["POST", "academics/scores", { assessment_id: assess, scores: [{ student_id: b.ama.id, score: 1 }] }],
      ["POST", "academics/scores", { assessment_id: myAssess, scores: [{ student_id: b.ama.id, score: 1 }] }],
      ["POST", "academics/scores", { assessment_id: myAssess, student_id: b.ama.id, score: 1 }],
      ["POST", "academics/report-cards", { class_id: b.classA, term_id: b.term }],
      ["POST", "behavior", { student_id: b.ama.id, type: "star", description: "x" }],
      ["POST", "homework", { class_id: b.classA, title: "x" }],
      ["PUT", "subjects/assignments", { class_id: a.classA, subject_id: b.maths, teacher_id: a.teacher.id }],
    ] as Array<[string, string, unknown?]>) {
      const r = await o.call(m, `/api/${path}`, body);
      expect([400, 403, 404], `${m} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`).toContain(r.status);
    }
    for (const q of [`students?class_id=${b.classA}`, `attendance?class_id=${b.classA}`, `academics/scores?assessment_id=${assess}`, `fees/payments?student_id=${b.ama.id}`, `academics/assessments?class_id=${b.classA}`, `behavior?student_id=${b.ama.id}`]) {
      expect((await o.ok("GET", `/api/${q}`)).data, q).toHaveLength(0);
    }
  });

  test("a parent sees only their own children", async () => {
    const p = await parentLogin(a.ama.phone, a.ama.pin);
    const { students } = await p.ok("GET", "/api/parent/students");
    expect(students.map((s: { id: string }) => s.id)).toEqual([a.ama.id]);
    for (const other of [a.kofi.id, b.ama.id]) {
      for (const path of ["attendance", "fees", "results", "behavior", "homework"]) {
        expect((await p.call("GET", `/api/parent/${path}?studentId=${other}`)).status, path).toBe(403);
      }
    }
  });

  test("resetting a PIN: only the pupil's own school, and never a login that opens another school", async () => {
    const path = (id: string) => `/api/students/${id}/reset-pin`;
    expect((await b.owner.call("POST", path(a.ama.id))).status).toBe(404);
    for (const who of [a.teacher, a.accountant]) expect((await who.call("POST", path(a.ama.id))).status).toBe(403);

    // School B enrols a child under a school A parent's number to get their PIN.
    const victim = await addPupil(a.owner, a.classA, "Efua");
    for (const phone of [victim.phone, `+233${victim.phone.slice(1)}`]) {
      const bait = await addPupil(b.owner, b.classA, "Bait", phone);
      expect((await b.owner.call("POST", path(bait.id))).status).toBe(409);
    }
    await parentLogin(victim.phone, victim.pin);
  });

  test("a shared second phone does not hand a child to the wrong family", async () => {
    const mum = qaPhone(), uncle = qaPhone();
    await a.owner.ok("POST", "/api/students", { first_name: "Yaa", last_name: "Qabot", class_id: a.classA, parent_primary_phone: mum, parent_secondary_phone: uncle });
    await a.owner.ok("POST", "/api/students", { first_name: "Unrelated", last_name: "Qabot", class_id: a.classA, parent_primary_phone: uncle });
    const rows = await sql<{ first_name: string; email: string }>(
      "select s.first_name, u.email from students s join auth.users u on u.id=s.parent_user_id where s.parent_primary_phone = any($1)", [[mum, uncle]]);
    expect(rows.find((r) => r.first_name === "Unrelated")?.email).toContain(uncle);
  });
});

test.describe("direct database access with the public key", () => {
  test("no table is readable or writable by anon, parent, teacher, or owner tokens", async () => {
    const tables = (await sql<{ t: string }>("select relname t from pg_class where relnamespace='public'::regnamespace and relkind in ('r','v') order by 1")).map((r) => r.t);
    const parent = await parentLogin(a.ama.phone, a.ama.pin);
    const open: string[] = [];
    for (const [who, token] of [["anon", ANON], ["parent", parent.token], ["teacher", a.teacher.token], ["owner", a.owner.token]] as const) {
      for (const t of tables) {
        const r = await rest("GET", `/rest/v1/${t}?select=*&limit=1`, token);
        if (r.rows > 0) open.push(`${who}:${t}`);
      }
    }
    expect(open).toEqual([]);
  });

  test("anon cannot rewrite a pupil or forge a payment", async () => {
    await rest("PATCH", `/rest/v1/students?id=eq.${a.kofi.id}`, ANON, { last_name: "Hacked" });
    await rest("POST", "/rest/v1/fee_payments", ANON, { student_id: a.kofi.id, amount_paid: 999, status: "confirmed" });
    expect((await sql("select last_name from students where id=$1", [a.kofi.id]))[0].last_name).toBe("Qabot");
    expect(await sql("select 1 from fee_payments where student_id=$1", [a.kofi.id])).toHaveLength(0);
  });

  test("a teacher cannot plant a staff row to take over another account", async () => {
    const [victim] = await sql<{ id: string }>("select id from auth.users where email=$1", [b.teacher.email]);
    await rest("POST", "/rest/v1/teachers", a.teacher.token, { school_id: a.schoolId, user_id: victim.id, first_name: "x", last_name: "y", phone: "1" });
    expect(await sql("select 1 from teachers where user_id=$1 and school_id=$2", [victim.id, a.schoolId])).toHaveLength(0);
  });

  test("resetting a password is refused when the login belongs to another school", async () => {
    // Even if a bad row got in some other way, the API must not act on it.
    const [victim] = await sql<{ id: string }>("select id from auth.users where email=$1", [b.accountant.email]);
    await sql("update teachers set user_id=null where user_id=$1", [victim.id]);
    const [row] = await sql<{ id: string }>("insert into teachers(school_id,user_id,first_name,last_name,phone) values($1,$2,'x','y','1') returning id", [a.schoolId, victim.id]);
    const r = await a.owner.call("POST", `/api/teachers/${row.id}/reset-password`);
    await sql("delete from teachers where id=$1", [row.id]);
    await sql("update teachers set user_id=$1 where id=$2", [victim.id, b.accountant.id]);
    expect(r.status).toBe(403);
  });

  test("a self-made Supabase account cannot claim a role or a parent's children", async () => {
    const signUp = (email: string, data: object) => rest("POST", "/auth/v1/signup", ANON, { email, password: PASSWORD, data });
    const login = async (body: object) => (await api()).call("POST", "/api/auth/login", body);
    // Legacy parent domain, victim's phone, role taken from user-editable metadata.
    const email = `parent_${a.kofi.phone}@skooly.parent`;
    const made = await signUp(email, { role: "parent", phone: a.kofi.phone });
    const token = (made.body as { access_token?: string }).access_token;
    expect(token, "local stack allows direct sign-up").toBeTruthy();
    const cookie = `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(made.body)).toString("base64url")}`;
    const res = await fetch(`${BASE}/api/parent/students`, { headers: { cookie } });
    expect(res.status).toBe(403);
    const evil = qaEmail("self");
    await signUp(evil, { role: "proprietor", school_id: a.schoolId });
    expect((await login({ email: evil, password: PASSWORD, loginAs: "staff" })).status).toBeGreaterThanOrEqual(400);
  });
});

test("payment webhook: rejects bad signatures, upgrades once, survives replays", async () => {
  const [plan] = await sql<{ id: string; price_monthly: string }>("select id, price_monthly from subscription_plans where code='basic'");
  const payload = (reference: string, amount = Number(plan.price_monthly) * 100) => JSON.stringify({ event: "charge.success", data: { amount, currency: "GHS", reference, metadata: { school_id: b.schoolId, plan_id: plan.id, billing: "monthly" } } });
  const send = (body: string, sig = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!).update(body).digest("hex")) =>
    fetch(`${BASE}/api/paystack/webhook`, { method: "POST", body, headers: { "x-paystack-signature": sig } });
  const planOf = async () => (await sql<{ p: string }>("select subscription_plan p from schools where id=$1", [b.schoolId]))[0].p;
  const ref = `qa-${uid()}`;
  expect((await send(payload(ref), "0".repeat(128))).status).toBe(401);
  await send(payload(`${ref}-low`, 100));
  expect(await planOf()).toBe("free");
  await Promise.all(Array.from({ length: 5 }, () => send(payload(ref))));
  expect(await planOf()).toBe("basic");
  expect(await sql("select 1 from invoices where momo_reference=$1", [ref])).toHaveLength(1);
  // The database refuses this one (no such school): Paystack must hear 500 and try again.
  expect((await send(payload(`${ref}-err`).replace(b.schoolId, "00000000-0000-4000-8000-000000000000"))).status).toBe(500);
});

test.describe("parent PINs", () => {
  test("a new PIN is random, and the phone's last digits never open an account", async () => {
    const pins: string[] = [];
    for (const name of ["P1", "P2", "P3"]) {
      const k = await addPupil(a.owner, a.classA, name);
      expect(k.pin).toMatch(/^\d{6}$/);
      expect(k.phone.endsWith(k.pin)).toBe(false);
      pins.push(k.pin);
    }
    expect(new Set(pins).size).toBe(3);

    // A family whose login was never made: guessing must not make one.
    const kid = await addPupil(a.owner, a.classA, "Nologin");
    await sql("delete from auth.users where id=(select parent_user_id from students where id=$1)", [kid.id]);
    await sql("update students set parent_user_id=null where id=$1", [kid.id]);
    const x = await api();
    expect((await x.call("POST", "/api/auth/login", { phone: kid.phone, pin: kid.phone.slice(-4), loginAs: "parent" })).status).toBe(401);
    expect(await sql("select 1 from auth.users where email like $1", [`parent_${kid.phone}@%`])).toHaveLength(0);
    // Staff can make it.
    const { data } = await (await staffLogin(a.admin.email)).ok("POST", `/api/students/${kid.id}/reset-pin`);
    await parentLogin(kid.phone, data.pin);
  });

  test("browser: staff reset a PIN; the old one and open sessions stop, siblings follow", async ({ page, browser }) => {
    const kid = await addPupil(a.owner, a.classA, "Resetme");
    const sister = await addPupil(a.owner, a.classA, "Sister", kid.phone);
    // As existing parents have today: the last 4 digits.
    await sql("update auth.users set encrypted_password=extensions.crypt($1, extensions.gen_salt('bf')) where id=(select parent_user_id from students where id=$2)",
      [`skuulr-pin:${kid.phone.slice(-4)}`, kid.id]);
    const before = await parentLogin(kid.phone, kid.phone.slice(-4));

    await uiLogin(page, { email: a.admin.email });
    await page.goto("/dashboard/students");
    await page.getByPlaceholder(/Search by name/).fill("Resetme");
    await page.getByRole("button", { name: /^View/ }).first().click();
    await page.getByRole("button", { name: "Reset PIN" }).click();
    await page.getByRole("button", { name: "Yes, reset PIN" }).click();
    const toast = page.getByText(/New parent login/);
    await expect(toast).toBeVisible();
    await expect(page.getByRole("button", { name: "Close toast" })).toBeVisible();
    await page.screenshot({ path: "qa/artifacts/screens/reset-pin.png", animations: "disabled" });
    const pin = (await toast.textContent())!.match(/PIN (\d{6})/)![1];

    expect((await before.call("GET", "/api/parent/students")).status).toBe(401);
    expect((await (await api()).call("POST", "/api/auth/login", { phone: kid.phone, pin: kid.phone.slice(-4), loginAs: "parent" })).status).toBe(401);
    const parent = await (await browser.newContext()).newPage();
    await uiLogin(parent, { phone: kid.phone, pin });
    const after = await parentLogin(kid.phone, pin);
    expect((await after.ok("GET", `/api/parent/fees?studentId=${sister.id}`)).summary).toBeTruthy();
  });
});
