import { NextRequest, NextResponse } from "next/server";
import { ensureParentAccount, parentPinPassword, phoneVariants } from "@/lib/parent-account";
import { createSupabaseServerClient, getServiceClient } from "@/lib/supabase-server";
import { resolveRole } from "@/lib/auth-guard";
import type { Teachers } from "@/lib/database.types";

export const runtime = "nodejs";

/**
 * POST /api/auth/login
 *
 * Authenticate a user and create a session.
 *
 * Request body (staff):
 *   { email: string, password: string, loginAs: "staff" }
 *
 * Request body (parent):
 *   { phone: string, pin: string, loginAs: "parent" }
 *
 * Response:
 *   { user: object, session: object }
 *   - user includes: id, email, role, school_id, profile metadata
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { loginAs = "staff" } = body;

    if (loginAs === "parent") {
      return handleParentLogin(body);
    }

    return handleStaffLogin(body);
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "An unexpected error occurred. Please try again." },
      { status: 500 }
    );
  }
}

/**
 * Handle staff login (proprietor, admin, teacher) via email + password.
 */
async function handleStaffLogin(body: Record<string, unknown>) {
  const { email, password } = body as {
    email?: string;
    password?: string;
  };

  // ─── Input validation ───
  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required." },
      { status: 400 }
    );
  }

  const emailStr = (email as string).trim().toLowerCase();
  if (!emailStr.includes("@")) {
    return NextResponse.json(
      { error: "Please enter a valid email address." },
      { status: 400 }
    );
  }

  if (password.length < 6) {
    return NextResponse.json(
      { error: "Invalid credentials." },
      { status: 401 }
    );
  }

  // ─── Authenticate via Supabase Auth ───
  const supabase = await createSupabaseServerClient();
  const db = getServiceClient();

  const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
    email: emailStr,
    password: password as string,
  });

  if (authError) {
    const message =
      authError.message === "Invalid login credentials"
        ? "Invalid email or password. Please try again."
        : authError.message;

    return NextResponse.json({ error: message }, { status: 401 });
  }

  const { user, session } = authData;

  if (!user) {
    return NextResponse.json(
      { error: "Authentication failed. Please try again." },
      { status: 401 }
    );
  }

  // ─── Check user role — must be staff ───
  const role = resolveRole(user) || undefined;

  if (!role) {
    await supabase.auth.signOut();
    return NextResponse.json(
      { error: "This account isn't linked to a school. Please contact your school administrator." },
      { status: 403 }
    );
  }

  if (role === "parent") {
    // This user exists but is a parent — redirect to parent flow
    await supabase.auth.signOut();
    return NextResponse.json(
      { error: "This account is registered as a parent. Please use the Parent Login option." },
      { status: 403 }
    );
  }

  // ─── Refuse staff of suspended/disabled schools ───
  {
    const { data: staffRow } = await db
      .from("teachers")
      .select("school:schools(status)")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle();
    const schoolRaw = (staffRow as { school: { status: string | null } | { status: string | null }[] | null } | null)?.school;
    const schoolStatus = (Array.isArray(schoolRaw) ? schoolRaw[0] : schoolRaw)?.status;
    if (schoolStatus === "suspended" || schoolStatus === "disabled") {
      await supabase.auth.signOut();
      return NextResponse.json(
        { error: "This school's account is suspended. Please contact Skuulr support." },
        { status: 403 }
      );
    }
  }

  // ─── Fetch profile based on role ───
  let profile: Record<string, unknown> | null = null;

  if (role === "proprietor") {
    // Proprietors are the school owners — fetch school info
    const { data: owner } = await db.from("teachers").select("school_id").eq("user_id", user.id).limit(1).maybeSingle();
    const { data: school } = await db
      .from("schools")
      .select("id, name, logo_url, subscription_plan")
      .eq("id", (owner as { school_id: string } | null)?.school_id ?? user.app_metadata?.school_id ?? "")
      .maybeSingle();

    const schoolData = school as unknown as { id: string; name: string | null; logo_url: string | null; subscription_plan: string | null } | null;
    profile = schoolData ? { id: schoolData.id, name: schoolData.name, logo_url: schoolData.logo_url, subscription_plan: schoolData.subscription_plan } : null;
  } else if (role === "admin" || role === "teacher" || role === "accountant") {
    const { data: teacher } = await db
      .from("teachers")
      .select("id, first_name, last_name, phone, school_id, status")
      .eq("user_id", user.id)
      .maybeSingle();

    if (teacher) {
      const t = teacher as unknown as Teachers;

      if (t.status === "suspended" || t.status === "terminated") {
        await supabase.auth.signOut();
        return NextResponse.json(
          { error: "Your account has been deactivated. Please contact your school administrator." },
          { status: 403 }
        );
      }

      // Fetch school info
      const schoolId = t.school_id;
      let schoolName: string | null = null;
      let schoolLogo: string | null = null;
      let subPlan: string | null = null;
      if (schoolId) {
        const { data: school } = await db
          .from("schools")
          .select("id, name, logo_url, subscription_plan")
          .eq("id", schoolId)
          .maybeSingle();
        if (school) {
          const s = school as unknown as { name: string; logo_url: string | null; subscription_plan: string | null };
          schoolName = s.name;
          schoolLogo = s.logo_url;
          subPlan = s.subscription_plan;
        }
      }

      profile = {
        id: t.id,
        first_name: t.first_name,
        last_name: t.last_name,
        phone: t.phone,
        school_id: t.school_id,
        status: t.status,
        school_name: schoolName,
        school_logo: schoolLogo,
        subscription_plan: subPlan,
      };
    }
  }

  // ─── Check if super admin ───
  const userEmail = user.email?.toLowerCase().trim() ?? "";
  const envEmail = (process.env.SUPER_ADMIN_EMAIL ?? "").toLowerCase().trim();

  let isSuperAdmin = !!(envEmail && userEmail === envEmail);
  if (!isSuperAdmin) {
    const { data: superAdmin } = await db
      .from("super_admins")
      .select("id, role")
      .eq("email", userEmail)
      .maybeSingle();
    isSuperAdmin = !!superAdmin;
  }
  const finalRole = isSuperAdmin ? "super_admin" : role;

  // ─── Return user and session ───
  return NextResponse.json({
    user: {
      id: user.id,
      email: user.email,
      role: finalRole,
      is_super_admin: isSuperAdmin,
      super_admin_role: isSuperAdmin ? "super_admin" : null,
      profile,
    },
    session: {
      access_token: session?.access_token,
      refresh_token: session?.refresh_token,
      expires_at: session?.expires_at,
    },
  });
}

