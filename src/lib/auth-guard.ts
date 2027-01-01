import { NextResponse } from "next/server";
import { getCurrentUser, getServiceClient } from "./supabase-server";
import { getSchoolModules, type ModuleKey } from "./modules";
import { phoneFilter } from "./phone";

export type StaffAuthContext = {
  userId: string;
  schoolId: string;
  role: string;
};

export type ParentAuthContext = {
  userId: string;
  parentPhone: string;
  /** The parent has not chosen their own PIN yet: a school knows the one they use. */
  pinTemporary: boolean;
};

export type SuperAdminAuthContext = {
  userId: string;
};

type SchoolStatus = { status: string | null };

/** Suspended and disabled schools are closed to everyone, parents included. */
export function isSchoolClosed(school: SchoolStatus | SchoolStatus[] | null | undefined): boolean {
  const status = (Array.isArray(school) ? school[0] : school)?.status;
  return status === "suspended" || status === "disabled";
}

/**
 * PostgREST `or` filter for a parent's children: linked to their login, or
 * listing their phone as a contact, however the school typed the number.
 */
export function parentChildrenFilter(userId: string, parentPhone: string): string {
  return `parent_user_id.eq.${userId},${phoneFilter(parentPhone)}`;
}

const STAFF_ROLES = new Set(["proprietor", "admin", "teacher", "accountant"]);

type AuthUserLike = {
  id: string;
  email?: string | null;
  phone?: string | null;
  app_metadata?: Record<string, unknown> | null;
  user_metadata?: Record<string, unknown> | null;
};

/**
 * Resolve a user's role.
 *
 * Only `app_metadata` counts: it can be written with the service-role key
 * alone. `user_metadata` is chosen by whoever signs up (and editable by the
 * user later), so it must never decide what someone may do. Migration 00007
 * copied the role across for accounts older than that split.
 */
export function resolveRole(user: AuthUserLike): string {
  const role = user.app_metadata?.role;
  return typeof role === "string" ? role : "";
}

/**
 * Whether a login account is one of this school's staff accounts. Check this
 * before changing a login through its `teachers` row: the row alone must not
 * be enough to take over an account of another school, or a parent's.
 */
export function isStaffLoginOf(user: AuthUserLike, schoolId: string): boolean {
  const accountSchool = user.app_metadata?.school_id;
  return STAFF_ROLES.has(resolveRole(user)) && (!accountSchool || accountSchool === schoolId);
}

/**
 * Parents sign in with a synthetic email: parent_<phone>@skuulr.parent
 * (accounts made before the Skooly → Skuulr rename use @skooly.parent).
 */
const PARENT_EMAIL_RE = /^parent_(.+)@(?:skuulr|skooly)\.parent$/i;

/**
 * Require an authenticated staff user (proprietor, admin, teacher).
 * Returns context with their school_id, or a 401/403 Response.
 *
 * The school is always resolved from the user's `teachers` row (written only
 * by the server), never from user-editable metadata, so a user cannot point
 * themselves at another school. Suspended/terminated staff and suspended or
 * disabled schools are refused.
 */
