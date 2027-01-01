import { NextRequest, NextResponse } from "next/server";
import { requireStaffModule } from "@/lib/auth-guard";
import { matchSheet, type SheetPupil, type SheetRow } from "@/lib/score-sheet";

export const runtime = "nodejs";

/**
 * POST /api/academics/scores/upload
 *
 * Accepts a multipart/form-data body with:
 *   - image: File  (photo of the handwritten score sheet)
 *   - roster: JSON string — [{ id, first_name, last_name, admission_number }]
 *   - max_score: number
 *
 * Only the photo goes to Gemini, which reads the rows off it. The class list
 * stays here, where the rows are matched to pupils.
 */
export async function POST(request: NextRequest) {
  const auth = await requireStaffModule("academics");
  if (auth instanceof NextResponse) return auth;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "AI score scanning is not configured. Add GEMINI_API_KEY to enable it." },
      { status: 501 }
    );
  }

  try {
    const form = await request.formData();
    const file = form.get("image") as File | null;
    const rosterRaw = form.get("roster") as string | null;
    const maxScore = Number(form.get("max_score") ?? 100);

    if (!file) return NextResponse.json({ error: "No image uploaded" }, { status: 400 });
    if (!rosterRaw) return NextResponse.json({ error: "Roster is required" }, { status: 400 });

    const roster = JSON.parse(rosterRaw) as SheetPupil[];

    if (roster.length === 0) {
      return NextResponse.json({ error: "Roster is empty" }, { status: 400 });
    }

    // Convert uploaded file to base64 for Gemini.
    const bytes = await file.arrayBuffer();
    const base64 = Buffer.from(bytes).toString("base64");
    const mimeType = file.type || "image/jpeg";

    const prompt = `You are reading a handwritten school score sheet from a photo. Scores are out of ${maxScore}.

Copy every row as written. Return ONLY valid JSON in this exact format — no markdown, no explanation:
{
  "rows": [
    { "name": "<name as written, or null>", "admission_number": "<admission number as written, or null>", "score": <number or null> }
  ]
}

Rules:
- Only include rows you can actually see in the image. Never guess a name.
- If a score cell is blank or illegible, set score to null.`;

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(process.env.GEMINI_MODEL || "gemini-2.5-flash")}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: mimeType, data: base64 } },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,    // low — we want precise extraction
            maxOutputTokens: 8192,
          },
        }),
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text();
      console.error("Gemini error:", errText);
      return NextResponse.json({ error: "AI service error. Please try again or enter scores manually." }, { status: 502 });
    }

    const geminiJson = await geminiRes.json();
    const rawText: string = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";

    // Strip markdown fences if Gemini added them despite instructions.
    const cleaned = rawText.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();

    let parsed: { rows?: SheetRow[] };
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      console.error("Gemini did not return JSON");
      return NextResponse.json(
        { error: "Could not read the image. Make sure the photo is clear and well-lit, then try again." },
        { status: 422 }
      );
    }

    const { scores, unmatched } = matchSheet(Array.isArray(parsed.rows) ? parsed.rows : [], roster, maxScore);
    return NextResponse.json({ scores, unmatched, total_detected: scores.length });
  } catch (err) {
    console.error("Upload route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