/**
 * Handle parent login via phone number + PIN.
 *
 * Parent accounts use a synthetic email (phone@skuulr.parent) as the
 * Supabase Auth identifier, with the PIN as their password.
 */
async function handleParentLogin(body: Record<string, unknown>) {
  const { phone, pin } = body as {
    phone?: string;
    pin?: string;
  };

  // ─── Input validation ───
  if (!phone || !pin) {
    return NextResponse.json(
      { error: "Phone number and PIN are required." },
      { status: 400 }
    );
  }

  const phoneStr = String(phone).trim().replace(/\s+/g, "");
  if (phoneStr.replace(/\D/g, "").length < 9) {
    return NextResponse.json(
      { error: "Please enter a valid phone number (e.g., 024XXXXXXX)." },
      { status: 400 }
    );
  }

  if (pin.length < 4) {
    return NextResponse.json(
      { error: "PIN must be at least 4 digits." },
      { status: 400 }
    );
  }

  // ─── Construct parent email for Supabase Auth lookup ───
  const parentEmail = `parent_${phoneStr}@skuulr.parent`;

  const supabase = await createSupabaseServerClient();

  // The school may have saved the number as 024…, +23324… or 23324…; find the
  // family's actual login account whichever way it was typed.
  const variants = phoneVariants(phoneStr);
  const local = variants.find((v) => v.startsWith("0")) ?? variants[0];
  const quoted = variants.map((v) => `"${v}"`).join(",");
  const admin = getServiceClient();
  // Main contact first: where the number is only a child's second contact, the
  // linked login belongs to the other parent.
  let linkedId: string | null = null;
  for (const column of ["parent_primary_phone", "parent_secondary_phone"]) {
    const { data: linked } = await admin
      .from("students")
      .select("parent_user_id")
      .in(column, variants)
      .not("parent_user_id", "is", null)
      .limit(1)
      .maybeSingle();
    linkedId = (linked as { parent_user_id: string | null } | null)?.parent_user_id ?? null;
    if (linkedId) break;
  }
  let knownEmail: string | null = null;
  if (linkedId) {
    const { data: u } = await admin.auth.admin.getUserById(linkedId);
    knownEmail = u?.user?.email ?? null;
  }

  // Current accounts store a derived password; older ones the bare PIN, and
  // the oldest use the pre-rename @skooly.parent domain.
  const emails = knownEmail ? [knownEmail] : [parentEmail, `parent_${phoneStr}@skooly.parent`];
  const attempts = emails.flatMap((email) => [
    { email, password: parentPinPassword(pin) },
    { email, password: pin },
  ]);
  let authData: Awaited<ReturnType<typeof supabase.auth.signInWithPassword>>["data"] = { user: null, session: null };
  let authError: unknown = new Error("not attempted");
  for (const creds of attempts) {
    const res = await supabase.auth.signInWithPassword(creds);
    if (!res.error) {
      authData = res.data;
      authError = null;
      break;
    }
  }

  // Families enrolled while parent-account creation was broken have students
  // but no login. Create it now, on the default PIN (the phone's last 4
  // digits) — exactly the account enrolment should have made.
  if (authError && !linkedId && pin === local.slice(-4)) {
    const { data: orphans } = await admin
      .from("students")
      .select("id, first_name, last_name, parent_primary_phone, parent_secondary_phone")
      .eq("status", "active")
      .is("parent_user_id", null)
      .or(`parent_primary_phone.in.(${quoted}),parent_secondary_phone.in.(${quoted})`);
    const kids = (orphans ?? []) as Array<{ id: string; first_name: string; last_name: string; parent_primary_phone: string | null; parent_secondary_phone: string | null }>;
    if (kids.length > 0) {
      const stored = variants.find((v) => kids.some((k) => k.parent_primary_phone === v || k.parent_secondary_phone === v)) ?? local;
      const made = await ensureParentAccount(stored, `Parent of ${kids[0].first_name} ${kids[0].last_name}`);
      if (made.userId) {
        // Only where this is the main contact; a second contact still sees the
        // child by phone number without taking over its login.
        const own = kids.filter((k) => k.parent_primary_phone && variants.includes(k.parent_primary_phone)).map((k) => k.id);
        if (own.length) await admin.from("students").update({ parent_user_id: made.userId }).in("id", own);
        const { data: u } = await admin.auth.admin.getUserById(made.userId);
        if (u?.user?.email) {
          const res = await supabase.auth.signInWithPassword({ email: u.user.email, password: parentPinPassword(pin) });
          if (!res.error) {
            authData = res.data;
            authError = null;
          }
        }
      }
    }
  }

  if (authError) {
    return NextResponse.json(
      { error: "Invalid phone number or PIN. Please try again." },
      { status: 401 }
    );
  }

  const { user, session } = authData;

  if (!user) {
    return NextResponse.json(
      { error: "Authentication failed. Please try again." },
      { status: 401 }
    );
  }

  // ─── Verify role is parent ───
  const role = resolveRole(user) || undefined;

  if (role !== "parent") {
    await supabase.auth.signOut();
    return NextResponse.json(
      { error: "This account is not registered as a parent." },
      { status: 403 }
    );
  }

  // ─── Fetch children for this parent ───
  const { data: children } = await admin
    .from("students")
    .select("id, first_name, last_name, admission_number, class_id, school_id")
    .or(`parent_user_id.eq.${user.id},parent_primary_phone.in.(${quoted}),parent_secondary_phone.in.(${quoted})`)
    .eq("status", "active");

  // ─── Fetch school info from first child's school ───
  let schoolName: string | null = null;
  let schoolLogo: string | null = null;

  if (children && children.length > 0) {
    const child = children[0] as unknown as { school_id: string };
    const { data: school } = await admin
      .from("schools")
      .select("name, logo_url")
      .eq("id", child.school_id)
      .maybeSingle();

    if (school) {
      const s = school as unknown as { name: string | null; logo_url: string | null };
      schoolName = s.name;
      schoolLogo = s.logo_url;
    }
  }

  // Create a kid-friendly profile summary
  const childrenSummary = (children ?? []).map((child) => {
    const c = child as unknown as {
      id: string;
      first_name: string;
      last_name: string;
      admission_number: string | null;
      class_id: string | null;
    };
    return {
      id: c.id,
      name: `${c.first_name} ${c.last_name}`,
      admissionNumber: c.admission_number,
      className: c.class_id, // class name would require a separate query
    };
  });

  return NextResponse.json({
    user: {
      id: user.id,
      phone: phoneStr,
      role: "parent",
      profile: {
        phone: phoneStr,
        children: childrenSummary,
        school_name: schoolName,
        school_logo: schoolLogo,
      },
    },
    session: {
      access_token: session?.access_token,
      refresh_token: session?.refresh_token,
      expires_at: session?.expires_at,
    },
  });
}
