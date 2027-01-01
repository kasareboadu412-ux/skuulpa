# Skuulr QA report

Tested on 1 January 2027 with the production build against a local Supabase (Postgres 17) holding only `qa-bot-*` data. The live database, Paystack, SMS and email were not used.

**Result: all 119 browser and API tests pass.** Before the fixes, 25 of the first 64 passed. A few of those failures were mistakes in the tests; the rest are listed under Fixed. The fixes are on this branch and **nothing is live until you deploy, in the order below**.

## Do this first: the live database may be open to anyone

Migration `00005` switches row level security **off** for 16 tables. On a fresh database built from these migrations, the public key that every browser receives could read and change pupils, marks, staff and payments of every school, with no login. I did not connect to your live database, so check it. In the Supabase SQL editor:

```sql
select relname from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity;
```

Any row returned means that table is open now.

## Deployment order

The order matters. Take a backup first.

1. **Check that staff won't be locked out.** The new code trusts a role only where users can't edit it. Migration `00007` copied roles there. This must return no rows for real accounts; if it does, run `00007` again:

   ```sql
   select email, raw_user_meta_data->>'role' as role from auth.users
   where raw_app_meta_data->>'role' is null and raw_user_meta_data->>'role' is not null;
   ```

   An account listed here that you don't recognise was made from outside. Delete it. Your own super admin login may be listed if it has no staff record. `00007` doesn't cover that case, so give it its role (put in the email):

   ```sql
   update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"super_admin"}'
   where email = 'YOUR_SUPER_ADMIN_EMAIL';
   ```
2. **Run `supabase/migrations/00011_data_integrity.sql`** in the SQL editor. It only adds things, so the current app keeps working. Read any warning: it names a table whose existing duplicates you need to clean before running it again.
3. **Deploy the code.**
4. **Run `supabase/migrations/00012_close_direct_access.sql`.** This closes the hole. Before step 3 it would break the current app.
5. **Look for damage from before.** More than one row per login here means someone may have given themselves a staff record:

   ```sql
   select user_id, count(*) from teachers where user_id is not null group by 1 having count(*) > 1;
   ```

6. In Supabase, Authentication → Sign In / Providers, turn off **Allow new users to sign up**. The app creates every account itself.

Both migrations can be run more than once (tested). To undo: `00011` needs no undo. For `00012`, deploy the old code only together with the old policies, because old code can't read the closed tables.

**Migration risks that remain**

- `scripts/run-migrations.mjs` keeps no record of what has run, so it can't be used on a database that already has data. It also has the project reference written in and turns certificate checks off.
- Two files start with `00006`, which `supabase db push` refuses.
- `00006_seed_super_admin.sql` contains a personal email address, and the demo seed contains a fixed password. Don't load the demo seed in production.
- `src/lib/database.types.ts` is out of date.

## Scorecard

| Module | Owner | Admin | Teacher | Accountant | Parent | Super admin | Notes |
|---|---|---|---|---|---|---|---|
| Account creation and sign-in | Pass | Pass | Pass | Pass | Pass, old PINs need a reset | Pass | Super admin login could not be created before |
| Role limits and school walls | Pass | Pass | Pass | Pass | Pass | Pass | |
| Direct database access | Pass | Pass | Pass | Pass | Pass | Pass | Passes only once `00012` has run |
| Admissions and pupils | Pass | Pass | View only | View only | – | – | |
| Attendance | Pass | Pass | Pass | – | Pass | – | |
| Marks and report cards | Pass | Pass | Pass | Refused | Pass | – | |
| Homework | Access only | Access only | Pass | Refused | Pass | – | |
| Terms and years | Pass | Access only | – | – | – | – | |
| Fees, payments, MoMo import | Pass | Pass | Refused | Pass | Pass | – | |
| Expenses and payroll | Access only | Access only | Refused | Pass | – | – | Journeys run as the accountant |
| School subscription | Pass | – | – | – | – | Pages only | Signed test webhook only, no real payment |
| Every page, desktop and phone | Pass | Pass | Pass | Pass | Pass | Pass | |
| Every button | Pass | Pass | Pass | Pass | Pass | Not run | First 12 buttons of each page; one known P3. The super admin's buttons switch schools and plans off for the other tests |

"Access only" means the role was let in, or kept out, as it should be, but no full journey was run with it. "Refused" means the role is turned away, as intended. The app has no Headteacher, Registrar or Student login, so those could not be tested: schools give the first two an Admin account, and pupils have none.

