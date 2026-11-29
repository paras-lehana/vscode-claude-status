import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { DEFAULT_CLAUDE_HOME, getClaudeHome, resolveClaudeHome } from './claudeHome';

// Claude Code keeps the signed-in account in its global config — ~/.claude.json,
// or <CLAUDE_CONFIG_DIR>/.claude.json when the data directory is moved — under
// `oauthAccount`. `billingType` is the organization's billing type from the
// Anthropic API: "usage_based" for usage-based Enterprise / Team plans, which
// are billed at API rates and have no 5-hour / weekly windows. Claude Code
// itself turns its usage-limit handling off for "usage_based".

export interface OAuthAccountInfo {
  billingType: string | null
}

/** Path of Claude Code's global config for the current claudeStatus.claudeHome. */
export function getGlobalConfigPath(): string {
  const home = getClaudeHome();
  return home === resolveClaudeHome(DEFAULT_CLAUDE_HOME)
    ? path.join(os.homedir(), '.claude.json')
    : path.join(home, '.claude.json');
}

// The file also holds per-project history — several MB — and Claude Code rewrites
// it often. The billing type rarely changes, so look at the file at most once per
// RECHECK_MS (a new data directory is read at once), and parse it again only when
// its mtime or size changed. Keeps refreshes during streaming cheap (#48).
export const RECHECK_MS = 5 * 60 * 1000;

/** Who is signed in — shown in the status bar / tooltip. Every field may be null. */
export interface AccountProfile {
  email: string | null
  displayName: string | null
  organizationName: string | null
  organizationRole: string | null
  /** e.g. "max", "pro", "team_standard" — Claude.ai seat tier when known */
  seatTier: string | null
  billingType: string | null
}

type RawAccount = Record<string, unknown>;

let cached: { path: string; mtimeMs: number; size: number; checkedAt: number; account: RawAccount | null } | undefined;

/** The raw `oauthAccount` object, read through the mtime/size cache above. */
async function readRawAccount(now: number): Promise<RawAccount | null> {
  const configPath = getGlobalConfigPath();
  if (cached && cached.path === configPath && now - cached.checkedAt < RECHECK_MS) {
    return cached.account;
  }
  let stat;
  try {
    stat = await fs.stat(configPath);
  } catch {
    cached = undefined;
    return null;
  }
  if (cached && cached.path === configPath && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    cached.checkedAt = now;
    return cached.account;
  }

  let account: RawAccount | null = null;
  try {
    const parsed = JSON.parse(await fs.readFile(configPath, 'utf-8')) as { oauthAccount?: unknown };
    if (parsed.oauthAccount && typeof parsed.oauthAccount === 'object' && !Array.isArray(parsed.oauthAccount)) {
      account = parsed.oauthAccount as RawAccount;
    }
  } catch {
    // unreadable or mid-write — treat as unknown, retry on the next change
  }
  cached = { path: configPath, mtimeMs: stat.mtimeMs, size: stat.size, checkedAt: now, account };
  return account;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** The signed-in account's billing info, or null when unknown (no file, not signed in). */
export async function readOAuthAccountInfo(now: number = Date.now()): Promise<OAuthAccountInfo | null> {
  const account = await readRawAccount(now);
  return account ? { billingType: str(account.billingType) } : null;
}

/** The signed-in account's profile (email, name, org, tier), or null when not signed in. */
export async function readAccountProfile(now: number = Date.now()): Promise<AccountProfile | null> {
  const a = await readRawAccount(now);
  if (!a) { return null; }
  return {
    email: str(a.emailAddress),
    displayName: str(a.displayName) ?? str(a.fullName),
    organizationName: str(a.organizationName),
    organizationRole: str(a.organizationRole),
    seatTier: str(a.seatTier),
    billingType: str(a.billingType),
  };
}

export function isUsageBased(info: OAuthAccountInfo | null): boolean {
  return info?.billingType === 'usage_based';
}

/** Drop the cached file contents (tests). */
export function clearAccountInfoCache(): void {
  cached = undefined;
}
