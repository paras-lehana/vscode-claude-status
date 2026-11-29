import * as fs from 'fs/promises';
import * as path from 'path';
import { getClaudeHome } from './claudeHome';

// The model chosen with `/model` (or set by hand) is stored as `model` in
// <claudeHome>/settings.json. The file is small; re-parse only when its mtime
// or size changes.

let cached: { path: string; mtimeMs: number; size: number; model: string | null } | undefined;

export function getClaudeSettingsPath(): string {
  return path.join(getClaudeHome(), 'settings.json');
}

/** The configured default model (e.g. "opus", "claude-sonnet-5-5"), or null when unset. */
export async function readConfiguredModel(): Promise<string | null> {
  const p = getClaudeSettingsPath();
  let stat;
  try {
    stat = await fs.stat(p);
  } catch {
    cached = undefined;
    return null;
  }
  if (cached && cached.path === p && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.model;
  }
  let model: string | null = null;
  try {
    const parsed = JSON.parse(await fs.readFile(p, 'utf-8')) as { model?: unknown };
    model = typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
  } catch {
    // unreadable or mid-write — retry on the next change
  }
  cached = { path: p, mtimeMs: stat.mtimeMs, size: stat.size, model };
  return model;
}

/** "claude-opus-5-5" → "Opus 5.5", "opus" → "Opus", "sonnet[1m]" → "Sonnet [1m]". */
export function shortModelName(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[.*\])?$/i.exec(model);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (m) {
    const ver = m[3] ? `${m[2]}.${m[3]}` : m[2];
    return `${cap(m[1])} ${ver}${m[4] ? ' ' + m[4] : ''}`;
  }
  const alias = /^([a-z]+)(\[.*\])?$/i.exec(model);
  if (alias) { return `${cap(alias[1])}${alias[2] ? ' ' + alias[2] : ''}`; }
  return model;
}

export function clearClaudeSettingsCache(): void {
  cached = undefined;
}
