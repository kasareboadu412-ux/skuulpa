import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { fetchAll } from "@/lib/fetch-all";
import { requireSchoolAdmin, requireStaff, verifyClassBelongsToSchool } from "@/lib/auth-guard";
import { checkStudentLimit } from "@/lib/plan-limits";

const CREATE_FIELDS = [
  "first_name", "last_name", "dob", "class_id", "parent_primary_phone",
  "parent_secondary_phone", "parent_email", "enrollment_date", "medical_info",
  "profile_photo_url",
] as const;
import { ensureParentAccount, normalizeParentPhone } from "@/lib/parent-account";
import { applyCurrentTermClassFees } from "@/lib/apply-fees";
import { generateAdmissionNumber } from "@/lib/admission";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const class_id = searchParams.get("class_id");
    const status = searchParams.get("status");
    // These characters have meaning inside a PostgREST filter.
    const search = searchParams.get("search")?.replace(/[,()"\\]/g, " ").trim();

    let query = supabase
      .from("students")
      .select("*, class:classes(*)")
      .eq("school_id", schoolId);

    if (class_id) query = query.eq("class_id", class_id);
    if (status) query = query.eq("status", status);
    if (search) {
      query = query.or(
        `first_name.ilike.%${search}%,last_name.ilike.%${search}%,admission_number.ilike.%${search}%,parent_primary_phone.ilike.%${search}%`
      );
    }

    query = query.order("created_at", { ascending: false }).order("id");
    const { data, error } = await fetchAll((from, to) => query.range(from, to));
    if (error) return NextResponse.json({ error: "Failed to fetch students" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const raw = await request.json();

    // Only accept known columns — never school_id, parent_user_id, status, etc.
    const body: Record<string, unknown> = {};
    for (const k of CREATE_FIELDS) {
      if (raw[k] !== undefined && raw[k] !== "") body[k] = raw[k];
    }
    for (const k of ["parent_primary_phone", "parent_secondary_phone"] as const) {
      if (typeof body[k] === "string") body[k] = normalizeParentPhone(body[k] as string);
    }
    body.admission_number = raw.admission_number;

    if (body.class_id && !(await verifyClassBelongsToSchool(String(body.class_id), schoolId))) {
      return NextResponse.json({ error: "Class not found" }, { status: 404 });
    }

    const limitError = await checkStudentLimit(schoolId);
    if (limitError) return NextResponse.json({ error: limitError, code: "plan_limit" }, { status: 403 });

    // Auto-assign an admission number when none was provided.
    let admissionNumber =
      typeof body.admission_number === "string" ? body.admission_number.trim() : "";
    if (!admissionNumber) {
      admissionNumber = await generateAdmissionNumber(supabase, schoolId);
    }

    const { data, error } = await supabase
      .from("students")
      .insert([{ ...body, school_id: schoolId, admission_number: admissionNumber || null }])
      .select("*, class:classes(*)")
      .single();

    if (error?.code === "23505") {
      return NextResponse.json({ error: `Admission number ${admissionNumber} is already used at your school` }, { status: 409 });
    }
    if (error) {
      console.error("Students POST error:", error);
      return NextResponse.json({ error: error.message || "Failed to create student", code: error.code }, { status: 400 });
    }

    // Provision a parent login account so the parent can access the portal.
    let parentLogin: { phone: string; pin: string } | null = null;
    const parentPhone = (data as { parent_primary_phone: string | null }).parent_primary_phone;
    if (parentPhone) {
      const parentName = `Parent of ${(data as { first_name: string }).first_name} ${(data as { last_name: string }).last_name}`;
      const result = await ensureParentAccount(parentPhone, parentName);
      if (result.userId) {
        const admin = getServiceClient();
        await admin
          .from("students")
          .update({ parent_user_id: result.userId })
          .eq("id", (data as { id: string }).id);
        if (result.created && result.pin) {
          parentLogin = { phone: parentPhone, pin: result.pin };
        }
      }
    }

    // Auto-apply the current term's class fees to the new student.
    const fees = await applyCurrentTermClassFees(
      schoolId,
      (data as { id: string }).id,
      (data as { class_id: string | null }).class_id
    );

    return NextResponse.json(
      { data, parent_login: parentLogin, fees_applied: fees.count },
      { status: 201 }
    );
  } catch (err) {
    console.error("Students POST exception:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Internal server error" }, { status: 500 });
  }
}
