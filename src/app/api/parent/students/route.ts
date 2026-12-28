import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireParent } from "@/lib/auth-guard";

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
  const { userId, parentPhone } = auth;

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
        `parent_user_id.eq.${userId},parent_primary_phone.eq.${parentPhone},parent_secondary_phone.eq.${parentPhone}`
      )
      .eq("status", "active")
      .order("first_name", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ students: data ?? [] });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