**Not tested:** real Paystack, Arkesel SMS and Gemini score scanning (all need live keys), the bus and feeding journeys beyond page loads, buttons and access checks, browsers other than Chromium, and load.

## Fixed

| | Problem | Now |
|---|---|---|
| P0 | Anyone could read and change most tables directly | Closed for all tables; only the server reaches them |
| P0 | Someone could add themselves as staff of another school, or reset another school's staff password through a planted row | Refused |
| P0 | Anyone could open an account as a parent or as staff on the public sign-up and be believed | Role counts only when the server set it |
| P0 | The super admin's email could be registered as a school, which made that person super admin | Reserved |
| P0 | One Paystack payment delivered several times at once was recorded several times; a database error lost the payment | Once; errors make Paystack send it again |
| P0 | A repeated payment request was recorded each time; MoMo typed by hand was counted again on import | Once |
| P0 | Payroll run twice at the same moment posted twice or more | Once per month |
| P0 | `NaN` was accepted as a payment and ruined every total | Refused |
| P1 | Generating report cards set a moved pupil's 90% card to 0% | Pupils without marks are skipped, and comments are kept |
| P1 | Teachers could enter marks, homework and reports for any class; accountants for all | Own classes only |
| P1 | Teachers could read expenses, payments and fees, and the SMS key and payroll leaked through the class list | Refused and removed |
| P1 | A parent's PIN was the last 4 digits of their phone, and could not be changed | New parents get a random 6-digit PIN, shown once; admins can reset it, which also signs the parent out everywhere |
| P1 | "Excused" could not be saved on the register; future dates could | Both fixed |
| P1 | A second contact number could hand a child to the wrong parent's login | Main contact only |
| P1 | No super admin login could be created | `super-admin/bootstrap` takes a password |
| P1 | Two schools with the same initials registering together: one failed | Both work |
| P1 | A school registering from January to August got a year that hadn't started | Right year and term |
| P1 | "One-time" fee could not be saved; an expired plan could not be renewed | Both work |
| P2 | Negative fees; deductions above pay; classes of another school reported as deleted; pending money missing from the ledger | Fixed |
| P2 | Sideways scrolling on five phone screens; icon buttons without names for screen readers | Fixed |

## Open

### P0/P1: needs action by schools

- **Parents who already have a login keep the old PIN, the last 4 digits of their phone, until staff reset it.** Anyone who knows the number can sign in until then. Open the pupil, then Profile → **Reset PIN**. One reset covers all of that parent's children at the school.

### P2

Found in the code review. Those marked * were also seen while running the app.

- **Nothing slows down guessing** of passwords or PINs. Random PINs have 6 digits, which helps, but old 4-digit ones are easy to guess. `api/auth/login`
- **Plans don't expire.** A school with an expired plan keeps everything. A payment also re-opens a school you suspended. `lib/plan-limits.ts`, `api/paystack/webhook`
- **Parents of a suspended school can still sign in.** `lib/auth-guard.ts` `requireParent`
- **Owners can't recover a forgotten password.** Only an admin they created could help, and admins can't reset the owner.
- **Lists stop at 1,000 rows**: pupils, assessments, enrolment report, expenses in the accounting summary. A bigger school sees wrong totals. Use `fetchAll`.
- **Signing out ends every device's session***, not just this one. `api/auth/logout`
- **A missed exam counts as 100% classwork**, so a pupil who was absent can rank first. `report-cards/route.ts` `computeReport`
- **Deleting a class deletes its assessments and marks.** Deleting a pupil or school in the database deletes its payments.
- **A mark can't be cleared** once entered.
- **Switching the current term is several steps**; a failure in between leaves none. `lib/terms.ts`
- **No refund or void button, and no way to remove a wrongly assigned fee.** The API can refund. A refund keeps the early payment discount.
- **Bus and feeding**: the same child can be subscribed twice and is billed for both.
- **MoMo import**: failed or reversed rows in the statement can be imported as payments; if a split payment fails half way, the saved half stays.
- **Payroll leaves the employer's SSNIT out of expenses.**
- **A parent with children at two schools can't be reset by either school**, because the new PIN would open the other school's records. There is no screen for this yet. Support can set one in the Supabase SQL editor, after checking who is asking:

  ```sql
  update auth.users set encrypted_password = extensions.crypt('skuulr-pin:' || 'NEW_6_DIGIT_PIN', extensions.gen_salt('bf'))
  where email = 'parent_PHONE@skuulr.parent';
  ```