export async function requireStaff(): Promise<StaffAuthContext | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const role = resolveRole(user);
  if (!STAFF_ROLES.has(role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const db = getServiceClient();
  const { data: teacher } = await db
    .from("teachers")
    .select("school_id, status, school:schools(status)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  const row = teacher as {
    school_id: string | null;
    status: string | null;
    school: { status: string | null } | { status: string | null }[] | null;
  } | null;

  const schoolId = row?.school_id ?? undefined;
  if (!row || !schoolId) {
    return NextResponse.json({ error: "No school associated with your account" }, { status: 403 });
  }

  if (row.status === "suspended" || row.status === "terminated") {
    return NextResponse.json(
      { error: "Your account has been deactivated. Please contact your school administrator.", code: "staff_inactive" },
      { status: 403 }
    );
  }

  if (isSchoolClosed(row.school)) {
    return NextResponse.json(
      { error: "This school's account is suspended. Please contact Skuulr support.", code: "school_suspended" },
      { status: 403 }
    );
  }

  // Mirror role + school into app_metadata for accounts created before that
  // was done at sign-up, so RLS and later requests use the trusted copy.
  if (user.app_metadata?.role !== role || user.app_metadata?.school_id !== schoolId) {
    try {
      await db.auth.admin.updateUserById(user.id, {
        app_metadata: { ...(user.app_metadata ?? {}), role, school_id: schoolId },
      });
    } catch {
      /* best effort */
    }
  }

  return { userId: user.id, schoolId, role };
}

/** True when the staff member may manage school-wide data (not plain teachers). */
export function isSchoolAdmin(role: string): boolean {
  return role === "proprietor" || role === "admin";
}

/** Owners, admins and accountants: may handle fees, expenses and payroll. */
export function isFinanceStaff(role: string): boolean {
  return isSchoolAdmin(role) || role === "accountant";
}

/**
 * Require someone who handles the school's money (owner, admin or accountant).
 */
export async function requireFinance(): Promise<StaffAuthContext | NextResponse> {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  if (!isFinanceStaff(auth.role)) {
    return NextResponse.json({ error: "Only the school's admins or accountant can do this" }, { status: 403 });
  }
  return auth;
}

/**
 * Require a proprietor/admin of a school. Teachers get a 403.
 */
export async function requireSchoolAdmin(): Promise<StaffAuthContext | NextResponse> {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  if (!isSchoolAdmin(auth.role)) {
    return NextResponse.json({ error: "Only a school admin can do this" }, { status: 403 });
  }
  return auth;
}

/**
 * Require an authenticated staff user whose school's plan includes a given
 * module. Returns the staff context, or a 401/403 Response (403 with an
 * upgrade hint when the module is not in their plan).
 */
export async function requireStaffModule(
  moduleKey: ModuleKey
): Promise<StaffAuthContext | NextResponse> {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;

  const modules = await getSchoolModules(auth.schoolId);
  if (!modules.includes(moduleKey)) {
    return NextResponse.json(
      { error: "This module is not included in your subscription plan.", code: "module_not_in_plan", module: moduleKey },
      { status: 403 }
    );
  }
  return auth;
}

/** requireStaffModule for the school's money: owners, admins and accountants. */
export async function requireFinanceModule(
  moduleKey: ModuleKey
): Promise<StaffAuthContext | NextResponse> {
  const auth = await requireFinance();
  return auth instanceof NextResponse ? auth : requireStaffModule(moduleKey);
}

/**
 * Require an authenticated parent user.
 * Returns context with their phone number, or a 401/403 Response.
 *
 * The phone is taken from the parent's synthetic login email (set by the
 * server and not changeable without confirming the new address), never from
 * user-editable metadata.
 */
export async function requireParent(): Promise<ParentAuthContext | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (resolveRole(user) !== "parent") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const fromEmail = user.email?.match(PARENT_EMAIL_RE)?.[1] ?? null;
  // Used inside PostgREST filters: drop anything that could end the value.
  const parentPhone = (fromEmail || user.phone || "").replace(/[\s,()"\\]+/g, "");
  if (!parentPhone) {
    return NextResponse.json({ error: "No phone number associated with account" }, { status: 400 });
  }

  return { userId: user.id, parentPhone, pinTemporary: user.app_metadata?.pin_temporary !== false };
}

/**
 * Require a super-admin user.
 * Checks the super_admins table for a matching email.
 */
export async function requireSuperAdmin(): Promise<SuperAdminAuthContext | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const userEmail = user.email?.toLowerCase().trim() ?? "";

  // Accept the hardcoded platform owner email from env (no DB lookup needed).
  const envEmail = (process.env.SUPER_ADMIN_EMAIL ?? "").toLowerCase().trim();
  if (envEmail && userEmail === envEmail) {
    return { userId: user.id };
  }

  // Also accept any row in the super_admins table.
  const db = getServiceClient();
  const { data: superAdmin } = await db
    .from("super_admins")
    .select("id")
    .eq("email", userEmail)
    .maybeSingle();

  if (!superAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return { userId: user.id };
}

/**
 * Verify that a student belongs to the given parent (by user_id or phone number)
 * and that their school is open.
 * Used to prevent IDOR on parent API routes.
 */
export async function verifyParentOwnsStudent(
  studentId: string,
  userId: string,
  parentPhone: string
): Promise<boolean> {
  const db = getServiceClient();
  const { data } = await db
    .from("students")
    .select("id, school:schools(status)")
    .eq("id", studentId)
    .or(parentChildrenFilter(userId, parentPhone))
    .eq("status", "active")
    .maybeSingle();
  return !!data && !isSchoolClosed((data as unknown as { school: SchoolStatus | null }).school);
}

/**
 * Verify that a student belongs to the given school.
 */
export async function verifyStudentBelongsToSchool(
  studentId: string,
  schoolId: string
): Promise<boolean> {
  const db = getServiceClient();
  const { data } = await db
    .from("students")
    .select("id")
    .eq("id", studentId)
    .eq("school_id", schoolId)
    .maybeSingle();
  return !!data;
}

/**
 * Verify that a class belongs to the given school.
 */
export async function verifyClassBelongsToSchool(
  classId: string,
  schoolId: string
): Promise<boolean> {
  const db = getServiceClient();
  const { data } = await db
    .from("classes")
    .select("id")
    .eq("id", classId)
    .eq("school_id", schoolId)
    .maybeSingle();
  return !!data;
}

/** 403 response unless the staff context is an owner/admin; null when allowed. */
export function forbidUnlessAdmin(auth: { role: string }): NextResponse | null {
  if (isSchoolAdmin(auth.role)) return null;
  return NextResponse.json({ error: "Only the school owner or an admin can do this." }, { status: 403 });
}
