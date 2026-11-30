import * as vscode from 'vscode';
import type { ClaudeProvider } from './data/apiClient';
import type { CostOptions, ModelPricingOverrides, TokenPricing } from './data/pricing';
import { CodexRates, DEFAULT_CODEX_RATES } from './data/codex';

export class ExtensionConfig {
  private get cfg() {
    return vscode.workspace.getConfiguration('claudeStatus');
  }

  get displayMode(): 'percent' | 'cost' {
    return this.cfg.get('displayMode', 'percent');
  }

  get statusBarAlignment(): 'left' | 'right' {
    return this.cfg.get('statusBar.alignment', 'left');
  }

  get showProjectCost(): boolean {
    return this.cfg.get('statusBar.showProjectCost', true);
  }

  get statusBarFormat(): string | null {
    return this.cfg.get('statusBar.format', null);
  }

  // Pay-as-you-go providers (API key, Bedrock, …) have no 5h / 7d rate-limit
  // windows; this hides the window-based figures for them
  get payAsYouGoShowTimeWindows(): boolean {
    return this.cfg.get('payAsYouGo.showTimeWindows', true);
  }

  get showSparkline(): boolean {
    return this.cfg.get('statusBar.showSparkline', false);
  }

  /** Ordered list of segments shown in the status bar item. */
  get statusBarItems(): StatusBarItemId[] {
    const v = this.cfg.get<unknown>('statusBar.items', DEFAULT_STATUS_BAR_ITEMS);
    if (!Array.isArray(v)) { return [...DEFAULT_STATUS_BAR_ITEMS]; }
    const seen = new Set<StatusBarItemId>();
    for (const x of v) {
      if (typeof x === 'string' && (STATUS_BAR_ITEM_IDS as readonly string[]).includes(x)) {
        seen.add(x as StatusBarItemId);
      }
    }
    return [...seen];
  }

  /** "single" = one status bar item (default); "segments" = one item per coloured piece. */
  get statusBarLayout(): 'single' | 'segments' {
    return this.cfg.get('statusBar.layout', 'single');
  }

  /** How usage levels are coloured: whole item by the worst level, coloured dots, or not at all. */
  get statusBarColorMode(): 'worst' | 'dots' | 'none' {
    return this.cfg.get('statusBar.colorMode', 'worst');
  }

  get showProviderName(): boolean {
    return this.cfg.get('statusBar.showProviderName', true);
  }

  get codexHome(): string {
    return this.cfg.get('codex.home', '');
  }

  get codexRates(): CodexRates {
    const v = this.cfg.get<Partial<CodexRates>>('codex.pricing', {});
    const n = (x: unknown, d: number) => (typeof x === 'number' && x >= 0 ? x : d);
    return {
      inputPerMillion: n(v?.inputPerMillion, DEFAULT_CODEX_RATES.inputPerMillion),
      cachedInputPerMillion: n(v?.cachedInputPerMillion, DEFAULT_CODEX_RATES.cachedInputPerMillion),
      outputPerMillion: n(v?.outputPerMillion, DEFAULT_CODEX_RATES.outputPerMillion),
    };
  }

  async update(key: string, value: unknown): Promise<void> {
    await this.cfg.update(key, value, vscode.ConfigurationTarget.Global);
  }

  get statusBarSeparator(): string {
    return this.cfg.get('statusBar.separator', ' | ');
  }

  get emailDisplay(): 'full' | 'username' | 'masked' {
    return this.cfg.get('account.emailDisplay', 'full');
  }

  /** How often the status bar re-renders (and an idle realtime poll may run), in seconds. */
  get refreshIntervalSeconds(): number {
    const v = this.cfg.get<number>('refreshIntervalSeconds', 30);
    return typeof v === 'number' && isFinite(v) ? Math.min(3600, Math.max(10, Math.round(v))) : 30;
  }

  get cacheTtlSeconds(): number {
    return this.cfg.get('cache.ttlSeconds', 300);
  }

  get realtimeEnabled(): boolean {
    return this.cfg.get('realtime.enabled', false);
  }

  get rateLimitApiEnabled(): boolean {
    return this.cfg.get('rateLimitApi.enabled', true);
  }

