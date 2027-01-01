import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { isSchoolClosed, parentChildrenFilter, requireParent } from "@/lib/auth-guard";

export const runtime = "nodejs";

/**
 * GET /api/parent/students — the signed-in parent's active children.
 *
 * A child belongs to the parent when it is linked to their login
 * (parent_user_id) OR lists their phone as primary/secondary contact, so a
 * parent who is the second contact on a sibling still sees that child.
 */
export async function GET() {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { userId, parentPhone, pinTemporary } = auth;

  try {
    const supabase = getServiceClient();

    const { data, error } = await supabase
      .from("students")
      .select(`
        id,
        first_name,
        last_name,
        admission_number,
        dob,
        status,
        profile_photo_url,
        medical_info,
        class_id,
        home_school:schools(status),
        class:class_id (
          id,
          name,
          school:school_id (
            id,
            name,
            logo_url,
            phone,
            email,
            address
          )
        )
      `)
      .or(
        parentChildrenFilter(userId, parentPhone)
      )
      .eq("status", "active")
      .order("first_name", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const students = ((data ?? []) as unknown as Array<{ home_school: { status: string | null } | null }>)
      .filter((s) => !isSchoolClosed(s.home_school))
      .map(({ home_school: _school, ...student }) => student);
    return NextResponse.json({ students, pin_temporary: pinTemporary });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
