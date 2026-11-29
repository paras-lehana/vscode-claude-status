import * as vscode from 'vscode';
import { ClaudeUsageData, ProjectCostData } from './data/dataManager';
import type { ClaudeProvider } from './data/apiClient';
import { config, StatusBarItemId } from './config';
import { shortModelName } from './data/claudeSettings';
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

/** Text of one configurable status bar segment, or null when there is nothing to show. */
export function buildItemText(
  id: StatusBarItemId, data: ClaudeUsageData, projectCosts: ProjectCostData[] = [],
): string | null {
  const a = data.account;
  switch (id) {
    case 'usage': return buildLabel(data, projectCosts);
    case 'email': return a?.email ? `$(account) ${formatEmail(a.email)}` : null;
    case 'name': return a?.displayName ? `$(person) ${a.displayName}` : null;
    case 'organization': return a?.organizationName ? `$(organization) ${a.organizationName}` : null;
    case 'plan': return `$(star-empty) ${planLabel(data)}`;
    case 'model': return data.model ? `$(sparkle) ${shortModelName(data.model)}` : null;
    case 'costToday': return `${vscode.l10n.t('Today')} $${data.costDay.toFixed(2)}`;
    case 'costMonth': return `${vscode.l10n.t('Month')} $${data.costMonth.toFixed(2)}`;
    case 'reset5h':
      return data.providerType === 'claude-ai' && data.resetIn5h > 0
        ? `$(history) ${formatDuration(data.resetIn5h)}` : null;
    case 'lastUpdated':
      return `$(sync) ${data.cacheAge < 60 ? vscode.l10n.t('just now') : formatDuration(data.cacheAge)}`;
  }
}

/**
 * Full status bar text: the segments chosen in claudeStatus.statusBar.items, in
 * order, joined by claudeStatus.statusBar.separator. Not-logged-in / no-data
 * states and an empty selection fall back to the standard usage label.
 */
export function buildStatusText(
  data: ClaudeUsageData, projectCosts: ProjectCostData[] = [],
  items: StatusBarItemId[] = config.statusBarItems, separator: string = config.statusBarSeparator,
): string {
  if (data.dataSource === 'no-credentials' || data.dataSource === 'no-data' || items.length === 0) {
    return buildLabel(data, projectCosts);
  }
  const parts = items.map(id => buildItemText(id, data, projectCosts)).filter((s): s is string => !!s);
  return parts.length ? parts.join(separator) : buildLabel(data, projectCosts);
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
  if (config.showProjectCost && projectCosts.length > 0) {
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

export class StatusBarManager {
  private item: vscode.StatusBarItem;

  constructor() {
    const alignment = config.statusBarAlignment === 'right'
      ? vscode.StatusBarAlignment.Right
      : vscode.StatusBarAlignment.Left;
    this.item = vscode.window.createStatusBarItem(alignment, 100);
    this.item.name = vscode.l10n.t('Claude Code Usage');
    this.item.command = 'vscode-claude-status.openDashboard';
    this.item.text = vscode.l10n.t('🤖 Claude: loading...');
    this.item.show();
  }

  update(data: ClaudeUsageData, projectCosts: ProjectCostData[] = []): void {
    this.item.text = buildStatusText(data, projectCosts);
    this.item.tooltip = buildTooltip(data, projectCosts);
    applyColor(this.item, data);
  }

  dispose(): void {
    this.item.dispose();
  }
}
