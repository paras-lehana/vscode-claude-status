import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { forEachJsonlLine } from './jsonlReader';
import { startOfMonth } from './localTime';

// OpenAI Codex CLI support. Everything comes from Codex's own local files — no
// network calls:
// - <codexHome>/sessions/YYYY/MM/DD/rollout-*.jsonl: `event_msg` / `token_count`
//   entries carry `info.last_token_usage` (tokens of that turn) and
//   `rate_limits` = { primary, secondary: { used_percent, window_minutes,
//   resets_at }, plan_type }. Which window is "5h" or "weekly" is decided by
//   window_minutes (300 / 10080), never by primary / secondary.
// - `turn_context` entries carry the model.
// - <codexHome>/auth.json: the signed-in email is a claim of tokens.id_token
//   (a JWT). Only that claim is read; no token is kept.

export interface CodexWindow {
  usedPercent: number        // 0..1
  windowMinutes: number
  resetInSec: number
  /** Projected utilization at reset from the recent slope of used_percent, or null. */
  projected: number | null
}

export interface CodexUsage {
  window5h: CodexWindow | null
  window7d: CodexWindow | null
  planType: string | null
  model: string | null
  email: string | null
  cost1m: number
  costDay: number
  costMonth: number
  cost5h: number
  cost7d: number
  /** When the newest rate-limit snapshot was written (ms), or null. */
  snapshotAt: number | null
}

export interface CodexRates { inputPerMillion: number; cachedInputPerMillion: number; outputPerMillion: number }
export const DEFAULT_CODEX_RATES: CodexRates = { inputPerMillion: 1.25, cachedInputPerMillion: 0.125, outputPerMillion: 10 };

let codexHome = defaultCodexHome();

export function defaultCodexHome(): string {
  const env = process.env.CODEX_HOME;
  return env && env.trim() ? env : path.join(os.homedir(), '.codex');
}

export function setCodexHome(value?: string | null): void {
  const v = (value ?? '').trim();
  if (!v) { codexHome = defaultCodexHome(); return; }
  if (v === '~') { codexHome = os.homedir(); return; }
  if (v.startsWith('~/') || v.startsWith('~\\')) { codexHome = path.join(os.homedir(), v.slice(2)); return; }
  codexHome = path.isAbsolute(v) ? v : path.join(os.homedir(), v);
}

export function getCodexSessionsDir(): string {
  return path.join(codexHome, 'sessions');
}

interface Sample { ts: number; windows: Array<{ used: number; minutes: number; resetsAt: number }>; plan: string | null }
interface TokenRec { ts: number; input: number; cached: number; output: number }
interface FileParse { mtimeMs: number; size: number; samples: Sample[]; tokens: TokenRec[]; model: string | null; modelTs: number }

const fileCache = new Map<string, FileParse>();

async function listSessionFiles(sinceMs: number): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) {
        await walk(p, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try { if ((await fs.stat(p)).mtimeMs >= sinceMs) { out.push(p); } } catch { /* gone */ }
      }
    }
  };
  await walk(getCodexSessionsDir(), 0);
  return out;
}

const num = (v: unknown): number => (typeof v === 'number' && isFinite(v) ? v : 0);

export function parseCodexLine(line: string, acc: FileParse): void {
  // Cheap pre-filter: only two entry types matter, and files can be large
  if (!line.includes('"token_count"') && !line.includes('"turn_context"')) { return; }
  let o: { timestamp?: string; type?: string; payload?: Record<string, unknown> };
  try { o = JSON.parse(line); } catch { return; }
  const ts = o.timestamp ? Date.parse(o.timestamp) : NaN;
  if (!isFinite(ts) || !o.payload) { return; }
  const p = o.payload;
  if (o.type === 'turn_context' && typeof p.model === 'string') {
    if (ts >= acc.modelTs) { acc.model = p.model; acc.modelTs = ts; }
    return;
  }
  if (o.type !== 'event_msg' || p.type !== 'token_count') { return; }
  const info = p.info as { last_token_usage?: Record<string, unknown> } | null | undefined;
  const last = info?.last_token_usage;
  if (last) {
    acc.tokens.push({ ts, input: num(last.input_tokens), cached: num(last.cached_input_tokens), output: num(last.output_tokens) });
  }
  const rl = p.rate_limits as Record<string, unknown> | null | undefined;
  if (rl && typeof rl === 'object') {
    const windows: Sample['windows'] = [];
    for (const key of ['primary', 'secondary']) {
      const w = rl[key] as Record<string, unknown> | null | undefined;
      if (w && typeof w === 'object' && typeof w.used_percent === 'number') {
        windows.push({ used: num(w.used_percent) / 100, minutes: num(w.window_minutes), resetsAt: num(w.resets_at) });
      }
    }
    acc.samples.push({ ts, windows, plan: typeof rl.plan_type === 'string' ? rl.plan_type : null });
  }
}