  get dailyBudget(): number | null {
    return this.cfg.get('budget.dailyUsd', null);
  }

  get weeklyBudget(): number | null {
    return this.cfg.get('budget.weeklyUsd', null);
  }

  get monthlyBudget(): number | null {
    return this.cfg.get('budget.monthlyUsd', null);
  }

  get budgetAlertThreshold(): number {
    return this.cfg.get('budget.alertThresholdPercent', 80);
  }

  get rateLimitWarning(): boolean {
    return this.cfg.get('notifications.rateLimitWarning', true);
  }

  get rateLimitWarningThresholdMinutes(): number {
    return this.cfg.get('notifications.rateLimitWarningThresholdMinutes', 30);
  }

  get budgetWarning(): boolean {
    return this.cfg.get('notifications.budgetWarning', true);
  }

  get heatmapDays(): number {
    return this.cfg.get('heatmap.days', 90);
  }

  get credentialsPath(): string | null {
    const v = this.cfg.get<string | null>('credentials.path', null);
    return v || null;
  }

  get claudeHome(): string {
    return this.cfg.get('claudeHome', '.claude');
  }

  get claudeProvider(): 'auto' | ClaudeProvider {
    return this.cfg.get('claudeProvider', 'auto');
  }

  get tokenPricing(): TokenPricing {
    return {
      inputPerMillion:      this.cfg.get('pricing.inputPerMillion', 3.00),
      outputPerMillion:     this.cfg.get('pricing.outputPerMillion', 15.00),
      cacheReadPerMillion:  this.cfg.get('pricing.cacheReadPerMillion', 0.30),
      cacheCreatePerMillion: this.cfg.get('pricing.cacheCreatePerMillion', 3.75),
    };
  }

  get useModelPricing(): boolean {
    return this.cfg.get('pricing.useModelPricing', true);
  }

  get modelPricingOverrides(): ModelPricingOverrides {
    const v = this.cfg.get<unknown>('pricing.modelOverrides', {});
    return v && typeof v === 'object' && !Array.isArray(v) ? v as ModelPricingOverrides : {};
  }

  get costOptions(): CostOptions {
    return {
      pricing: this.tokenPricing,
      useModelPricing: this.useModelPricing,
      modelOverrides: this.modelPricingOverrides,
    };
  }

  async setDisplayMode(mode: 'percent' | 'cost'): Promise<void> {
    await this.cfg.update('displayMode', mode, vscode.ConfigurationTarget.Global);
  }

  async setDailyBudget(value: number | null): Promise<void> {
    await this.cfg.update('budget.dailyUsd', value, vscode.ConfigurationTarget.Global);
  }

  async setStatusBarFormat(value: string | null): Promise<void> {
    await this.cfg.update('statusBar.format', value || null, vscode.ConfigurationTarget.Global);
  }

  async setStatusBarItems(items: StatusBarItemId[]): Promise<void> {
    await this.cfg.update('statusBar.items', items, vscode.ConfigurationTarget.Global);
  }

  async setRefreshIntervalSeconds(value: number): Promise<void> {
    await this.cfg.update('refreshIntervalSeconds', value, vscode.ConfigurationTarget.Global);
  }

  async setCacheTtlSeconds(value: number): Promise<void> {
    await this.cfg.update('cache.ttlSeconds', value, vscode.ConfigurationTarget.Global);
  }
}

/** Segments the status bar can show, in the order the picker lists them. */
export const STATUS_BAR_ITEM_IDS = [
  // Claude Code
  'usage', 'lastMinute', 'email', 'name', 'organization', 'plan', 'model',
  'costToday', 'costMonth', 'reset5h', 'lastUpdated',
  // OpenAI Codex CLI
  'codex.usage', 'codex.lastMinute', 'codex.email', 'codex.plan', 'codex.model',
  'codex.costToday', 'codex.costMonth', 'codex.reset',
] as const;
export type StatusBarItemId = typeof STATUS_BAR_ITEM_IDS[number];
export const DEFAULT_STATUS_BAR_ITEMS: StatusBarItemId[] = [
  'usage', 'lastMinute', 'name', 'costToday', 'costMonth', 'reset5h', 'codex.usage',
];

export const config = new ExtensionConfig();
