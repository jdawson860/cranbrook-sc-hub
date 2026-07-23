// fullMigrate.ts — v2: handles both data migration AND dashboard data serving
// Action "get_dashboard" returns all session summaries from SessionLog entity
// Action "migrate" (default) fetches from Google Sheets and bulk-inserts into SessionLog

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';

const SHEET_ID = "1_6BgfNQzfoxxRwf9oAYkto0FBX8ihUZgDFe3CRE-Xuk";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

function parseDate(raw: string): string {
  if (!raw) return "";
  if (raw.includes("T")) return raw.split("T")[0];
  const parts = raw.trim().split("/");
  if (parts.length === 3) {
    const [m, d, y] = parts;
    return `${y.padStart(4,"0")}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
  }
  return raw;
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

function buildDailyLoad(logs: any[]): Record<string, number> {
  const daily: Record<string, number> = {};
  for (const r of logs) {
    const date = r.timestamp?.split('T')[0];
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const load = parseFloat(r.load);
    const reps = parseFloat(r.reps) || 1;
    if (!isNaN(load)) daily[date] = (daily[date] || 0) + load * reps;
  }
  return daily;
}

function rollingMean(daily: Record<string, number>, endDate: string, days: number): number {
  const end = new Date(endDate);
  let total = 0;
  for (let i = 0; i < days; i++) {
    const d = new Date(end); d.setDate(end.getDate() - i);
    total += daily[d.toISOString().split('T')[0]] || 0;
  }
  return total / days;
}

function computeACWR(logs: any[]) {
  const daily = buildDailyLoad(logs);
  if (!Object.keys(daily).length) return [];
  const allDates = Object.keys(daily).sort();
  const start = new Date(allDates[0]);
  const end = new Date();
  const points = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    const daysSinceStart = Math.floor((d.getTime() - start.getTime()) / 86400000);
    if (daysSinceStart < 6) continue;
    const acute = rollingMean(daily, dateStr, 7);
    const chronic = rollingMean(daily, dateStr, 28);
    points.push({ date: dateStr, acute: Math.round(acute), chronic: Math.round(chronic), acwr: chronic > 0 ? Math.min(parseFloat((acute/chronic).toFixed(2)), 3.0) : 0, dailyLoad: Math.round(daily[dateStr] || 0), provisional: daysSinceStart < 27 });
  }
  return points;
}

function buildSessionHistory(logs: any[]) {
  const seen = new Set<string>();
  const sessions: any[] = [];
  for (const r of [...logs].sort((a,b) => new Date(a.timestamp).getTime()-new Date(b.timestamp).getTime())) {
    const date = r.timestamp?.split('T')[0];
    const key = `${date}|${r.session_type}`;
    if (!seen.has(key)) {
      seen.add(key);
      const sets = logs.filter(l => l.timestamp?.startsWith(date) && l.session_type === r.session_type);
      const rpes = sets.filter(s => s.rpe).map(s => s.rpe);
      const tl = sets.reduce((a,s) => { const l=parseFloat(s.load); return a+(isNaN(l)?0:l*(parseFloat(s.reps)||1)); }, 0);
      const exSeen = new Set<string>(); const exercises: string[] = [];
      for (const s of sets) { if (s.exercise && !exSeen.has(s.exercise)) { exSeen.add(s.exercise); exercises.push(s.exercise); } }
      sessions.push({ date, session_type: r.session_type, totalSets: sets.length, avgRpe: rpes.length ? parseFloat((rpes.reduce((a:number,v:number)=>a+v,0)/rpes.length).toFixed(1)) : null, totalLoad: Math.round(tl), exercises });
    }
  }
  return sessions.sort((a,b) => b.date.localeCompare(a.date));
}

function buildPBMap(logs: any[]) {
  const best: Record<string, { load: number|null, reps: number|null }> = {};
  for (const r of logs) {
    const ex = r.exercise; if (!ex) continue;
    const load = parseFloat(r.load); const reps = parseFloat(r.reps);
    if (!best[ex]) best[ex] = { load: null, reps: null };
    if (!isNaN(load) && load > 0 && (best[ex].load === null || load > best[ex].load)) { best[ex].load = load; best[ex].reps = isNaN(reps)?null:reps; }
    if ((isNaN(load)||load===0) && !isNaN(reps) && reps > 0 && (best[ex].reps===null||reps>best[ex].reps)) best[ex].reps = reps;
  }
  return best;
}

function buildSquadCalendar(allLogs: any[]) {
  const byDate: Record<string, {load:number,athletes:Set<string>,sessions:Set<string>}> = {};
  for (const r of allLogs) {
    const date = r.timestamp?.split('T')[0]; if (!date) continue;
    const load = parseFloat(r.load);
    if (!byDate[date]) byDate[date] = { load:0, athletes:new Set(), sessions:new Set() };
    if (!isNaN(load)) byDate[date].load += load*(parseFloat(r.reps)||1);
    byDate[date].athletes.add(r.athlete);
    byDate[date].sessions.add(`${r.athlete}|${r.session_type}`);
  }
  const now = new Date(); const result = [];
  for (let i=27;i>=0;i--) {
    const d=new Date(now); d.setDate(now.getDate()-i);
    const date=d.toISOString().split('T')[0];
    const e=byDate[date];
    result.push({date, totalLoad:e?Math.round(e.load):0, athletes:e?e.athletes.size:0, sessions:e?e.sessions.size:0});
  }
  return result;
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  try {
    const base44 = createClientFromRequest(req);
    const db = base44.asServiceRole.entities;
    const body = await req.json().catch(() => ({}));

    // ──────────────────────────────────────────────
    // ACTION: get_dashboard — serve dashboard data
    // ──────────────────────────────────────────────
    if (body.action === 'get_dashboard') {
      const athleteFilter = body.athlete ? body.athlete.trim() : null;

      // Fetch ALL SessionLog records
      const allRecords: any[] = [];
      let skip = 0;
      while (true) {
        const batch = await db.SessionLog.list({ limit: 500, skip });
        if (!batch || !batch.length) break;
        allRecords.push(...batch);
        if (batch.length < 500) break;
        skip += 500;
      }

      const allLogs = allRecords.map((r:any) => ({
        timestamp: r.timestamp || '',
        athlete: (r.athlete || '').toString().trim(),
        session_type: r.session_type || '',
        exercise: r.exercise || '',
        set_number: r.set_number || 1,
        reps: r.reps != null ? String(r.reps) : '',
        load: r.load != null ? String(r.load) : '',
        rpe: r.rpe != null ? parseFloat(r.rpe) : null,
      })).filter(r => r.athlete && r.session_type);

      // Fetch athletes
      const profiles = await db.AthleteProfile.list();
      const masterAthletes = profiles.map((p:any) => (p.full_name||'').toString().trim()).filter(Boolean);

      // Group logs
      const byAthlete: Record<string, any[]> = {};
      for (const a of masterAthletes) byAthlete[a] = [];
      const keyMap: Record<string, string> = {};
      for (const a of masterAthletes) keyMap[a.toUpperCase()] = a;
      for (const r of allLogs) {
        const key = keyMap[r.athlete.toUpperCase()] || r.athlete;
        if (!byAthlete[key]) byAthlete[key] = [];
        byAthlete[key].push(r);
      }
      const athletes = Object.keys(byAthlete).sort();

      const now = new Date();
      const weekStart = new Date(now); weekStart.setDate(now.getDate()-6);
      const sessionTypes = [...new Set(allLogs.map(r=>r.session_type))].sort();

      const athleteSummaries = athletes.map(ath => {
        const logs = byAthlete[ath];
        if (!logs.length) return { athlete:ath, total_sessions:0, sc_sessions:0, last_session:null, days_since_last:null, avg_rpe:null, high_rpe_sets:0, acwr:null, acwr_provisional:false, days_until_acwr:28, acute:null, chronic:null, weekly_load:0, session_counts:{}, acwr_history:[], latestACWR:null, wellness_readiness:null, wellness_date:null, wellness_sleep:null, wellness_soreness:null, wellness_motivation:null };
        const sessionKeys = new Set(logs.map(r=>`${r.timestamp?.split('T')[0]}|${r.session_type}`));
        const totalSessions = sessionKeys.size;
        const scSessions = new Set(logs.filter(r=>['Lower A','Lower B','Upper A','Upper B'].includes(r.session_type)).map(r=>`${r.timestamp?.split('T')[0]}|${r.session_type}`)).size;
        const sortedDates = logs.map(r=>r.timestamp?.split('T')[0]).filter(Boolean).sort().reverse();
        const lastSession = sortedDates[0]||null;
        const daysSinceLast = lastSession ? Math.floor((now.getTime()-new Date(lastSession).getTime())/86400000) : null;
        const rpes = logs.filter(r=>r.rpe).map(r=>r.rpe);
        const avgRpe = rpes.length ? parseFloat((rpes.reduce((a:number,v:number)=>a+v,0)/rpes.length).toFixed(1)) : null;
        const wkLoad = logs.filter(r=>new Date(r.timestamp)>=weekStart).reduce((a,r)=>{const l=parseFloat(r.load);return a+(isNaN(l)?0:l*(parseFloat(r.reps)||1));},0);
        const sessionCounts: Record<string,number> = {};
        for (const k of sessionKeys) { const st=k.split('|')[1]; sessionCounts[st]=(sessionCounts[st]||0)+1; }
        const acwrData = computeACWR(logs);
        const latestAcwr = acwrData.length ? acwrData[acwrData.length-1] : null;
        const firstDate = sortedDates[sortedDates.length-1];
        const daysSinceFirst = firstDate ? Math.floor((now.getTime()-new Date(firstDate).getTime())/86400000) : 0;
        const hasFullChronic = daysSinceFirst >= 27;
        return { athlete:ath, total_sessions:totalSessions, sc_sessions:scSessions, last_session:lastSession, days_since_last:daysSinceLast, avg_rpe:avgRpe, high_rpe_sets:logs.filter(r=>r.rpe&&r.rpe>=8).length, acwr:hasFullChronic?(latestAcwr?.acwr??null):null, acwr_provisional:!hasFullChronic&&acwrData.length>0, days_until_acwr:hasFullChronic?0:Math.max(0,28-daysSinceFirst), acute:hasFullChronic?(latestAcwr?.acute??null):null, chronic:hasFullChronic?(latestAcwr?.chronic??null):null, weekly_load:Math.round(wkLoad), session_counts:sessionCounts, acwr_history:acwrData.slice(-28), latestACWR:latestAcwr, wellness_readiness:null, wellness_date:null, wellness_sleep:null, wellness_soreness:null, wellness_motivation:null };
      });

      const totalSessions = new Set(allLogs.map(r=>`${r.athlete}|${r.timestamp?.split('T')[0]}|${r.session_type}`)).size;
      const activeThisWeek = athletes.filter(a=>byAthlete[a].some(r=>new Date(r.timestamp)>=weekStart)).length;
      const allRpes = allLogs.filter(r=>r.rpe).map(r=>r.rpe);
      const acwrByAthlete: Record<string,any[]> = {};
      for (const a of athletes) acwrByAthlete[a] = computeACWR(byAthlete[a]).slice(-28);

      let individual = null;
      const athleteKey = athleteFilter ? (keyMap[athleteFilter.toUpperCase()]||athleteFilter) : null;
      if (athleteKey && byAthlete[athleteKey]) {
        const logs = byAthlete[athleteKey];
        const acwrData = computeACWR(logs);
        individual = { athlete:athleteKey, logs:[...logs].sort((a,b)=>new Date(b.timestamp).getTime()-new Date(a.timestamp).getTime()), acwrSeries:acwrData, latestACWR:acwrData.length?acwrData[acwrData.length-1]:null, sessionHistory:buildSessionHistory(logs), pbMap:buildPBMap(logs), wellnessSeries:[] };
      }

      const toAEST = (ts:string) => { try { const d=new Date(ts); if(isNaN(d.getTime())) return ts.split('T')[0]; return new Date(d.getTime()+36000000).toISOString().split('T')[0]; } catch{return '';} };
      const squadSessions = [...new Map(allLogs.map(r=>{const date=toAEST(r.timestamp);return[`${date}|${r.athlete}|${r.session_type}`,{date,athlete:r.athlete,session_type:r.session_type}];})).values()];

      const heatmap: Record<string,Record<string,number>> = {};
      for (const a of athletes) { heatmap[a]={};  for (const st of sessionTypes) heatmap[a][st]=byAthlete[a].filter(r=>r.session_type===st).length; }

      return Response.json({ ok:true, athletes, athlete_summaries:athleteSummaries, squad:{ total_sessions:totalSessions, active_this_week:activeThisWeek, total_athletes:athletes.length, avg_rpe:allRpes.length?parseFloat((allRpes.reduce((a:number,v:number)=>a+v,0)/allRpes.length).toFixed(1)):null, total_records:allLogs.length }, heatmap, session_types:sessionTypes, squadCalendar:buildSquadCalendar(allLogs), acwrByAthlete, squad_sessions:squadSessions, individual, ...(individual||{}) }, {status:200,headers:cors});
    }

    // ──────────────────────────────────────────────
    // ACTION: migrate (default) — pull from Sheets
    // ──────────────────────────────────────────────
    const token = body.sheets_token;
    const offset = typeof body.offset === 'number' ? body.offset : 0;
    const limit = typeof body.limit === 'number' ? body.limit : 300;
    const wipe = body.wipe === true;
    const dryRun = body.dry_run === true;

    if (!token) {
      return Response.json({ error: "sheets_token required or use action: get_dashboard" }, { status: 400, headers: cors });
    }

    let deleted = 0;
    if (wipe) {
      let skip = 0;
      while (true) {
        const page = await db.SessionLog.list({ limit: 200, skip });
        if (page.length === 0) break;
        for (const r of page) { try { await db.SessionLog.delete(r.id); deleted++; } catch {} }
        if (page.length < 200) break;
        skip += 200;
      }
    }

    const url = `${SHEETS_API}/${SHEET_ID}/values/${encodeURIComponent("Athlete Hub Responses")}!A2:I3000`;
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!resp.ok) return Response.json({ error: `Sheets fetch failed: ${resp.status}` }, { status: 502, headers: cors });
    const data = await resp.json();
    const allRows: string[][] = data.values || [];
    const rows = allRows.slice(offset, offset + limit);

    const records: any[] = [];
    let skipped = 0;
    for (const row of rows) {
      const athlete = row[2]?.trim();
      const exercise = row[4]?.trim();
      if (!athlete || !exercise) { skipped++; continue; }
      const athleteNorm = athlete.toLowerCase() === "asy" ? "ASy" : athlete;
      const rawDate = row[1]?.trim() || row[0]?.trim() || "";
      const dateStr = parseDate(rawDate);
      if (!dateStr) { skipped++; continue; }
      let rpe: number | null = null;
      if (row[8]?.trim()) { const n = parseFloat(row[8].trim()); if (!isNaN(n)) rpe = n; }
      let setNum = 1;
      if (row[5]?.trim()) { const n = parseInt(row[5].trim(), 10); if (!isNaN(n)) setNum = n; }
      records.push({ timestamp: `${dateStr}T09:00:00`, athlete: athleteNorm, session_type: row[3]?.trim() || "", exercise, set_number: setNum, reps: row[6]?.trim() || "", load: row[7]?.trim() || "", rpe });
    }

    if (dryRun) return Response.json({ dry_run: true, total_rows: allRows.length, valid: records.length, skipped, deleted, offset, limit }, { headers: cors });

    const BATCH = 50; let created = 0; let errors = 0; let firstError = "";
    for (let i = 0; i < records.length; i += BATCH) {
      const batch = records.slice(i, i + BATCH);
      const results = await Promise.allSettled(batch.map(r => db.SessionLog.create(r)));
      for (const res of results) {
        if (res.status === "fulfilled") created++;
        else { errors++; if (!firstError) firstError = String((res as PromiseRejectedResult).reason); }
      }
      if (i + BATCH < records.length) await sleep(300);
    }

    return Response.json({ ok: errors === 0, total_rows: allRows.length, valid: records.length, skipped, created, errors, deleted, offset, limit, chunk_size: records.length, first_error: firstError || null }, { headers: cors });

  } catch (err: any) {
    return Response.json({ error: err?.message || String(err) }, { status: 500, headers: cors });
  }
});