async function parseFile(file: string): Promise<FileParse | null> {
  let st;
  try { st = await fs.stat(file); } catch { fileCache.delete(file); return null; }
  const hit = fileCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) { return hit; }
  const acc: FileParse = { mtimeMs: st.mtimeMs, size: st.size, samples: [], tokens: [], model: null, modelTs: 0 };
  try { await forEachJsonlLine(file, line => { parseCodexLine(line, acc); }); } catch { return null; }
  fileCache.set(file, acc);
  return acc;
}

/** Utilization at reset extrapolated from the used_percent slope over the last `spanSec`. */
export function projectFromSamples(
  points: Array<{ ts: number; used: number }>, now: number, spanSec: number, resetInSec: number,
): number | null {
  if (!points.length || resetInSec <= 0) { return null; }
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  const latest = sorted[sorted.length - 1];
  // Ignore anything before the last reset (a drop in used_percent)
  let start = 0;
  for (let i = 1; i < sorted.length; i++) { if (sorted[i].used < sorted[i - 1].used - 0.005) { start = i; } }
  const inSpan = sorted.slice(start).filter(p => p.ts >= now - spanSec * 1000);
  const first = inSpan[0];
  if (!first || latest.ts - first.ts < 60_000) { return latest.used; }   // not enough history: assume it stays
  const slopePerSec = Math.max(0, (latest.used - first.used) / ((latest.ts - first.ts) / 1000));
  return latest.used + slopePerSec * resetInSec;
}

function codexCost(t: TokenRec, r: CodexRates): number {
  const uncached = Math.max(0, t.input - t.cached);
  return (uncached * r.inputPerMillion + t.cached * r.cachedInputPerMillion + t.output * r.outputPerMillion) / 1e6;
}

/** Email claim of the id_token in <codexHome>/auth.json, or null. */
export async function readCodexEmail(): Promise<string | null> {
  try {
    const auth = JSON.parse(await fs.readFile(path.join(codexHome, 'auth.json'), 'utf-8')) as { tokens?: { id_token?: unknown } };
    const jwt = auth.tokens?.id_token;
    if (typeof jwt !== 'string') { return null; }
    const part = jwt.split('.')[1];
    if (!part) { return null; }
    const claims = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')) as { email?: unknown };
    return typeof claims.email === 'string' ? claims.email : null;
  } catch {
    return null;
  }
}

/** Codex usage from local files, or null when Codex has never been used here. */
export async function readCodexUsage(rates: CodexRates = DEFAULT_CODEX_RATES, now: number = Date.now()): Promise<CodexUsage | null> {
  const monthStart = startOfMonth(new Date(now));
  const since = Math.min(now - 7 * 86400e3, monthStart);
  const files = await listSessionFiles(since);
  if (!files.length) { return null; }
  const parsed = (await Promise.all(files.map(parseFile))).filter((p): p is FileParse => !!p);

  const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
  const u: CodexUsage = {
    window5h: null, window7d: null, planType: null, model: null, email: await readCodexEmail(),
    cost1m: 0, costDay: 0, costMonth: 0, cost5h: 0, cost7d: 0, snapshotAt: null,
  };
  let modelTs = 0;
  const samples: Sample[] = [];
  for (const p of parsed) {
    samples.push(...p.samples);
    if (p.model && p.modelTs >= modelTs) { u.model = p.model; modelTs = p.modelTs; }
    for (const t of p.tokens) {
      const c = codexCost(t, rates);
      const age = now - t.ts;
      if (t.ts >= monthStart) { u.costMonth += c; }
      if (age <= 7 * 86400e3) { u.cost7d += c; }
      if (t.ts >= startOfToday.getTime()) { u.costDay += c; }
      if (age <= 5 * 3600e3) { u.cost5h += c; }
      if (age <= 60e3) { u.cost1m += c; }
    }
  }
  samples.sort((a, b) => a.ts - b.ts);
  const latest = samples[samples.length - 1];
  if (latest) {
    u.snapshotAt = latest.ts;
    u.planType = latest.plan;
    for (const w of latest.windows) {
      const resetInSec = Math.max(0, w.resetsAt - now / 1000);
      const used = resetInSec > 0 ? w.used : 0;   // the window reset since the snapshot
      const kind = w.minutes <= 600 ? '5h' : '7d';
      const points = samples.flatMap(s => s.windows.filter(x => x.minutes === w.minutes).map(x => ({ ts: s.ts, used: x.used })));
      const projected = resetInSec > 0 ? projectFromSamples(points, now, kind === '5h' ? 15 * 60 : 6 * 3600, resetInSec) : null;
      const win: CodexWindow = { usedPercent: used, windowMinutes: w.minutes, resetInSec, projected };
      if (kind === '5h') { u.window5h = win; } else { u.window7d = win; }
    }
  }
  return u;
}

export function clearCodexCache(): void {
  fileCache.clear();
}
