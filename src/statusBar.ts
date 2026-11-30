import * as vscode from 'vscode';
import { ClaudeUsageData, ProjectCostData } from './data/dataManager';
import type { ClaudeProvider } from './data/apiClient';
import { config, StatusBarItemId } from './config';
import { shortModelName } from './data/claudeSettings';
import type { CodexUsage } from './data/codex';
import {
  projectUtilization, RECENT_5H_SEC, RECENT_7D_SEC, utilizationLevel, projectionLevel, formatProjection,
  Level, ProjectionLevel,
} from './data/projection';
import { formatDuration as formatDurationWith } from './webview/formatDuration';

/** "1h 30m" etc., localized. One algorithm (with its 60m / 24h rollover) for every surface. */
export function formatDuration(seconds: number): string {
  const t = vscode.l10n.t;
  return formatDurationWith(seconds, {
    unitM: t('{0}m', '__N__'),
    unitH: t('{0}h', '__N__'),
    unitHM: t('{0}h {1}m', '__N__', '__N2__'),
    unitD: t('{0}d', '__N__'),
    unitDH: t('{0}d {1}h', '__N__', '__N2__'),
  });
}

/** Display name of a provider, for the tooltip and the dashboard. */
export function providerLabel(provider: ClaudeProvider): string {
  switch (provider) {
    case 'claude-ai': return 'Claude.ai';
    case 'claude-ai-usage': return vscode.l10n.t('Claude.ai usage-based');
    case 'aws-bedrock': return vscode.l10n.t('AWS Bedrock');
    case 'api-key': return vscode.l10n.t('API Key');
    default: return vscode.l10n.t('Claude Code');
  }
}

/** "$45.00", or "$45.00 / $60.00 (75%)" when claudeStatus.budget.monthlyUsd is set. */
export function formatMonthCost(data: Pick<ClaudeUsageData, 'costMonth'>): string {
  const budget = config.monthlyBudget;
  const spent = `$${data.costMonth.toFixed(2)}`;
  if (!budget || budget <= 0) { return spent; }
  return `${spent} / $${budget.toFixed(2)} (${Math.round((data.costMonth / budget) * 100)}%)`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) { return `${(n / 1_000_000).toFixed(1)}M`; }
  if (n >= 1_000) { return `${(n / 1_000).toFixed(1)}K`; }
  return `${n}`;
}

function formatPercent(util: number): string {
  return `${Math.round(util * 100)}%`;
}

function buildBar(utilization: number, width: number): string {
  const filled = Math.round(Math.min(1, utilization) * width);
  return 'X'.repeat(filled) + '.'.repeat(width - filled);
}

// Compact utilization meter for the status bar label (e.g. "▰▰▰▱▱" at 60%)
export function buildUtilizationBar(utilization: number, width = 5): string {
  const clamped = Math.min(1, Math.max(0, utilization));
  const filled = Math.round(clamped * width);
  return '▰'.repeat(filled) + '▱'.repeat(width - filled);
}

function truncateName(name: string): string {
  return name.length > 12 ? name.slice(0, 11) + '…' : name;
}

/** Email as configured by claudeStatus.account.emailDisplay. */
export function formatEmail(email: string, mode: 'full' | 'username' | 'masked' = config.emailDisplay): string {
  const at = email.indexOf('@');
  if (at <= 0 || mode === 'full') { return email; }
  const user = email.slice(0, at);
  if (mode === 'username') { return user; }
  const keep = user.length <= 2 ? user.slice(0, 1) : user.slice(0, 2);
  return `${keep}${'•'.repeat(Math.max(1, Math.min(4, user.length - keep.length)))}${email.slice(at)}`;
}

