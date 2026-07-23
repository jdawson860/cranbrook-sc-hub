// fullMigrate.ts — fetches all records from Google Sheets and bulk-inserts into SessionLog
// Uses SDK batch insert (50 at a time) with 200ms delay between batches to avoid rate limits

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';

const SHEET_ID = "1_6BgfNQzfoxxRwf9oAYkto0FBX8ihUZgDFe3CRE-Xuk";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

function parseDate(raw: string): string {
  if (!raw) return "";
  // Handle ISO format
  if (raw.includes("T")) return raw.split("T")[0];
  // Handle M/D/YYYY
  const parts = raw.trim().split("/");
  if (parts.length === 3) {
    const [m, d, y] = parts;
    return `${y.padStart(4,"0")}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
  }
  return raw;
}

function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const db = base44.asServiceRole.entities;

    const body = await req.json().catch(() => ({}));
    const token = body.sheets_token;
    const wipe = body.wipe === true;
    const dryRun = body.dry_run === true;

    if (!token) {
      return Response.json({ error: "sheets_token required" }, { status: 400 });
    }

    // ── Optional: wipe existing records ──
    let deleted = 0;
    if (wipe) {
      let skip = 0;
      while (true) {
        const page = await db.SessionLog.list({ limit: 200, skip });
        if (page.length === 0) break;
        for (const r of page) {
          try { await db.SessionLog.delete(r.id); deleted++; } catch {}
        }
        if (page.length < 200) break;
        skip += 200;
      }
    }

    // ── Fetch from Sheets ──
    const url = `${SHEETS_API}/${SHEET_ID}/values/${encodeURIComponent("Athlete Hub Responses")}!A2:I3000`;
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!resp.ok) {
      return Response.json({ error: `Sheets fetch failed: ${resp.status}` }, { status: 502 });
    }
    const data = await resp.json();
    const rows: string[][] = data.values || [];

    // ── Parse records ──
    const records: any[] = [];
    let skipped = 0;
    for (const row of rows) {
      const athlete = row[2]?.trim();
      const exercise = row[4]?.trim();
      if (!athlete || !exercise) { skipped++; continue; }

      // Normalise athlete casing
      const athleteNorm = athlete.toLowerCase() === "asy" ? "ASy" : athlete;

      const rawDate = row[1]?.trim() || row[0]?.trim() || "";
      const dateStr = parseDate(rawDate);
      if (!dateStr) { skipped++; continue; }

      let rpe: number | null = null;
      if (row[8]?.trim()) {
        const n = parseFloat(row[8].trim());
        if (!isNaN(n)) rpe = n;
      }

      let setNum = 1;
      if (row[5]?.trim()) {
        const n = parseInt(row[5].trim(), 10);
        if (!isNaN(n)) setNum = n;
      }

      records.push({
        timestamp: `${dateStr}T09:00:00`,
        athlete: athleteNorm,
        session_type: row[3]?.trim() || "",
        exercise,
        set_number: setNum,
        reps: row[6]?.trim() || "",
        load: row[7]?.trim() || "",
        rpe,
      });
    }

    if (dryRun) {
      return Response.json({ dry_run: true, total_rows: rows.length, valid: records.length, skipped, deleted });
    }

    // ── Insert in batches of 50, 200ms between batches ──
    const BATCH = 50;
    let created = 0;
    let errors = 0;
    let firstError = "";

    for (let i = 0; i < records.length; i += BATCH) {
      const batch = records.slice(i, i + BATCH);
      const results = await Promise.allSettled(
        batch.map(r => db.SessionLog.create(r))
      );
      for (const res of results) {
        if (res.status === "fulfilled") {
          created++;
        } else {
          errors++;
          if (!firstError) firstError = String((res as PromiseRejectedResult).reason);
        }
      }
      // Delay between batches to stay under rate limit
      if (i + BATCH < records.length) {
        await sleep(300);
      }
    }

    return Response.json({
      ok: errors === 0,
      total_rows: rows.length,
      valid: records.length,
      skipped,
      created,
      errors,
      deleted,
      first_error: firstError || null,
    });

  } catch (err: any) {
    return Response.json({ error: err?.message || String(err) }, { status: 500 });
  }
});
