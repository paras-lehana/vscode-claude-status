// Where a rate-limit window will end up if the recent pace continues.
//
// The API only reports utilization (0..1), not a dollar capacity, so the pace is
// converted with the window's own ratio: utilization per USD of local token cost
// in that window. Recent spend (last 15 min for the 5h window, last 6 h for the
// weekly one) is extrapolated over the time left until the window resets.
//
//   projected = utilization + (recentCost / recentSpan) * resetIn * (utilization / windowCost)
//
// Local cost is an estimate of what the server counts, so this is a guide, not a promise.

export interface ProjectionInput {
  utilization: number      // current utilization of the window, 0..1+
  windowCost: number       // local USD spent inside the window
  recentCost: number       // local USD spent in the recent span
  recentSpanSec: number    // length of the recent span (e.g. 900 for 15 min)
  resetInSec: number       // seconds until the window resets
}

/** Projected utilization at reset (0..∞), or null when there is not enough data. */
export function projectUtilization(i: ProjectionInput): number | null {
  if (!(i.utilization > 0) || !(i.windowCost > 0) || !(i.recentSpanSec > 0) || !(i.resetInSec > 0)) {
    return null;
  }
  const perUsd = i.utilization / i.windowCost;
  const usdPerSec = Math.max(0, i.recentCost) / i.recentSpanSec;
  return i.utilization + usdPerSec * i.resetInSec * perUsd;
}

export const RECENT_5H_SEC = 15 * 60;
export const RECENT_7D_SEC = 6 * 3600;

/** Severity used for colours: below 50% ok, 50–75 elevated, 75–90 high, ≥ 90 critical. */
export type Level = 'ok' | 'elevated' | 'high' | 'critical';
export function utilizationLevel(u: number): Level {
  if (u >= 0.9) { return 'critical'; }
  if (u >= 0.75) { return 'high'; }
  if (u >= 0.5) { return 'elevated'; }
  return 'ok';
}

/** Projection severity: will overshoot (≥ 100%) / close (≥ 85%) / fine. */
export type ProjectionLevel = 'overshoot' | 'close' | 'fine';
export function projectionLevel(p: number): ProjectionLevel {
  if (p >= 1) { return 'overshoot'; }
  if (p >= 0.85) { return 'close'; }
  return 'fine';
}

const SUP: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
};
/** "110" → "¹¹⁰" — the status bar has no font sizes, so superscript digits make text smaller. */
export function superscript(s: string): string {
  return [...s].map(c => SUP[c] ?? c).join('');
}

/** Compact projection label, e.g. "→¹¹⁰﹪". Capped at 999%. */
export function formatProjection(p: number): string {
  return `→${superscript(String(Math.min(999, Math.round(p * 100))))}﹪`;
}
