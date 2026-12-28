import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-guard";
import { getServiceClient } from "@/lib/supabase-server";
import { myTeacherId } from "@/lib/school-refs";
import { payslipFromExpense } from "@/lib/payslip-print";

export const runtime = "nodejs";

/** GET /api/teachers/me/payslips — the signed-in staff member's posted payslips, newest first. */
export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  try {
    const teacherId = await myTeacherId(auth.userId, auth.schoolId);
    if (!teacherId) return NextResponse.json({ data: [], school_name: null });
    const db = getServiceClient();
    const [{ data: rows }, { data: school }] = await Promise.all([
      db
        .from("expenses")
        .select("date, description")
        .eq("school_id", auth.schoolId)
        .eq("category", "salary")
        .like("description", `%"teacher_id":"${teacherId}"%`)
        .order("date", { ascending: false })
        .limit(120),
      db.from("schools").select("name").eq("id", auth.schoolId).maybeSingle(),
    ]);
    const slips = ((rows ?? []) as Array<{ date: string; description: string }>)
      .map((r) => ({ date: r.date, slip: payslipFromExpense(r.description, r.date) }))
      .filter((r) => r.slip && r.slip.teacher_id === teacherId)
      .map((r) => ({ ...r.slip!, paid_on: r.date }));
    return NextResponse.json({ data: slips, school_name: (school as { name: string } | null)?.name ?? null });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
