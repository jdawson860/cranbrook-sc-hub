// getDashboardData v7 — reads directly from Base44 SessionLog entity (no Google Sheets)
import { createClient } from "npm:@base44/sdk@0.8.31";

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
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    total += daily[d.toISOString().split('T')[0]] || 0;
  }
  return total / days;
}

function computeACWR(logs: any[]): { date: string, acute: number, chronic: number, acwr: number, dailyLoad: number, provisional: boolean }[] {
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
    const provisional = daysSinceStart < 27;
    points.push({
      date: dateStr,
      acute: Math.round(acute),
      chronic: Math.round(chronic),
      acwr: chronic > 0 ? Math.min(parseFloat((acute / chronic).toFixed(2)), 3.0) : 0,
      dailyLoad: Math.round(daily[dateStr] || 0),
      provisional,
    });
  }
  return points;
}

function buildExerciseProgressions(logs: any[]) {
  const exerciseOrder: string[] = [];
  const byExercise: Record<string, any[]> = {};
  const sorted = [...logs].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  for (const r of sorted) {
    if (!r.exercise) continue;
    if (!byExercise[r.exercise]) { byExercise[r.exercise] = []; exerciseOrder.push(r.exercise); }
    byExercise[r.exercise].push(r);
  }
  return exerciseOrder.map(ex => {
    const byDate: Record<string, any[]> = {};
    for (const r of byExercise[ex]) {
      const date = r.timestamp?.split('T')[0];
      if (!date) continue;
      if (!byDate[date]) byDate[date] = [];
      byDate[date].push(r);
    }
    const points = Object.entries(byDate).sort(([a], [b]) => a.localeCompare(b)).map(([date, sets]) => {
      const loads = sets.map(s => parseFloat(s.load)).filter(l => !isNaN(l) && l > 0);
      const rpes = sets.map(s => s.rpe).filter(r => r != null);
      return {
        date,
        avgLoad: loads.length ? parseFloat((loads.reduce((a, v) => a + v, 0) / loads.length).toFixed(1)) : null,
        avgRpe: rpes.length ? parseFloat((rpes.reduce((a, v) => a + v, 0) / rpes.length).toFixed(1)) : null,
      };
    });
    return { exercise: ex, points };
  });
}

function buildSessionHistory(logs: any[]) {
  const seen = new Set<string>();
  const sessions: any[] = [];
  const sorted = [...logs].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  for (const r of sorted) {
    const date = r.timestamp?.split('T')[0];
    const key = `${date}|${r.session_type}`;
    if (!seen.has(key)) {
      seen.add(key);
      const sets = logs.filter(l => l.timestamp?.startsWith(date) && l.session_type === r.session_type);
      const rpes = sets.filter(s => s.rpe).map(s => s.rpe);
      const tl = sets.reduce((a, s) => { const l = parseFloat(s.load); return a + (isNaN(l) ? 0 : l * (parseFloat(s.reps) || 1)); }, 0);
      const exSeen = new Set<string>();
      const exercises: string[] = [];
      for (const s of sets) { if (s.exercise && !exSeen.has(s.exercise)) { exSeen.add(s.exercise); exercises.push(s.exercise); } }
      sessions.push({
        date,
        session_type: r.session_type,
        totalSets: sets.length,
        avgRpe: rpes.length ? parseFloat((rpes.reduce((a, v) => a + v, 0) / rpes.length).toFixed(1)) : null,
        totalLoad: Math.round(tl),
        exercises,
      });
    }
  }
  return sessions.sort((a, b) => b.date.localeCompare(a.date));
}

function buildSquadLoadCalendar(allLogs: any[]) {
  const byDate: Record<string, { load: number, athletes: Set<string>, sessions: Set<string> }> = {};
  for (const r of allLogs) {
    const date = r.timestamp?.split('T')[0];
    if (!date) continue;
    const load = parseFloat(r.load);
    if (!byDate[date]) byDate[date] = { load: 0, athletes: new Set(), sessions: new Set() };
    if (!isNaN(load)) byDate[date].load += load * (parseFloat(r.reps) || 1);
    byDate[date].athletes.add(r.athlete);
    byDate[date].sessions.add(`${r.athlete}|${r.session_type}`);
  }
  const now = new Date();
  const result = [];
  for (let i = 27; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const date = d.toISOString().split('T')[0];
    const entry = byDate[date];
    result.push({ date, totalLoad: entry ? Math.round(entry.load) : 0, athletes: entry ? entry.athletes.size : 0, sessions: entry ? entry.sessions.size : 0 });
  }
  return result;
}

function buildPBMap(logs: any[]): Record<string, { load: number | null, reps: number | null }> {
  const best: Record<string, { load: number | null, reps: number | null }> = {};
  for (const r of logs) {
    const ex = r.exercise;
    if (!ex) continue;
    const load = parseFloat(r.load);
    const reps = parseFloat(r.reps);
    if (!best[ex]) best[ex] = { load: null, reps: null };
    if (!isNaN(load) && load > 0 && (best[ex].load === null || load > best[ex].load)) {
      best[ex].load = load;
      best[ex].reps = isNaN(reps) ? null : reps;
    }
    if ((isNaN(load) || load === 0) && !isNaN(reps) && reps > 0) {
      if (best[ex].reps === null || reps > best[ex].reps) {
        best[ex].reps = reps;
      }
    }
  }
  return best;
}

