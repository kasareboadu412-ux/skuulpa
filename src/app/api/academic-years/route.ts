import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, requireSchoolAdmin } from "@/lib/auth-guard";
import { billStudentsForTerm, setCurrentTerm } from "@/lib/terms";

export const runtime = "nodejs";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /api/academic-years — the school's years, each with its terms. */
export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;

  try {
    const db = getServiceClient();
    const { data, error } = await db
      .from("academic_years")
      .select("id, name, start_date, end_date, is_current, terms(id, name, start_date, end_date, is_current)")
      .eq("school_id", auth.schoolId)
      .order("start_date", { ascending: false });
    if (error) return NextResponse.json({ error: "Failed to load academic years" }, { status: 400 });

    type Term = { start_date: string };
    const years = (data ?? []).map((y) => ({
      ...y,
      terms: [...((y.terms ?? []) as Term[])].sort((a, b) => a.start_date.localeCompare(b.start_date)),
    }));
    return NextResponse.json({ data: years });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/academic-years — start a new academic year.
 * Body: { name, start_date, end_date, terms: [{ name, start_date, end_date }],
 *         make_first_current?: boolean, bill_students?: boolean }
 */
export async function POST(request: NextRequest) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const body = await request.json();
    const name = String(body.name ?? "").trim();
    const { start_date, end_date } = body;
    const terms = Array.isArray(body.terms) ? body.terms : [];

    if (!name || !DATE_RE.test(start_date ?? "") || !DATE_RE.test(end_date ?? "")) {
      return NextResponse.json({ error: "Name, start date and end date are required" }, { status: 400 });
    }
    if (end_date <= start_date) {
      return NextResponse.json({ error: "The year must end after it starts" }, { status: 400 });
    }
    if (terms.length === 0) {
      return NextResponse.json({ error: "Add at least one term" }, { status: 400 });
    }
    for (const t of terms) {
      if (!String(t.name ?? "").trim() || !DATE_RE.test(t.start_date ?? "") || !DATE_RE.test(t.end_date ?? "")) {
        return NextResponse.json({ error: "Every term needs a name, start date and end date" }, { status: 400 });
      }
      if (t.end_date <= t.start_date) {
        return NextResponse.json({ error: `${t.name} must end after it starts` }, { status: 400 });
      }
    }

    const db = getServiceClient();
    const { data: clash } = await db
      .from("academic_years").select("id").eq("school_id", schoolId).eq("name", name).maybeSingle();
    if (clash) return NextResponse.json({ error: `Academic year ${name} already exists` }, { status: 409 });

    const { data: year, error: yearError } = await db
      .from("academic_years")
      .insert({ school_id: schoolId, name, start_date, end_date, is_current: false })
      .select("id")
      .single();
    if (yearError || !year) return NextResponse.json({ error: "Failed to create academic year" }, { status: 400 });

    const { data: createdTerms, error: termsError } = await db
      .from("terms")
      .insert(
        terms.map((t: { name: string; start_date: string; end_date: string }) => ({
          academic_year_id: year.id,
          name: String(t.name).trim(),
          start_date: t.start_date,
          end_date: t.end_date,
          is_current: false,
        }))
      )
      .select("id, start_date");
    if (termsError || !createdTerms) {
      await db.from("academic_years").delete().eq("id", year.id);
      return NextResponse.json({ error: "Failed to create terms" }, { status: 400 });
    }

    let billing: { created: number; students: number } | null = null;
    if (body.make_first_current) {
      const first = [...createdTerms].sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
      const { previousTermId } = await setCurrentTerm(schoolId, first.id);
      if (body.bill_students) billing = await billStudentsForTerm(schoolId, previousTermId, first.id);
    }

    return NextResponse.json({ data: { id: year.id }, billing }, { status: 201 });
  } catch (err) {
    console.error("Create academic year error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
