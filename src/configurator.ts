import * as vscode from 'vscode';
import { config, STATUS_BAR_ITEM_IDS, StatusBarItemId, DEFAULT_STATUS_BAR_ITEMS } from './config';
import { DataManager } from './data/dataManager';
import { buildItemText, buildStatusText } from './statusBar';

// "AI Usage: Configure Status Bar…" — a small settings page: tick items, drag
// (or ↑ ↓) to reorder, pick layout / colours / polling. Every change is written
// to the user settings at once, so the status bar updates live.

export function itemTitle(id: StatusBarItemId): string {
  const t = vscode.l10n.t;
  switch (id) {
    case 'usage': return t('5h | 7d meters with projections');
    case 'lastMinute': return t('Cost in the last minute');
    case 'email': return t('Signed-in email');
    case 'name': return t('Account name');
    case 'organization': return t('Organization');
    case 'plan': return t('Plan / seat tier');
    case 'model': return t('Default model');
    case 'costToday': return t('Cost today');
    case 'costMonth': return t('Cost this month');
    case 'reset5h': return t('Time until 5h reset');
    case 'lastUpdated': return t('Rate-limit data age');
    case 'codex.usage': return t('5h | 7d meters with projections');
    case 'codex.lastMinute': return t('Cost in the last minute (estimate)');
    case 'codex.email': return t('Signed-in email');
    case 'codex.plan': return t('Plan');
    case 'codex.model': return t('Model');
    case 'codex.costToday': return t('Cost today (estimate)');
    case 'codex.costMonth': return t('Cost this month (estimate)');
    case 'codex.reset': return t('Time until reset');
  }
}

const providerOf = (id: StatusBarItemId) => (id.startsWith('codex.') ? 'Codex' : 'Claude');