Deno.serve(async (req) => {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  try {
    const base44 = createClient({ appId: "6a2139cf1719e3fb84188511", authToken: Deno.env.get("BASE44_SERVICE_TOKEN") || "" });
    const body = await req.json().catch(() => ({}));
    const { athlete: athleteRaw } = body;
    const athlete = athleteRaw ? athleteRaw.trim() : null;

    // ── Fetch all SessionLog records from Base44 entity ──
    const allRecords: any[] = [];
    let skip = 0;
    const limit = 500;
    while (true) {
      const batch = await base44.asServiceRole.entities.SessionLog.list({ limit, skip });
      allRecords.push(...batch);
      if (batch.length < limit) break;
      skip += limit;
    }

    // Normalise: map entity fields → log shape used throughout
    const allLogs = allRecords.map((r: any) => ({
      timestamp: r.timestamp || r.session_date || r.created_date || '',
      athlete: (r.athlete || r.athlete_id || '').toString().trim(),
      session_type: r.session_type || '',
      exercise: r.exercise || '',
      set_number: r.set_number || 1,
      reps: r.reps != null ? String(r.reps) : '',
      load: r.load != null ? String(r.load) : '',
      rpe: r.rpe != null ? parseFloat(r.rpe) : null,
    })).filter(r => r.athlete && r.session_type);

    // ── Fetch master athlete list from AthleteProfile ──
    let masterAthletes: string[] = [];
    try {
      const profiles = await base44.asServiceRole.entities.AthleteProfile.list();
      masterAthletes = profiles
        .map((p: any) => (p.full_name || p.athlete_id || '').toString().trim())
        .filter(Boolean);
    } catch {}

    // ── Group logs by athlete ──
    const byAthlete: Record<string, any[]> = {};
    for (const ath of masterAthletes) byAthlete[ath] = [];
    // Build case-insensitive lookup map: upper(athlete) -> canonical key from AthleteProfile
    const athleteKeyMap: Record<string, string> = {};
    for (const ath of masterAthletes) athleteKeyMap[ath.toUpperCase()] = ath;

    for (const r of allLogs) {
      const canonicalKey = athleteKeyMap[r.athlete.toUpperCase()] || r.athlete;
      if (!byAthlete[canonicalKey]) byAthlete[canonicalKey] = [];
      byAthlete[canonicalKey].push(r);
    }
    const athletes = Object.keys(byAthlete).sort();

    // ── Build squad-level summaries ──
    const now = new Date();
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - 6);

    const sessionTypes = [...new Set(allLogs.map(r => r.session_type))].sort();
    const heatmap: Record<string, Record<string, number>> = {};
    for (const ath of athletes) {
      heatmap[ath] = {};
      for (const st of sessionTypes) {
        heatmap[ath][st] = byAthlete[ath].filter(r => r.session_type === st).length;
      }
    }

    const athleteSummaries = athletes.map(ath => {
      const logs = byAthlete[ath];
      if (!logs.length) return {
        athlete: ath, total_sessions: 0, sc_sessions: 0, erg_sessions: 0,
        last_session: null, days_since_last: null, avg_rpe: null, high_rpe_sets: 0,
        acwr: null, acwr_provisional: false, days_until_acwr: 28, acute: null, chronic: null,
        weekly_load: 0, session_counts: {}, acwr_history: [], latestACWR: null,
        wellness_readiness: null, wellness_date: null, wellness_sleep: null,
        wellness_soreness: null, wellness_motivation: null,
      };

      const sessionKeys = new Set(logs.map(r => `${r.timestamp?.split('T')[0]}|${r.session_type}`));
      const totalSessions = sessionKeys.size;
      const scSessions = new Set(logs.filter(r => ['Lower A','Lower B','Upper A','Upper B'].includes(r.session_type)).map(r => `${r.timestamp?.split('T')[0]}|${r.session_type}`)).size;
      const ergSessions = new Set(logs.filter(r => !['Lower A','Lower B','Upper A','Upper B'].includes(r.session_type)).map(r => `${r.timestamp?.split('T')[0]}|${r.session_type}`)).size;

      const sortedDates = logs.map(r => r.timestamp?.split('T')[0]).filter(Boolean).sort().reverse();
      const lastSession = sortedDates[0] || null;
      const daysSinceLast = lastSession ? Math.floor((now.getTime() - new Date(lastSession).getTime()) / 86400000) : null;

      const rpes = logs.filter(r => r.rpe).map(r => r.rpe);
      const avgRpe = rpes.length ? parseFloat((rpes.reduce((a: number, v: number) => a + v, 0) / rpes.length).toFixed(1)) : null;
      const highRpeSets = logs.filter(r => r.rpe && r.rpe >= 8).length;

      const wkLogs = logs.filter(r => new Date(r.timestamp) >= weekStart);
      const wkLoad = wkLogs.reduce((a, r) => { const l = parseFloat(r.load); return a + (isNaN(l) ? 0 : l * (parseFloat(r.reps) || 1)); }, 0);

      const sessionCounts: Record<string, number> = {};
      for (const key of sessionKeys) {
        const st = key.split('|')[1];
        sessionCounts[st] = (sessionCounts[st] || 0) + 1;
      }

      const acwrData = computeACWR(logs);
      const latestAcwr = acwrData.length ? acwrData[acwrData.length - 1] : null;
      const firstDate = sortedDates[sortedDates.length - 1];
      const daysSinceFirst = firstDate ? Math.floor((now.getTime() - new Date(firstDate).getTime()) / 86400000) : 0;
      const hasFullChronic = daysSinceFirst >= 27;

      return {
        athlete: ath,
        total_sessions: totalSessions,
        sc_sessions: scSessions,
        erg_sessions: ergSessions,
        last_session: lastSession,
        days_since_last: daysSinceLast,
        avg_rpe: avgRpe,
        high_rpe_sets: highRpeSets,
        acwr: hasFullChronic ? (latestAcwr?.acwr ?? null) : null,
        acwr_provisional: !hasFullChronic && acwrData.length > 0,
        days_until_acwr: hasFullChronic ? 0 : Math.max(0, 28 - daysSinceFirst),
        acute: hasFullChronic ? (latestAcwr?.acute ?? null) : null,
        chronic: hasFullChronic ? (latestAcwr?.chronic ?? null) : null,
        weekly_load: Math.round(wkLoad),
        session_counts: sessionCounts,
        days_since_last: daysSinceLast,
        acwr_history: acwrData.slice(-28),
        latestACWR: latestAcwr,
        wellness_readiness: null,
        wellness_date: null,
        wellness_sleep: null,
        wellness_soreness: null,
        wellness_motivation: null,
      };
    });

    const squadCalendar = buildSquadLoadCalendar(allLogs);
    const totalSessions = new Set(allLogs.map(r => `${r.athlete}|${r.timestamp?.split('T')[0]}|${r.session_type}`)).size;
    const activeThisWeek = athletes.filter(a => byAthlete[a].some(r => new Date(r.timestamp) >= weekStart)).length;
    const allRpes = allLogs.filter(r => r.rpe).map(r => r.rpe);
    const avgSquadRpe = allRpes.length ? parseFloat((allRpes.reduce((a: number, v: number) => a + v, 0) / allRpes.length).toFixed(1)) : null;

    const acwrByAthlete: Record<string, any[]> = {};
    for (const ath of athletes) {
      acwrByAthlete[ath] = computeACWR(byAthlete[ath]).slice(-28);
    }

    // ── Individual athlete detail (PBs + session history) ──
    let individualDetail = null;
    const athleteKey = athlete ? (athleteKeyMap[athlete.toUpperCase()] || athlete) : null;
    if (athleteKey && byAthlete[athleteKey]) {
      const logs = byAthlete[athleteKey];
      const acwrData = computeACWR(logs);
      const latestACWR = acwrData.length ? acwrData[acwrData.length - 1] : null;
      const sessionHistory = buildSessionHistory(logs);
      const exerciseProgressions = buildExerciseProgressions(logs);
      const pbMap = buildPBMap(logs);

      individualDetail = {
        athlete: athleteKey,
        logs: [...logs].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()),
        acwrSeries: acwrData,
        latestACWR,
        sessionHistory,
        exerciseProgressions,
        pbMap,
        wellnessSeries: [],
      };
    }

    const toAESTDate = (ts: string) => {
      if (!ts) return '';
      try {
        const d = new Date(ts);
        if (isNaN(d.getTime())) return ts.split('T')[0]; // already a date string
        const aest = new Date(d.getTime() + 10 * 60 * 60 * 1000);
        return aest.toISOString().split('T')[0];
      } catch { return ''; }
    };

    const squadSessions = [...new Map(
      allLogs.map(r => {
        const date = toAESTDate(r.timestamp);
        return [`${date}|${r.athlete}|${r.session_type}`, { date, athlete: r.athlete, session_type: r.session_type }];
      })
    ).values()];

    return Response.json({
      ok: true,
      athletes,
      athlete_summaries: athleteSummaries,
      squad: {
        total_sessions: totalSessions,
        active_this_week: activeThisWeek,
        total_athletes: athletes.length,
        avg_rpe: avgSquadRpe,
        total_records: allLogs.length,
      },
      heatmap,
      session_types: sessionTypes,
      squadCalendar,
      acwrByAthlete,
      squad_sessions: squadSessions,
      individual: individualDetail,
      ...(individualDetail || {}),
    }, { status: 200, headers: cors });

  } catch (error: any) {
    return Response.json({ ok: false, error: error.message, stack: error.stack }, { status: 500, headers: cors });
  }
});
