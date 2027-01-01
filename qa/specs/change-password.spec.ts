import { expect, test } from "@playwright/test";
import { PASSWORD, api, makeSchool, parentLogin, staffLogin, uiLogin } from "../lib/fixtures";

// Owners and staff choose their own password.
// Owner: .claude/agents/auth-rbac-agent.md
test.describe.configure({ mode: "parallel" });
const SHOTS = "qa/artifacts/screens";

test("the rules, who may use it, and only their own login changes", async () => {
  const s = await makeSchool("pw");
  const set = (who: { call: typeof s.owner.call }, current_password: unknown, new_password: unknown) => who.call("POST", "/api/auth/password", { current_password, new_password });
  for (const [current, next] of [
    ["wrong-password", "brand-new-pass"], ["", "brand-new-pass"], [PASSWORD, "short"], [PASSWORD, "         "],
    [PASSWORD, PASSWORD], [PASSWORD, "x".repeat(73)], [PASSWORD, s.ownerEmail], [PASSWORD, 12345678], [undefined, undefined],
  ]) expect((await set(s.owner, current, next)).status, `${current} → ${next}`).toBe(400);
  await staffLogin(s.ownerEmail); // nothing changed
  expect((await set(await api(), PASSWORD, "brand-new-pass")).status).toBe(401);
  expect((await set(await parentLogin(s.ama.phone, s.ama.pin), s.ama.pin, "brand-new-pass")).status).toBe(403);

  for (const [who, email] of [[s.owner, s.ownerEmail], [s.admin, s.admin.email], [s.accountant, s.accountant.email]] as const) {
    expect((await set(who, PASSWORD, `own ${email}`.slice(0, 72))).body).toEqual({ data: { changed: true, signed_in: true } });
    await staffLogin(email, `own ${email}`.slice(0, 72));
    expect((await (await api()).call("POST", "/api/auth/login", { email, password: PASSWORD, loginAs: "staff" })).status, "old one is dead").toBe(401);
    expect((await who.call("GET", "/api/teachers/me")).status, "still signed in here").toBe(200);
  }
  await staffLogin(s.teacher.email); // untouched
});

test("on screen: a teacher on a phone, and an accountant replacing a temporary password", async ({ browser }) => {
  const s = await makeSchool("pw-ui");
  const other = await staffLogin(s.teacher.email);
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 780 } })).newPage();
  await uiLogin(phone, { email: s.teacher.email });
  await phone.getByRole("button", { name: "Open menu" }).click();
  await phone.getByRole("button", { name: "Change Password" }).click();
  await phone.getByLabel("Current password").fill(PASSWORD);
  await phone.getByLabel("New password (8 characters or more)").fill("teacher-own-1");
  await phone.getByLabel("New password again").fill("teacher-own-2");
  const save = phone.getByRole("dialog").getByRole("button", { name: "Change password" });
  await save.click();
  await expect(phone.getByText("The two new passwords are not the same")).toBeVisible();
  await phone.screenshot({ path: `${SHOTS}/change-password-phone.png` });
  await phone.getByLabel("New password again").fill("teacher-own-1");
  await save.click();
  await expect(phone.getByText(/Password changed/)).toBeVisible();
  await phone.goto("/teacher/homework");
  await expect(phone).toHaveURL(/\/teacher\/homework/);
  expect((await other.call("GET", "/api/teachers/me")).status, "other devices are signed out").toBe(401);

  // A temporary password from a reset can be replaced too.
  const temp = (await s.owner.ok("POST", `/api/teachers/${s.accountant.id}/reset-password`)).data.temp_password as string;
  const desk = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await uiLogin(desk, { email: s.accountant.email }, temp);
  await desk.getByRole("button", { name: "Account menu" }).click();
  await desk.getByRole("menuitem", { name: "Change password" }).click();
  await desk.getByLabel("Current password").fill(temp);
  await desk.getByLabel("New password (8 characters or more)").fill("accountant-own");
  await desk.getByLabel("New password again").fill("accountant-own");
  await desk.screenshot({ path: `${SHOTS}/change-password.png` });
  await desk.getByRole("dialog").getByRole("button", { name: "Change password" }).click();
  await expect(desk.getByText(/Password changed/)).toBeVisible();
  await staffLogin(s.accountant.email, "accountant-own");
});