export class StatusBarConfigurator {
  private static current: StatusBarConfigurator | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  static show(dataManager: DataManager): void {
    if (StatusBarConfigurator.current) {
      StatusBarConfigurator.current.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'claudeStatus.configurator', vscode.l10n.t('AI Usage: Status Bar'), vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false },
    );
    StatusBarConfigurator.current = new StatusBarConfigurator(panel, dataManager);
  }

  private constructor(private readonly panel: vscode.WebviewPanel, private readonly dataManager: DataManager) {
    panel.webview.html = this.html();
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage(m => this.onMessage(m), null, this.disposables);
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('claudeStatus')) { this.post(); }
    }, null, this.disposables);
    dataManager.onDidUpdate(() => this.post(), null, this.disposables);
  }

  private state() {
    const data = this.dataManager.getLastData();
    const costs = this.dataManager.getLastProjectCosts();
    const enabled = config.statusBarItems;
    const order = [...enabled, ...STATUS_BAR_ITEM_IDS.filter(id => !enabled.includes(id))];
    return {
      items: order.map(id => ({
        id, provider: providerOf(id), title: itemTitle(id), enabled: enabled.includes(id),
        preview: data ? (buildItemText(id, data, costs) ?? '') : '',
      })),
      preview: data ? buildStatusText(data, costs) : vscode.l10n.t('(waiting for data…)'),
      options: {
        layout: config.statusBarLayout,
        colorMode: config.statusBarColorMode,
        showProviderName: config.showProviderName,
        emailDisplay: config.emailDisplay,
        separator: config.statusBarSeparator,
        displayMode: config.displayMode,
        refreshIntervalSeconds: config.refreshIntervalSeconds,
        cacheTtlSeconds: config.cacheTtlSeconds,
        showProjectCost: config.showProjectCost,
      },
    };
  }

  private post(): void {
    this.panel.webview.postMessage({ type: 'state', state: this.state() }).then(undefined, () => {});
  }

  private async onMessage(m: { type: string; key?: string; value?: unknown; items?: string[] }): Promise<void> {
    if (m.type === 'ready') { this.post(); return; }
    if (m.type === 'items' && Array.isArray(m.items)) {
      const valid = m.items.filter((x): x is StatusBarItemId => (STATUS_BAR_ITEM_IDS as readonly string[]).includes(x));
      await config.setStatusBarItems(valid);
      return;
    }
    if (m.type === 'reset') {
      await config.setStatusBarItems([...DEFAULT_STATUS_BAR_ITEMS]);
      for (const k of ['statusBar.layout', 'statusBar.colorMode', 'statusBar.showProviderName', 'statusBar.separator', 'account.emailDisplay', 'refreshIntervalSeconds']) {
        await config.update(k, undefined);
      }
      return;
    }
    const allowed: Record<string, (v: unknown) => boolean> = {
      'statusBar.layout': v => v === 'single' || v === 'segments',
      'statusBar.colorMode': v => v === 'worst' || v === 'dots' || v === 'none',
      'statusBar.showProviderName': v => typeof v === 'boolean',
      'statusBar.showProjectCost': v => typeof v === 'boolean',
      'account.emailDisplay': v => v === 'full' || v === 'username' || v === 'masked',
      'statusBar.separator': v => typeof v === 'string' && v.length <= 10,
      'displayMode': v => v === 'percent' || v === 'cost',
      'refreshIntervalSeconds': v => Number.isInteger(v) && (v as number) >= 10 && (v as number) <= 3600,
      'cache.ttlSeconds': v => Number.isInteger(v) && (v as number) >= 60 && (v as number) <= 3600,
    };
    if (m.type === 'set' && m.key && allowed[m.key]?.(m.value)) {
      await config.update(m.key, m.value);
    }
  }

  private html(): string {
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`;
    return /* html */ `<!doctype html>
<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 16px 20px; max-width: 860px; }
  h1 { font-size: 1.3em; margin: 0 0 4px; } h2 { font-size: 1.05em; margin: 22px 0 8px; }
  .muted { color: var(--vscode-descriptionForeground); }
  .preview { font-family: var(--vscode-editor-font-family); background: var(--vscode-statusBar-background); color: var(--vscode-statusBar-foreground);
             padding: 6px 10px; border-radius: 4px; white-space: pre-wrap; word-break: break-word; margin-top: 8px; }
  ul { list-style: none; padding: 0; margin: 0; border: 1px solid var(--vscode-panel-border); border-radius: 6px; }
  li { display: grid; grid-template-columns: 22px 20px 64px 1fr auto auto; gap: 8px; align-items: center;
       padding: 6px 10px; border-bottom: 1px solid var(--vscode-panel-border); background: var(--vscode-editor-background); }
  li:last-child { border-bottom: 0; } li.off { opacity: .55; } li.dragover { outline: 2px solid var(--vscode-focusBorder); }
  .grip { cursor: grab; color: var(--vscode-descriptionForeground); user-select: none; }
  .badge { font-size: .8em; padding: 1px 6px; border-radius: 10px; text-align: center; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .badge.Codex { background: var(--vscode-charts-blue); color: #fff; }
  .pv { font-family: var(--vscode-editor-font-family); color: var(--vscode-descriptionForeground); font-size: .9em; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 0; padding: 3px 8px; border-radius: 3px; cursor: pointer; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); } button:disabled { opacity: .35; cursor: default; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .opts { display: grid; grid-template-columns: max-content 1fr; gap: 10px 16px; align-items: center; }
  select, input[type=number], input[type=text] { background: var(--vscode-input-background); color: var(--vscode-input-foreground);
       border: 1px solid var(--vscode-input-border, transparent); padding: 3px 6px; border-radius: 3px; }
  input[type=number] { width: 90px; } input[type=text] { width: 70px; }
  .row { display: flex; gap: 8px; align-items: center; }
</style></head>
<body>
  <h1>AI Usage in the status bar</h1>
  <div class="muted">Tick what to show, drag (or ↑ ↓) to set the order. Changes apply at once.</div>
  <div class="preview" id="preview">…</div>

  <h2>Items</h2>
  <ul id="list"></ul>

  <h2>Display</h2>
  <div class="opts">
    <label for="layout">Layout</label>
    <select id="layout" data-key="statusBar.layout">
      <option value="single">One item — the whole line (recommended)</option>
      <option value="segments">Separate items — each piece in its own colour</option>
    </select>
    <label for="colorMode">Colours</label>
    <select id="colorMode" data-key="statusBar.colorMode">
      <option value="worst">Colour the line by the worst level</option>
      <option value="dots">Coloured dot before each % (🟢🟡🟠🔴)</option>
      <option value="none">No colours</option>
    </select>
    <label for="displayMode">Claude usage as</label>
    <select id="displayMode" data-key="displayMode">
      <option value="percent">Percent of limits</option>
      <option value="cost">Cost</option>
    </select>
    <label for="emailDisplay">Email</label>
    <select id="emailDisplay" data-key="account.emailDisplay">
      <option value="full">Full address</option>
      <option value="username">Username only</option>
      <option value="masked">Masked (pa•••@…)</option>
    </select>
    <label for="showProviderName">Provider names</label>
    <div class="row"><input type="checkbox" id="showProviderName" data-key="statusBar.showProviderName"><span class="muted">[Claude] / [Codex] labels</span></div>
    <label for="showProjectCost">Project cost</label>
    <div class="row"><input type="checkbox" id="showProjectCost" data-key="statusBar.showProjectCost"><span class="muted">only shown when it differs from today's total</span></div>
    <label for="separator">Separator</label>
    <input type="text" id="separator" data-key="statusBar.separator">
  </div>

  <h2>Polling</h2>
  <div class="opts">
    <label for="refreshIntervalSeconds">Redraw every</label>
    <div class="row"><input type="number" min="10" max="3600" id="refreshIntervalSeconds" data-key="refreshIntervalSeconds"><span class="muted">seconds (10–3600) — local files only, no API calls</span></div>
    <label for="cacheTtlSeconds">Fetch Claude limits every</label>
    <div class="row"><input type="number" min="60" max="3600" id="cacheTtlSeconds" data-key="cache.ttlSeconds"><span class="muted">seconds at most (60–3600), only while Claude Code is in use</span></div>
  </div>

  <p style="margin-top:22px"><button id="reset">Reset to defaults</button></p>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  let state = null, dragId = null;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sendItems = () => vscode.postMessage({ type: 'items', items: state.items.filter(i => i.enabled).map(i => i.id) });

  function render() {
    $('preview').textContent = state.preview;
    const list = $('list');
    list.innerHTML = state.items.map((it, i) =>
      '<li draggable="true" data-id="' + it.id + '" class="' + (it.enabled ? '' : 'off') + '">' +
      '<span class="grip" title="Drag to reorder">⋮⋮</span>' +
      '<input type="checkbox" ' + (it.enabled ? 'checked' : '') + ' aria-label="Show ' + esc(it.provider + ' ' + it.title) + '">' +
      '<span class="badge ' + it.provider + '">' + it.provider + '</span>' +
      '<span>' + esc(it.title) + ' <span class="pv">' + esc(it.preview) + '</span></span>' +
      '<button data-move="-1" ' + (i === 0 ? 'disabled' : '') + ' aria-label="Move up">↑</button>' +
      '<button data-move="1" ' + (i === state.items.length - 1 ? 'disabled' : '') + ' aria-label="Move down">↓</button></li>').join('');
    for (const [k, v] of Object.entries(state.options)) {
      const el = $(k); if (!el) continue;
      if (el.type === 'checkbox') el.checked = !!v; else if (document.activeElement !== el) el.value = v;
    }
  }

  function move(from, to) {
    if (to < 0 || to >= state.items.length || from === to) return;
    const [it] = state.items.splice(from, 1);
    state.items.splice(to, 0, it);
    render(); sendItems();
  }

  $('list').addEventListener('click', e => {
    const li = e.target.closest('li'); if (!li) return;
    const idx = state.items.findIndex(i => i.id === li.dataset.id);
    if (e.target.matches('input[type=checkbox]')) { state.items[idx].enabled = e.target.checked; render(); sendItems(); }
    else if (e.target.dataset.move) move(idx, idx + Number(e.target.dataset.move));
  });
  $('list').addEventListener('dragstart', e => { const li = e.target.closest('li'); dragId = li && li.dataset.id; });
  $('list').addEventListener('dragover', e => { e.preventDefault(); const li = e.target.closest('li');
    document.querySelectorAll('li.dragover').forEach(x => x.classList.remove('dragover')); if (li) li.classList.add('dragover'); });
  $('list').addEventListener('drop', e => { e.preventDefault(); const li = e.target.closest('li'); if (!li || !dragId) return;
    move(state.items.findIndex(i => i.id === dragId), state.items.findIndex(i => i.id === li.dataset.id)); dragId = null; });
  $('list').addEventListener('dragend', () => document.querySelectorAll('li.dragover').forEach(x => x.classList.remove('dragover')));

  document.querySelectorAll('[data-key]').forEach(el => el.addEventListener('change', () => {
    let value = el.type === 'checkbox' ? el.checked : el.value;
    if (el.type === 'number') { value = Number(value); if (!Number.isInteger(value)) return; }
    vscode.postMessage({ type: 'set', key: el.dataset.key, value });
  }));
  $('reset').addEventListener('click', () => vscode.postMessage({ type: 'reset' }));
  window.addEventListener('message', e => { if (e.data.type === 'state') { state = e.data.state; render(); } });
  vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
  }

  private dispose(): void {
    StatusBarConfigurator.current = undefined;
    this.disposables.forEach(d => d.dispose());
  }
}
