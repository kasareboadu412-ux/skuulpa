import { NextResponse } from "next/server";
import { requireSchoolAdmin } from "@/lib/auth-guard";
import { lateFees } from "@/lib/fee-deadlines";

export const runtime = "nodejs";

/** GET /api/fees/late-fees — who would be charged this term's late fee. */
export async function GET() {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json({ data: await lateFees(auth.schoolId, false) });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** POST /api/fees/late-fees — charge the late fee to everyone still owing. */
export async function POST() {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  try {
    const run = await lateFees(auth.schoolId, true);
    if (!run.term) return NextResponse.json({ error: "No current term is set" }, { status: 400 });
    if (run.amount <= 0) return NextResponse.json({ error: "Set a late fee amount in Settings → Fee Settings first" }, { status: 400 });
    if (!run.due) return NextResponse.json({ error: `Fees aren't overdue yet — they're due on ${run.term.due_date}` }, { status: 400 });
    return NextResponse.json({ data: run });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
