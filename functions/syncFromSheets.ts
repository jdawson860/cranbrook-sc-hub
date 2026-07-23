import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';

const SHEET_ID = "1_6BgfNQzfoxxRwf9oAYkto0FBX8ihUZgDFe3CRE-Xuk";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

async function getSheetRows(token: string, sheetName: string, maxRows = 3000): Promise<string[][]> {
  const url = `${SHEETS_API}/${SHEET_ID}/values/${encodeURIComponent(sheetName)}!A1:I${maxRows}`;
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.values || [];
}

function sessionKey(r: any): string {
  return `${r.athlete}|${r.timestamp?.split('T')[0]}|${r.session_type}|${r.exercise}|${r.set_number}`;
}

async function getAllPages(entity: any): Promise<any[]> {
  const records: any[] = [];
  let skip = 0;
  while (true) {
    const page = await entity.list({ limit: 500, skip });
    records.push(...page);
    if (page.length < 500) break;
    skip += 500;
  }
  return records;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const db = base44.asServiceRole.entities;

    const body = await req.json().catch(() => ({}));
    const token = body.sheets_token || Deno.env.get("GOOGLESHEETS_ACCESS_TOKEN");

    if (!token) {
      return Response.json({ error: "No Google Sheets token provided" }, { status: 400 });
    }

    const results = { inserted: 0, skipped: 0, errors: [] as string[] };

    // ── READ from "Athlete Hub Responses" (the live submissions tab) ──
    // Columns: A=Timestamp, B=Date, C=Athlete, D=Session Type, E=Exercise, F=Set, G=Reps, H=Load, I=RPE
    const rows = await getSheetRows(token, "Athlete Hub Responses", 3000);
    if (rows.length < 2) {
      return Response.json({ error: "No data found in Athlete Hub Responses" }, { status: 400 });
    }

    const sheetRecords: any[] = [];
    for (const row of rows.slice(1)) {
      const athlete = row[2]?.trim();
      const exercise = row[4]?.trim();
      if (!athlete || !exercise) continue;
      if (athlete === "JDT" || athlete === "TEST") continue;

      const rawDate = row[1]?.trim() || row[0]?.trim() || "";
      let dateStr = "";
      try {
        const d = new Date(rawDate);
        if (!isNaN(d.getTime())) dateStr = d.toISOString().split("T")[0];
      } catch {}
      if (!dateStr) continue;

      sheetRecords.push({
        timestamp: `${dateStr}T09:00:00`,
        athlete: athlete,
        session_type: row[3]?.trim() || "",
        exercise: exercise,
        set_number: row[5] ? parseInt(row[5]) || 1 : 1,
        reps: row[6]?.trim() || "",
        load: row[7]?.trim() || "",
        rpe: row[8] ? parseFloat(row[8]) || null : null,
      });
    }

    // Fetch existing records and build fingerprint set
    const existing = await getAllPages(db.SessionLog);
    const existingKeys = new Set(existing.map(sessionKey));

    // Only insert records not already in DB
    const toInsert = sheetRecords.filter(r => !existingKeys.has(sessionKey(r)));
    results.skipped = sheetRecords.length - toInsert.length;

    // Insert in parallel batches of 20
    const CHUNK = 20;
    for (let i = 0; i < toInsert.length; i += CHUNK) {
      const chunk = toInsert.slice(i, i + CHUNK);
      const settled = await Promise.allSettled(chunk.map(r => db.SessionLog.create(r)));
      for (const res of settled) {
        if (res.status === "fulfilled") results.inserted++;
        else results.errors.push((res as any).reason?.message || "unknown");
      }
    }

    return Response.json({
      success: true,
      synced_at: new Date().toISOString(),
      sheet_rows: sheetRecords.length,
      already_in_db: results.skipped,
      newly_inserted: results.inserted,
      errors: results.errors.slice(0, 10),
    });

  } catch (error: any) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