function titleCase(s: string): string {
  return s.split(/[_\s-]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

/** "Max", "Team Standard", … from the seat tier; falls back to the provider name. */
export function planLabel(data: Pick<ClaudeUsageData, 'account' | 'providerType'>): string {
  const tier = data.account?.seatTier;
  if (tier) { return titleCase(tier); }
  return providerLabel(data.providerType);
}

/** Whole dollars: "$61", "$1,364". */
export function formatWholeUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

/** Cost in the last minute: "$0.42" (always two decimals). */
export function formatMinuteUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** Projected 5h / 7d utilization at reset from local spend pace, or null. */
export function projections(data: ClaudeUsageData): { p5h: number | null; p7d: number | null } {
  return {
    p5h: projectUtilization({
      utilization: data.utilization5h, windowCost: data.cost5h, recentCost: data.cost15m ?? 0,
      recentSpanSec: RECENT_5H_SEC, resetInSec: data.resetIn5h,
    }),
    p7d: data.has7dLimit ? projectUtilization({
      utilization: data.utilization7d, windowCost: data.cost7d, recentCost: data.cost6h ?? 0,
      recentSpanSec: RECENT_7D_SEC, resetInSec: data.resetIn7d,
    }) : null,
  };
}

/** One piece of the status bar text. Severity drives colours; name labels it in "segments" layout. */
export interface Segment {
  text: string
  /** 0 ok · 1 elevated · 2 high · 3 critical — only for usage meters / projections */
  severity?: number
  /** ThemeColor id used in the "segments" layout */
  color?: string
  /** ThemeColor id for the background (error / warning only) */
  background?: string
  /** Shown in VS Code's status bar menu (segments layout) */
  name?: string
  /** A separator between items / windows */
  separator?: boolean
  command?: string
}

const LEVEL_SEVERITY: Record<Level, number> = { ok: 0, elevated: 1, high: 2, critical: 3 };
const SEVERITY_COLOR = ['charts.green', 'charts.yellow', 'charts.orange', 'charts.red'];
const SEVERITY_DOT = ['🟢', '🟡', '🟠', '🔴'];
const PROJECTION_SEVERITY: Record<ProjectionLevel, number> = { fine: 0, close: 2, overshoot: 3 };
const DIM = 'descriptionForeground';

/** Project-cost suffix, omitted when it only repeats today's total. */
function projectSuffix(data: ClaudeUsageData, projectCosts: ProjectCostData[]): Segment | null {
  if (!config.showProjectCost || projectCosts.length === 0) { return null; }
  const total = projectCosts.reduce((s, p) => s + p.costToday, 0);
  if (Math.abs(total - data.costDay) < 0.005) { return null; }   // same as "today" — no new information
  const name = projectCosts.length === 1 ? truncateName(projectCosts[0].projectName) : 'PJ';
  return { text: `${name} ${formatWholeUsd(total)}`, name: vscode.l10n.t('Project cost') };
}

function sep(separator: string): Segment {
  return { text: separator.trim(), separator: true, color: DIM };
}

/** "5h ▰▰▱▱▱ 37%" (+ a coloured dot in dots mode) and the projection after it. */
function meterSegments(provider: string, label: string, used: number, projected: number | null): Segment[] {
  const sev = LEVEL_SEVERITY[utilizationLevel(used)];
  const dot = config.statusBarColorMode === 'dots' ? SEVERITY_DOT[sev] : '';
  const out: Segment[] = [{
    text: `${label} ${buildUtilizationBar(used)} ${dot}${formatPercent(used)}`,
    severity: sev, color: SEVERITY_COLOR[sev], name: `${provider} ${label}`,
  }];
  if (projected !== null) {
    const psev = PROJECTION_SEVERITY[projectionLevel(projected)];
    out.push({
      text: formatProjection(projected), severity: psev === 3 ? 2 : psev, color: SEVERITY_COLOR[psev],
      name: vscode.l10n.t('{0} {1} projection', provider, label),
    });
  }
  return out;
}

function providerTag(name: string): string {
  return config.showProviderName ? `[${name}] ` : '';
}

/**
 * Claude usage group: "[Claude] 5h ▰▰▱▱▱ 37% →¹¹⁰﹪ | 7d ▰▰▰▱▱ 50% →⁸²﹪".
 * Cost mode, other providers, a custom format and the stale / denied states keep
 * the classic label (without its 🤖, which leads the whole bar).
 */
export function usageSegments(data: ClaudeUsageData, projectCosts: ProjectCostData[] = [], separator = config.statusBarSeparator): Segment[] {
  const percentMode = data.providerType === 'claude-ai' && data.dataSource !== 'local-only' && config.displayMode === 'percent';
  if (!percentMode || config.statusBarFormat || data.limitStatus === 'denied' || data.dataSource === 'stale') {
    const classic = buildLabel(data, []).replace(/^🤖\s*/, '');
    const seg: Segment = { text: `${providerTag('Claude')}${classic}`, name: 'Claude' };
    if (data.dataSource === 'stale') { seg.color = DIM; }
    if (data.limitStatus === 'denied') {
      seg.severity = 3;
      seg.background = 'statusBarItem.errorBackground';
      seg.color = 'statusBarItem.errorForeground';
    }
    const pj = projectSuffix(data, projectCosts);
    return pj ? [seg, sep(separator), pj] : [seg];
  }
  const { p5h, p7d } = projections(data);
  const out = meterSegments('Claude', '5h', data.utilization5h, p5h);
  out[0].text = `${providerTag('Claude')}${out[0].text}`;
  if (data.has7dLimit) {
    out.push(sep(separator), ...meterSegments('Claude', '7d', data.utilization7d, p7d));
  }
  const pj = projectSuffix(data, projectCosts);
  if (pj) { out.push(sep(separator), pj); }
  return out;
}

/** Codex usage group: "[Codex] 5h ▰▱▱▱▱ 12% →²⁰﹪ | 7d ▱▱▱▱▱ 3%" — [] when Codex is not used here. */
export function codexUsageSegments(codex: CodexUsage | null | undefined, separator = config.statusBarSeparator): Segment[] {
  if (!codex) { return []; }
  const out: Segment[] = [];
  if (codex.window5h) { out.push(...meterSegments('Codex', '5h', codex.window5h.usedPercent, codex.window5h.projected)); }
  if (codex.window7d) {
    if (out.length) { out.push(sep(separator)); }
    out.push(...meterSegments('Codex', '7d', codex.window7d.usedPercent, codex.window7d.projected));
  }
  if (!out.length) { out.push({ text: `${vscode.l10n.t('Today')} ${formatWholeUsd(codex.costDay)}`, name: 'Codex' }); }
  out[0].text = `${providerTag('Codex')}${out[0].text}`;
  return out;
}

/** Segments of one configurable item, or [] when there is nothing to show. */
export function itemSegments(
  id: StatusBarItemId, data: ClaudeUsageData, projectCosts: ProjectCostData[] = [], separator = config.statusBarSeparator,
): Segment[] {
  const a = data.account;
  const cx = data.codex;
  const tag = (s: string) => (config.showProviderName ? `Codex ${s}` : s);
  const one = (text: string | null, name: string, command?: string): Segment[] => (text ? [{ text, name, command }] : []);
  switch (id) {
    case 'usage': return usageSegments(data, projectCosts, separator);
    case 'email': return one(a?.email ? `$(account) ${formatEmail(a.email)}` : null, vscode.l10n.t('Claude email'), 'vscode-claude-status.copyAccountEmail');
    case 'name': return one(a?.displayName ? `$(person) ${a.displayName}` : null, vscode.l10n.t('Claude account name'));
    case 'organization': return one(a?.organizationName ? `$(organization) ${a.organizationName}` : null, vscode.l10n.t('Claude organization'));
    case 'plan': return one(`$(star-empty) ${planLabel(data)}`, vscode.l10n.t('Claude plan'));
    case 'model': return one(data.model ? `$(sparkle) ${shortModelName(data.model)}` : null, vscode.l10n.t('Claude model'));
    case 'lastMinute': return one(`$(pulse) ${formatMinuteUsd(data.cost1m ?? 0)}/${vscode.l10n.t('min')}`, vscode.l10n.t('Claude last minute'));
    case 'costToday': return one(`${vscode.l10n.t('Today')} ${formatWholeUsd(data.costDay)}`, vscode.l10n.t('Claude cost today'));
    case 'costMonth': return one(`${vscode.l10n.t('Month')} ${formatWholeUsd(data.costMonth)}`, vscode.l10n.t('Claude cost this month'));
    case 'reset5h':
      return one(data.providerType === 'claude-ai' && data.resetIn5h > 0 ? `$(history) ${formatDuration(data.resetIn5h)}` : null, vscode.l10n.t('Claude 5h reset'));
    case 'lastUpdated':
      return one(`$(sync) ${data.cacheAge < 60 ? vscode.l10n.t('just now') : formatDuration(data.cacheAge)}`, vscode.l10n.t('Claude data age'));
    case 'codex.usage': return codexUsageSegments(cx, separator);
    case 'codex.lastMinute': return one(cx ? `$(pulse) ${tag(formatMinuteUsd(cx.cost1m))}/${vscode.l10n.t('min')}` : null, vscode.l10n.t('Codex last minute'));
    case 'codex.email': return one(cx?.email ? `$(account) ${tag(formatEmail(cx.email))}` : null, vscode.l10n.t('Codex email'));
    case 'codex.plan': return one(cx?.planType ? `$(star-empty) ${tag(titleCase(cx.planType))}` : null, vscode.l10n.t('Codex plan'));
    case 'codex.model': return one(cx?.model ? `$(sparkle) ${cx.model}` : null, vscode.l10n.t('Codex model'));
    case 'codex.costToday': return one(cx ? tag(`${vscode.l10n.t('Today')} ${formatWholeUsd(cx.costDay)}`) : null, vscode.l10n.t('Codex cost today'));
    case 'codex.costMonth': return one(cx ? tag(`${vscode.l10n.t('Month')} ${formatWholeUsd(cx.costMonth)}`) : null, vscode.l10n.t('Codex cost this month'));
    case 'codex.reset': {
      const w = cx?.window5h ?? cx?.window7d;
      return one(w && w.resetInSec > 0 ? `$(history) ${tag(formatDuration(w.resetInSec))}` : null, vscode.l10n.t('Codex reset'));
    }
  }
}

/** Plain text of one item (for previews). */
export function buildItemText(id: StatusBarItemId, data: ClaudeUsageData, projectCosts: ProjectCostData[] = []): string | null {
  const segs = itemSegments(id, data, projectCosts);
  return segs.length ? segs.map(s => s.text).join(' ') : null;
}

/**
 * Every segment of the status bar: "🤖" then the items chosen in
 * claudeStatus.statusBar.items, in order, with a separator between items.
 * Not-logged-in / no-data states fall back to the standard label.
 */
export function buildSegments(
  data: ClaudeUsageData, projectCosts: ProjectCostData[] = [],
  items: StatusBarItemId[] = config.statusBarItems, separator: string = config.statusBarSeparator,
): Segment[] {
  if (data.dataSource === 'no-credentials' || data.dataSource === 'no-data') {
    const codex = items.some(i => i.startsWith('codex.')) ? codexUsageSegments(data.codex, separator) : [];
    return [{ text: buildLabel(data, projectCosts), name: 'Claude' }, ...(codex.length ? [sep(separator), ...codex] : [])];
  }
  const groups = (items.length ? items : ['usage' as const])
    .map(id => itemSegments(id, data, projectCosts, separator))
    .filter(g => g.length);
  if (!groups.length) { groups.push(usageSegments(data, projectCosts, separator)); }
  const out: Segment[] = [];
  groups.forEach((g, i) => {
    if (i > 0 && separator.trim()) { out.push(sep(separator)); }
    out.push(...g);
  });
  out[0] = { ...out[0], text: `🤖 ${out[0].text}` };
  return out;
}

/** The whole status bar as one string — what the default single-item layout shows. */
export function buildStatusText(
  data: ClaudeUsageData, projectCosts: ProjectCostData[] = [],
  items: StatusBarItemId[] = config.statusBarItems, separator: string = config.statusBarSeparator,
): string {
  return buildSegments(data, projectCosts, items, separator).map(s => s.text).join(' ');
}

/** Highest severity among the segments (−1 when none carry one). */
export function worstSeverity(segments: Segment[]): number {
  return segments.reduce((m, s) => (s.severity !== undefined && s.severity > m ? s.severity : m), -1);
}

function applyFormat(format: string, data: ClaudeUsageData): string {
  const { utilization5h, utilization7d, cost5h, cost7d, costDay } = data;
  const a = data.account;
  return format
    .replace(/\$\{email\}/g, a?.email ? formatEmail(a.email) : '')
    .replace(/\$\{name\}/g, a?.displayName ?? '')
    .replace(/\$\{org\}/g, a?.organizationName ?? '')
    .replace(/\$\{plan\}/g, planLabel(data))
    .replace(/\$\{model\}/g, data.model ? shortModelName(data.model) : '')
    .replace(/\$\{usage5h\}/g, `${Math.round(utilization5h * 100)}`)
    .replace(/\$\{usage7d\}/g, `${Math.round(utilization7d * 100)}`)
    .replace(/\$\{bar5h\}/g, buildUtilizationBar(utilization5h))
    .replace(/\$\{bar7d\}/g, buildUtilizationBar(utilization7d))
    .replace(/\$\{cost5h\}/g, cost5h.toFixed(2))
    .replace(/\$\{cost7d\}/g, cost7d.toFixed(2))
    .replace(/\$\{costDay\}/g, costDay.toFixed(2))
    .replace(/\$\{costMonth\}/g, data.costMonth.toFixed(2))
    .replace(/\$\{reset5h\}/g, formatDuration(data.resetIn5h))
    .replace(/\$\{reset7d\}/g, formatDuration(data.resetIn7d));
}

/**
 * Whether to show the 5h / 7d window figures. Always for Claude.ai
 * subscriptions; for pay-as-you-go providers (API key, Bedrock, unknown) only
 * while claudeStatus.payAsYouGo.showTimeWindows is on (default).
 */
export function showTimeWindows(data: Pick<ClaudeUsageData, 'providerType'>): boolean {
  return data.providerType === 'claude-ai' || config.payAsYouGoShowTimeWindows;
}

export function buildLabel(data: ClaudeUsageData, projectCosts: ProjectCostData[] = []): string {
  const { dataSource, utilization5h, utilization7d, limitStatus, cost5h, costDay, cost7d, cacheAge, has7dLimit, providerType } = data;
  const displayMode = config.displayMode;

  if (dataSource === 'no-credentials') {
    return vscode.l10n.t('🤖 Not logged in');
  }
  if (dataSource === 'no-data') {
    return vscode.l10n.t('🤖 Claude: run refresh');
  }

  const customFormat = config.statusBarFormat;
  if (customFormat) {
    return applyFormat(customFormat, data);
  }

  const isStale = dataSource === 'stale';
  const staleSuffix = isStale ? ` [${formatDuration(cacheAge)} ago]` : '';

  // Non-Claude.ai providers (Bedrock, API key, local-only) always use cost mode
  const useCostMode = providerType !== 'claude-ai' || dataSource === 'local-only' || displayMode === 'cost';

  let part5h: string;
  let part7d: string;

  if (useCostMode && !showTimeWindows(data)) {
    // Pay-as-you-go without time windows: today's spend only
    part5h = `${vscode.l10n.t('Today')}:$${costDay.toFixed(2)}`;
    part7d = '';
  } else if (useCostMode) {
    part5h = `5h:$${cost5h.toFixed(2)}`;
    part7d = ` 7d:$${cost7d.toFixed(2)}`;
  } else {
    // percent mode — Claude.ai only
    if (limitStatus === 'denied') {
      part5h = `5h:100%✗`;
      part7d = '';
    } else {
      const spark5h = config.showSparkline ? `${buildUtilizationBar(utilization5h)} ` : '';
      const warn5h = utilization5h >= 0.75 ? '⚠' : '';
      part5h = `5h:${spark5h}${formatPercent(utilization5h)}${warn5h}`;
      if (has7dLimit) {
        const warn7d = utilization7d >= 0.75 ? '⚠' : '';
        part7d = ` 7d:${formatPercent(utilization7d)}${warn7d}`;
      } else {
        part7d = '';
      }
    }
  }

  // Project cost suffix
  let projectPart = '';
  const projectTotal = projectCosts.reduce((s, p) => s + p.costToday, 0);
  // A project figure equal to today's total repeats information — leave it out
  if (config.showProjectCost && projectCosts.length > 0 && Math.abs(projectTotal - data.costDay) >= 0.005) {
    if (projectCosts.length === 1) {
      const pj = projectCosts[0];
      const shortName = truncateName(pj.projectName);
      projectPart = ` | ${shortName}:$${pj.costToday.toFixed(2)}`;
    } else {
      // Multi-root: aggregate
      const total = projectCosts.reduce((sum, p) => sum + p.costToday, 0);
      projectPart = ` | PJ:$${total.toFixed(2)}`;
    }
  }

  const main = `🤖 ${part5h}${part7d}${projectPart}`;
  return isStale ? `${main}${staleSuffix}` : main;
}

export function buildTooltip(data: ClaudeUsageData, projectCosts: ProjectCostData[] = []): string {
  const {
    utilization5h, utilization7d, resetIn5h, resetIn7d,
    cost5h, costDay, cost7d, tokensIn5h, tokensOut5h,
    cacheAge, dataSource, has7dLimit, providerType,
  } = data;

  if (dataSource === 'no-credentials') {
    return vscode.l10n.t('Claude Code is not logged in.\nRun: claude login');
  }
  if (dataSource === 'no-data') {
    return vscode.l10n.t('No usage data found.\nClick to open dashboard →');
  }

  const lastUpdated = cacheAge < 60
    ? vscode.l10n.t('just now')
    : vscode.l10n.t('{0} ago', formatDuration(cacheAge));
  const lines: string[] = [];

  if (providerType === 'claude-ai') {
    // Rate limit section — only for Claude.ai subscriptions
    const bar5h = buildBar(utilization5h, 8);
    lines.push(
      vscode.l10n.t('Claude Code Usage'),
      '─────────────────────────────',
      `5h window:   ${formatPercent(utilization5h)} [${bar5h}] resets in ${formatDuration(resetIn5h)}`,
    );
    if (has7dLimit) {
      const bar7d = buildBar(utilization7d, 8);
      lines.push(`7d window:   ${formatPercent(utilization7d)} [${bar7d}] resets in ${formatDuration(resetIn7d)}`);
    }
    const { p5h, p7d } = projections(data);
    if (p5h !== null) {
      lines.push(vscode.l10n.t('5h at reset (pace of last 15 min): ~{0}', formatPercent(p5h)) + (p5h >= 1 ? ' ⚠' : ''));
    }
    if (p7d !== null) {
      lines.push(vscode.l10n.t('7d at reset (pace of last 6 h): ~{0}', formatPercent(p7d)) + (p7d >= 1 ? ' ⚠' : ''));
    }
    lines.push('');
  } else {
    lines.push(`Claude Code (${providerLabel(providerType)})`, '─────────────────────────────', '');
  }

  lines.push(vscode.l10n.t('Token Cost (local)'), '─────────────────────────────');
  if (showTimeWindows(data)) {
    lines.push(
      `5h:   in:${formatTokens(tokensIn5h)} out:${formatTokens(tokensOut5h)}  $${cost5h.toFixed(2)}`,
      `day:  $${costDay.toFixed(2)}`,
      `7d:   $${cost7d.toFixed(2)}`,
    );
  } else {
    lines.push(`${vscode.l10n.t('Today')}: $${costDay.toFixed(2)}`);
  }
  lines.push(`${vscode.l10n.t('This month')}: ${formatMonthCost(data)}`);
  lines.push(`${vscode.l10n.t('Last minute')}: ${formatMinuteUsd(data.cost1m ?? 0)}`);

  if (projectCosts.length > 0) {
    lines.push('');
    for (const pj of projectCosts) {
      lines.push(vscode.l10n.t('Project: {0}', pj.projectName));
      lines.push(`  ${vscode.l10n.t('Today')}: $${pj.costToday.toFixed(2)}  |  ${vscode.l10n.t('7 days')}: $${pj.cost7d.toFixed(2)}`);
    }
  }

  const account = data.account;
  if (account || data.model) {
    lines.push('', vscode.l10n.t('Account'), '─────────────────────────────');
    if (account?.email) { lines.push(`${vscode.l10n.t('Email')}: ${account.email}`); }
    if (account?.displayName) { lines.push(`${vscode.l10n.t('Name')}: ${account.displayName}`); }
    if (account?.organizationName) {
      const role = account.organizationRole ? ` (${account.organizationRole})` : '';
      lines.push(`${vscode.l10n.t('Organization')}: ${account.organizationName}${role}`);
    }
    if (account) { lines.push(`${vscode.l10n.t('Plan')}: ${planLabel(data)}`); }
    if (data.model) { lines.push(`${vscode.l10n.t('Model')}: ${shortModelName(data.model)} (${data.model})`); }
  }

  const cx = data.codex;
  if (cx) {
    lines.push('', vscode.l10n.t('Codex'), '─────────────────────────────');
    const win = (label: string, w: NonNullable<typeof cx.window5h>) => {
      const proj = w.projected !== null ? `  →  ~${formatPercent(w.projected)} at reset${w.projected >= 1 ? ' ⚠' : ''}` : '';
      lines.push(`${label}:   ${formatPercent(w.usedPercent)} [${buildBar(w.usedPercent, 8)}] resets in ${formatDuration(w.resetInSec)}${proj}`);
    };
    if (cx.window5h) { win('5h window', cx.window5h); }
    if (cx.window7d) { win('7d window', cx.window7d); }
    if (!cx.window5h && !cx.window7d) { lines.push(vscode.l10n.t('No rate-limit snapshot yet')); }
    lines.push(`${vscode.l10n.t('Today')}: ${formatWholeUsd(cx.costDay)}  ·  ${vscode.l10n.t('This month')}: ${formatWholeUsd(cx.costMonth)}  ·  ${vscode.l10n.t('Last minute')}: ${formatMinuteUsd(cx.cost1m)}  (${vscode.l10n.t('estimate')})`);
    if (cx.email) { lines.push(`${vscode.l10n.t('Email')}: ${cx.email}`); }
    if (cx.planType) { lines.push(`${vscode.l10n.t('Plan')}: ${titleCase(cx.planType)}`); }
    if (cx.model) { lines.push(`${vscode.l10n.t('Model')}: ${cx.model}`); }
  }

  lines.push('', vscode.l10n.t('Last updated: {0}', lastUpdated), vscode.l10n.t('Click to open dashboard →'));
  return lines.join('\n');
}

function applyColor(item: vscode.StatusBarItem, data: ClaudeUsageData): void {
  const { limitStatus, dataSource, providerType } = data;

  if (dataSource === 'no-credentials') {
    item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    item.color = new vscode.ThemeColor('statusBarItem.errorForeground');
    return;
  }

  if (dataSource === 'stale') {
    item.backgroundColor = undefined;
    item.color = new vscode.ThemeColor('descriptionForeground');
    return;
  }

  // Non-Claude.ai providers don't have rate limits — no warning/error colors
  if (providerType !== 'claude-ai') {
    item.backgroundColor = undefined;
    item.color = undefined;
    return;
  }

  switch (limitStatus) {
    case 'denied':
      item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      item.color = new vscode.ThemeColor('statusBarItem.errorForeground');
      break;
    case 'allowed_warning':
      item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      item.color = new vscode.ThemeColor('statusBarItem.warningForeground');
      break;
    default:
      item.backgroundColor = undefined;
      item.color = undefined;
  }
}

/**
 * Renders the segments as adjacent status bar items — a single item can only
 * have one colour, so each coloured piece (5h meter, its projection, 7d meter,
 * …) gets its own. Items are kept in a pool and only recreated when the number
 * of segments or the alignment changes, so the bar does not flicker.
 */
/**
 * Renders the status bar.
 * - "single" layout (default): ONE status bar item with the whole line. In
 *   colorMode "worst" the item takes the colour of the worst level (no colour
 *   while everything is below 50%); "dots" puts 🟢🟡🟠🔴 before each percentage.
 * - "segments" layout: one item per coloured piece (separators are folded into
 *   the piece before them, so they are never separately clickable).
 */
export class StatusBarManager {
  private items: vscode.StatusBarItem[] = [];
  private key = '';
  private static readonly BASE_PRIORITY = 100;

  constructor() {
    this.renderItems([{ text: vscode.l10n.t('🤖 AI usage: loading...') }], undefined, 'single');
  }

  private ensureItems(names: string[]): void {
    const alignment = config.statusBarAlignment;
    const key = `${alignment}|${names.join('\u0001')}`;
    if (key === this.key) { return; }
    this.items.forEach(i => i.dispose());
    this.key = key;
    const align = alignment === 'right' ? vscode.StatusBarAlignment.Right : vscode.StatusBarAlignment.Left;
    this.items = names.map((name, i) => {
      const id = names.length === 1 ? 'claudeStatus.main' : `claudeStatus.segment.${i}`;
      const item = vscode.window.createStatusBarItem(id, align, StatusBarManager.BASE_PRIORITY - i / 1000);
      item.name = name;
      return item;
    });
  }

  private renderItems(segments: Segment[], tooltip: string | undefined, layout: 'single' | 'segments'): void {
    if (layout === 'single') {
      this.ensureItems([vscode.l10n.t('AI Usage')]);
      const item = this.items[0];
      item.text = segments.map(s => s.text).join(' ');
      item.tooltip = tooltip;
      const sev = worstSeverity(segments);
      const special = segments.find(s => s.background);
      if (special) {
        item.backgroundColor = new vscode.ThemeColor(special.background as string);
        item.color = special.color ? new vscode.ThemeColor(special.color) : undefined;
      } else {
        item.backgroundColor = undefined;
        item.color = config.statusBarColorMode === 'worst' && sev >= 1 ? new vscode.ThemeColor(SEVERITY_COLOR[sev]) : undefined;
      }
      item.command = 'vscode-claude-status.openDashboard';
      item.show();
      return;
    }
    // segments: fold each separator into the piece before it
    const folded: Segment[] = [];
    for (const s of segments) {
      if (s.separator && folded.length) {
        folded[folded.length - 1] = { ...folded[folded.length - 1], text: `${folded[folded.length - 1].text} ${s.text}` };
      } else {
        folded.push({ ...s });
      }
    }
    this.ensureItems(folded.map(s => (s.name ? `AI Usage: ${s.name}` : vscode.l10n.t('AI Usage'))));
    folded.forEach((seg, i) => {
      const item = this.items[i];
      item.text = seg.text;
      item.tooltip = tooltip;
      const color = config.statusBarColorMode === 'none' ? undefined : seg.color;
      item.color = color ? new vscode.ThemeColor(color) : undefined;
      item.backgroundColor = seg.background ? new vscode.ThemeColor(seg.background) : undefined;
      item.command = seg.command ?? 'vscode-claude-status.openDashboard';
      item.show();
    });
  }

  update(data: ClaudeUsageData, projectCosts: ProjectCostData[] = []): void {
    this.renderItems(buildSegments(data, projectCosts), buildTooltip(data, projectCosts), config.statusBarLayout);
    if (data.dataSource === 'no-credentials' || data.dataSource === 'no-data') {
      applyColor(this.items[0], data);
    }
  }

  dispose(): void {
    this.items.forEach(i => i.dispose());
    this.items = [];
    this.key = '';
  }
}
