import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireSuperAdmin } from "@/lib/auth-guard";
import { phoneVariants, resetParentPin } from "@/lib/parent-account";

export const runtime = "nodejs";

/**
 * POST /api/super-admin/reset-parent-pin  body: { phone }
 * For parents with children at more than one school, whose PIN no single
 * school may reset. Returns the new PIN once.
 */
export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    const phone = String((await request.json()).phone ?? "");
    if (phone.replace(/\D/g, "").length < 9) return NextResponse.json({ error: "Enter the parent's phone number" }, { status: 400 });
    const { data: children, error } = await getServiceClient()
      .from("students")
      .select("first_name, last_name, parent_primary_phone, school:schools(name)")
      .in("parent_primary_phone", phoneVariants(phone))
      .eq("status", "active");
    if (error) return NextResponse.json({ error: "Failed to look up the number" }, { status: 400 });
    if (!children.length) return NextResponse.json({ error: "No active pupil has this number as their main contact" }, { status: 404 });

    const list = children as unknown as Array<{ first_name: string; last_name: string; parent_primary_phone: string; school: { name: string } | null }>;
    const result = await resetParentPin(list[0].parent_primary_phone, `Parent of ${list[0].first_name} ${list[0].last_name}`);
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({
      data: { phone: list[0].parent_primary_phone, pin: result.pin, children: list.map((c) => `${c.first_name} ${c.last_name} (${c.school?.name ?? "—"})`) },
    });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
