import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireSchoolAdmin } from "@/lib/auth-guard";
import { billStudentsForTerm, findCurrentTermId, getSchoolTerm, setCurrentTerm } from "@/lib/terms";

export const runtime = "nodejs";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * PATCH /api/terms/[id]
 * Body (all optional): name, start_date, end_date,
 *   make_current: true      — make this the school's current term
 *   bill_students: boolean  — with make_current, charge students for it
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const db = getServiceClient();

    const term = await getSchoolTerm(db, schoolId, id);
    if (!term) return NextResponse.json({ error: "Term not found" }, { status: 404 });

    const update: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return NextResponse.json({ error: "Term name is required" }, { status: 400 });
      update.name = name;
    }
    for (const k of ["start_date", "end_date"] as const) {
      if (body[k] === undefined) continue;
      if (!DATE_RE.test(String(body[k]))) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
      update[k] = body[k];
    }
    const start = (update.start_date as string) ?? term.start_date;
    const end = (update.end_date as string) ?? term.end_date;
    if (end <= start) return NextResponse.json({ error: "The term must end after it starts" }, { status: 400 });

    if (Object.keys(update).length > 0) {
      const { error } = await db.from("terms").update(update).eq("id", id);
      if (error) return NextResponse.json({ error: "Failed to update term" }, { status: 400 });
    }

    let billing: { created: number; students: number } | null = null;
    if (body.make_current) {
      const wasCurrent = (await findCurrentTermId(db, schoolId)) === id;
      const { previousTermId } = await setCurrentTerm(schoolId, id);
      if (body.bill_students && !wasCurrent) {
        billing = await billStudentsForTerm(schoolId, previousTermId, id);
      }
    }

    const fresh = await getSchoolTerm(db, schoolId, id);
    return NextResponse.json({ data: fresh, billing });
  } catch (err) {
    console.error("Update term error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