- **The first school to enrol a family is the one shown its PIN.** If a second school enrols the same number later, that PIN opens both. Parents can't change their own PIN yet.
- **Two pupils saved at the same instant get the same admission number***, and the second save fails with an error. Saving again works. `lib/admission.ts`
- **Admission numbers are unique across all schools**, so two schools can't both use `001`.
- **The same phone typed as 024… and +23324… gives a parent who sees only part of their children** unless the login is linked to them.
- **Teachers see colleagues' phone numbers and emails** in `GET /api/teachers`.
- **AI score scanning sends pupils' names to Google.** Parents should be told.

### P3

- Reports → **Download** only says "coming soon".*
- Payroll totals are cut off ("GH…") on a phone.*
- The super admin bell always shows "2".*
- `POST /api/notifications/send` contacts nobody but saves the message as "sent".
- Nothing in the app uses these routes: `GET /api/schools`, `schools/setup`, `super-admin/bootstrap`, `teachers/attendance` POST, `notifications/send`, `fees/student-ledger`, `fees/payments/[id]` GET and `receipt`, `terms` POST, `subjects/[id]` PATCH, `attendance/absences` POST, `academics/lesson-notes` POST.
- Next.js warns that `middleware.ts` is to be renamed `proxy.ts`. ESLint reports 108 older problems (111 before this work).

## Run it again

Needs Docker and Node 20 or later. Each command refuses to touch anything but a local database.

```bash
npm ci
```

```bash
npm run qa:up
```

```bash
npm run qa:test
```

One area: `npm run qa:test -- finance-flow` (or `auth-rbac`, `academic-flow`, `ux-console`, `route-matrix`). With traces: put `QA_TRACE=1` in front. To stop the database: `npm run qa:down`.

The tests use the built app on port 3100 and keep using it while it runs, so stop it after changing `src/`. Results, screenshots and traces are in `qa/artifacts/` (not committed). Test data is removed before and after each run. Where Docker can't reach Supabase's usual image store, `qa/stack.mjs` takes the images from Docker Hub.

The five agents are in `.claude/agents/`: `auth-rbac-agent`, `academic-flow-agent`, `finance-flow-agent`, `ux-console-agent`, `bug-triage-agent`.

## Route to role matrix

Made by `qa/specs/route-matrix.spec.ts`, which calls every route as every role. ✓ = gets past the role check, – = turned away (401 or 403), 501 = needs a key the tests don't have. A ✓ for teachers and accountants on marks, homework, reports, attendance and behaviour means the class is checked next: teachers only their own classes, accountants none.

Pages: owner and admin `/dashboard/*`; accountant only `/dashboard/fees`, `expenses`, `payroll`, `reports`; teacher `/teacher/*`; parent `/parent/*`. `/super-admin/*` pages open for anyone but hold no data until the API accepts the super admin. Public: `/`, `/admission`, `/auth/*`.

