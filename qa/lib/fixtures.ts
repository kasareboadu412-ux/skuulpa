import { randomBytes, randomInt } from "node:crypto";
import { expect, request, type APIRequestContext, type Page } from "@playwright/test";
import pg from "pg";

export const BASE = "http://127.0.0.1:3100";
export const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;
export const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
export const PASSWORD = "Qa-bot-pass-1!";

export const uid = () => randomBytes(4).toString("hex");
export const qaEmail = (who: string) => `qa-bot-${who}-${uid()}@example.invalid`;
/** 02099… is the suite's own range, so clean.ts can find the parent logins. */
export const qaPhone = () => `02099${String(randomInt(100000)).padStart(5, "0")}`;

let pool: pg.Pool | undefined;
export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  pool ??= new pg.Pool({ connectionString: process.env.QA_DB_URL, max: 2, allowExitOnIdle: true });
  return (await pool.query(text, params)).rows as T[];
}

export type Api = {
  ctx: APIRequestContext;
  /** Call the API; returns status + parsed body without asserting. */
  call: (method: string, path: string, data?: unknown) => Promise<{ status: number; body: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Same, but fails the test unless it is a 2xx. */
  ok: (method: string, path: string, data?: unknown) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export async function api(): Promise<Api> {
  const ctx = await request.newContext({ baseURL: BASE });
  const call: Api["call"] = async (method, path, data) => {
    const res = await ctx.fetch(path, { method, data });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status(), body };
  };
  const ok: Api["ok"] = async (method, path, data) => {
    const r = await call(method, path, data);
    expect(r.status, `${method} ${path} → ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(300);
    return r.body;
  };
  return { ctx, call, ok };
}

export async function staffLogin(email: string, password = PASSWORD) {
  const a = await api();
  const body = await a.ok("POST", "/api/auth/login", { email, password, loginAs: "staff" });
  return { ...a, token: body.session?.access_token as string };
}

export async function parentLogin(phone: string, pin: string) {
  const a = await api();
  const body = await a.ok("POST", "/api/auth/login", { phone, pin, loginAs: "parent" });
  return { ...a, token: body.session?.access_token as string };
}

export type Staff = { id: string; email: string } & Awaited<ReturnType<typeof staffLogin>>;
export type Pupil = { id: string; name: string; phone: string; pin: string };
export type School = Awaited<ReturnType<typeof makeSchool>>;

export async function addStaff(owner: Api, role: "teacher" | "admin" | "accountant"): Promise<Staff> {
  const email = qaEmail(role);
  const { data } = await owner.ok("POST", "/api/teachers", {
    first_name: "Qa", last_name: role, phone: qaPhone(), email, role, password: PASSWORD,
  });
  return { id: data.id, email, ...(await staffLogin(email)) };
}

export async function addPupil(staff: Api, classId: string, name: string, phone = qaPhone()): Promise<Pupil> {
  const { data, parent_login } = await staff.ok("POST", "/api/students", {
    first_name: name, last_name: "Qabot", class_id: classId, parent_primary_phone: phone,
  });
  return { id: data.id, name, phone, pin: parent_login?.pin ?? "" };
}

/** A complete school made through the app's own API, one login per role. */
export async function makeSchool(label = "school") {
  // Random initials: short codes come from them, and parallel sign-ups have their own test.
  const name = `qa-bot-${label}-${uid()} ${[...uid()].slice(0, 4).join(" ")}`;
  const email = qaEmail("owner");
  const owner = await api();
  const reg = await owner.ok("POST", "/api/auth/register", {
    name: "Qa Owner", email, phone: qaPhone(), schoolName: name, password: PASSWORD,
  });
  const schoolId = reg.user.school_id as string;
  const classA = (await owner.ok("POST", "/api/classes", { name: "QA Class 1", sort_order: 1 })).data.id as string;
  const classB = (await owner.ok("POST", "/api/classes", { name: "QA Class 2", sort_order: 2 })).data.id as string;
  const maths = (await owner.ok("POST", "/api/subjects", { name: "Mathematics" })).data.id as string;
  const english = (await owner.ok("POST", "/api/subjects", { name: "English" })).data.id as string;
  const [teacher, accountant, admin] = await Promise.all([
    addStaff(owner, "teacher"), addStaff(owner, "accountant"), addStaff(owner, "admin"),
  ]);
  // The teacher is class teacher of class A and teaches both subjects there; nothing in class B.
  await owner.ok("PATCH", `/api/classes/${classA}`, { teacher_id: teacher.id });
  await owner.ok("PUT", "/api/subjects/assignments", { class_id: classA, subject_id: maths, teacher_id: teacher.id });
  await owner.ok("PUT", "/api/subjects/assignments", { class_id: classA, subject_id: english, teacher_id: teacher.id });
  const terms = (await owner.ok("GET", "/api/terms")).data as Array<{ id: string; is_current: boolean; name: string }>;
  const ama = await addPupil(owner, classA, "Ama");
  const kofi = await addPupil(owner, classA, "Kofi");
  const esi = await addPupil(owner, classB, "Esi");
  return {
    name, schoolId, ownerEmail: email, owner: { ...owner, token: reg.session?.access_token as string },
    teacher, accountant, admin, classA, classB, maths, english,
    term: terms.find((t) => t.is_current)!.id, terms, ama, kofi, esi,
  };
}

export async function uiLogin(page: Page, who: { email: string } | { phone: string; pin: string }, password = PASSWORD) {
  await page.goto("/auth/login");
  if ("email" in who) {
    await page.getByLabel("Email address").fill(who.email);
    await page.getByLabel("Password").fill(password);
  } else {
    await page.getByRole("button", { name: "Parent", exact: true }).click();
    await page.getByLabel("Phone number").fill(who.phone);
    await page.getByLabel("PIN").fill(who.pin);
  }
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/auth/"));
}

/** Call Supabase directly, the way an attacker with the public anon key would. */
export async function rest(method: string, path: string, token = ANON, body?: unknown) {
  const res = await fetch(`${SUPABASE}${path}`, {
    method,
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, rows: Array.isArray(json) ? json.length : 0, body: json };
}