| Route | Method | signed out | parent | teacher | accountant | admin | owner | super admin |
|---|---|---|---|---|---|---|---|---|
| `academic-years` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academic-years` | POST | – | – | – | – | ✓ | ✓ | – |
| `academics/assessments` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/assessments` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/lesson-notes` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/lesson-notes` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/report-cards` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/report-cards` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/schemes` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/schemes` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/scores` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/scores` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `academics/scores/upload` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `accounting` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `admissions` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `admissions` | POST | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `admissions` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `attendance/absences` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `attendance/absences` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `attendance` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `attendance` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `behavior` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `behavior` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `billing/me` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `bus/routes/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `bus/routes/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `bus/routes` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `bus/routes` | POST | – | – | – | – | ✓ | ✓ | – |
| `bus/subscriptions/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `bus/subscriptions` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `bus/subscriptions` | POST | – | – | – | – | ✓ | ✓ | – |
| `classes/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `classes/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `classes` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `classes` | POST | – | – | – | – | ✓ | ✓ | – |
| `dashboard/stats` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `expenses/[id]` | DELETE | – | – | – | ✓ | ✓ | ✓ | – |
| `expenses` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `expenses` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `feeding/attendance` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `feeding/attendance` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `feeding/plans/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `feeding/plans/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `feeding/plans` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `feeding/plans` | POST | – | – | – | – | ✓ | ✓ | – |
| `feeding/subscriptions/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `feeding/subscriptions` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `feeding/subscriptions` | POST | – | – | – | – | ✓ | ✓ | – |
| `fees/assignments` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/assignments` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/late-fees` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/late-fees` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/momo-import/match` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/momo-import` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/payments/[id]/receipt` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/payments/[id]` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/payments/[id]` | PATCH | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/payments` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/payments` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/structures/[id]` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `fees/structures/[id]` | PATCH | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/structures/[id]` | DELETE | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/structures` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `fees/structures` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `fees/student-ledger/[studentId]` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `homework/[id]/attachments` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `homework/[id]/attachments` | PUT | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `homework/[id]` | DELETE | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `homework/[id]/submissions` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `homework/[id]/submissions` | PATCH | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `homework` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `homework` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `messaging/balance` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `messaging/send` | POST | – | – | – | – | ✓ | ✓ | – |
| `messaging/send` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `notifications/send` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `parent/announcements` | GET | – | ✓ | – | – | – | – | – |
| `parent/attendance` | GET | – | ✓ | – | – | – | – | – |
| `parent/behavior` | GET | – | ✓ | – | – | – | – | – |
| `parent/fees` | GET | – | ✓ | – | – | – | – | – |
| `parent/homework` | GET | – | ✓ | – | – | – | – | – |
| `parent/homework/submission` | POST | – | ✓ | – | – | – | – | – |
| `parent/homework/submission` | PUT | – | ✓ | – | – | – | – | – |
| `parent/homework/view` | POST | – | ✓ | – | – | – | – | – |
| `parent/results` | GET | – | ✓ | – | – | – | – | – |
| `parent/students` | GET | – | ✓ | – | – | – | – | – |
| `payroll` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `payroll` | PUT | – | – | – | ✓ | ✓ | ✓ | – |
| `payroll` | POST | – | – | – | ✓ | ✓ | ✓ | – |
| `reports/bus-utilization` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `reports/enrollment` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `reports/fees` | GET | – | – | – | ✓ | ✓ | ✓ | – |
| `schools/lookup` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `schools/me` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `schools/modules` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `schools` | GET | – | – | – | – | – | – | ✓ |
| `schools` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `schools/setup` | POST | – | – | – | – | ✓ | ✓ | – |
| `students/[id]/reset-pin` | POST | – | – | – | – | ✓ | ✓ | – |
| `students/[id]` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `students/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `students/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `students/import` | POST | – | – | – | – | ✓ | ✓ | – |
| `students` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `students` | POST | – | – | – | – | ✓ | ✓ | – |
| `subjects/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `subjects/[id]` | DELETE | – | – | – | – | ✓ | ✓ | – |
| `subjects/assignments` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `subjects/assignments` | PUT | – | – | – | – | ✓ | ✓ | – |
| `subjects` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `subjects` | POST | – | – | – | – | ✓ | ✓ | – |
| `super-admin/plans` | GET | – | – | – | – | – | – | ✓ |
| `super-admin/plans` | POST | – | – | – | – | – | – | ✓ |
| `super-admin/plans` | PATCH | – | – | – | – | – | – | ✓ |
| `super-admin/schools` | GET | – | – | – | – | – | – | ✓ |
| `super-admin/schools` | PATCH | – | – | – | – | – | – | ✓ |
| `super-admin/schools` | DELETE | – | – | – | – | – | – | ✓ |
| `super-admin/stats` | GET | – | – | – | – | – | – | ✓ |
| `super-admin/tax-rates` | GET | – | – | – | – | – | – | ✓ |
| `super-admin/tax-rates` | PUT | – | – | – | – | – | – | ✓ |
| `teachers/[id]/reset-password` | POST | – | – | – | – | ✓ | ✓ | – |
| `teachers/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `teachers/attendance` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `teachers/attendance` | POST | – | – | – | – | ✓ | ✓ | – |
| `teachers/clockin` | POST | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `teachers/me/payslips` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `teachers/me` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `teachers` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `teachers` | POST | – | – | – | – | ✓ | ✓ | – |
| `terms/[id]` | PATCH | – | – | – | – | ✓ | ✓ | – |
| `terms` | GET | – | – | ✓ | ✓ | ✓ | ✓ | – |
| `terms` | POST | – | – | – | – | ✓ | ✓ | – |

Not in the table: `auth/login`, `auth/register`, `auth/logout` (public), `paystack/webhook` (signature), `paystack/initialize` (owner only), `super-admin/bootstrap` (secret).
