import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { buildItemText, buildStatusText, buildTooltip, formatEmail, planLabel, usageSegments } from '../../statusBar';
import { formatProjection, projectUtilization, projectionLevel, superscript, utilizationLevel } from '../../data/projection';

suite('Projection', () => {
  test('extrapolates recent pace over the time to reset', () => {
    // 40% used for $20 → 2%/$; $3 in 15 min = $12/h; 2 h left → +$24 → +48%
    const p = projectUtilization({ utilization: 0.4, windowCost: 20, recentCost: 3, recentSpanSec: 900, resetInSec: 7200 });
    assert.ok(Math.abs((p as number) - 0.88) < 1e-9, String(p));
  });
  test('idle keeps the current value; missing data gives null', () => {
    assert.strictEqual(projectUtilization({ utilization: 0.4, windowCost: 20, recentCost: 0, recentSpanSec: 900, resetInSec: 7200 }), 0.4);
    assert.strictEqual(projectUtilization({ utilization: 0, windowCost: 20, recentCost: 3, recentSpanSec: 900, resetInSec: 7200 }), null);
    assert.strictEqual(projectUtilization({ utilization: 0.4, windowCost: 0, recentCost: 3, recentSpanSec: 900, resetInSec: 7200 }), null);
  });
  test('levels and formatting', () => {
    assert.deepStrictEqual([0.2, 0.5, 0.8, 0.95].map(utilizationLevel), ['ok', 'elevated', 'high', 'critical']);
    assert.deepStrictEqual([0.5, 0.9, 1.1].map(projectionLevel), ['fine', 'close', 'overshoot']);
    assert.strictEqual(superscript('110'), '¹¹⁰');
    assert.strictEqual(formatProjection(1.1), '→¹¹⁰﹪');
    assert.strictEqual(formatProjection(25), '→⁹⁹⁹﹪');
  });
});
import { ClaudeUsageData } from '../../data/dataManager';
import { clearAccountInfoCache, readAccountProfile, AccountProfile } from '../../data/accountInfo';
import { clearClaudeSettingsCache, readConfiguredModel, shortModelName } from '../../data/claudeSettings';
import { DEFAULT_CLAUDE_HOME, setClaudeHome } from '../../data/claudeHome';

const account: AccountProfile = {
  email: 'paras@example.com',
  displayName: 'Paras',
  organizationName: 'Acme',
  organizationRole: 'admin',
  seatTier: 'team_standard',
  billingType: 'stripe_subscription',
};

function makeData(overrides: Partial<ClaudeUsageData> = {}): ClaudeUsageData {
  return {
    utilization5h: 0.5, utilization7d: 0.3, resetIn5h: 3600, resetIn7d: 86400,
    limitStatus: 'allowed', has7dLimit: true, providerType: 'claude-ai',
    cost5h: 1.23, costDay: 2.5, cost7d: 10, costMonth: 30,
    tokensIn5h: 0, tokensOut5h: 0, tokensCacheRead5h: 0, tokensCacheCreate5h: 0,
    costByModel5h: {}, pricingByModel5h: {},
    account, model: 'claude-opus-5-5',
    lastUpdated: new Date(), cacheAge: 30, dataSource: 'cache',
    ...overrides,
  };
}

suite('Status bar items', () => {
  test('formatEmail modes', () => {
    assert.strictEqual(formatEmail('paras@example.com', 'full'), 'paras@example.com');
    assert.strictEqual(formatEmail('paras@example.com', 'username'), 'paras');
    assert.strictEqual(formatEmail('paras@example.com', 'masked'), 'pa•••@example.com');
    assert.strictEqual(formatEmail('a@x.io', 'masked'), 'a•@x.io');
    assert.strictEqual(formatEmail('not-an-email', 'masked'), 'not-an-email');
  });

  test('planLabel uses seat tier, else provider', () => {
    assert.strictEqual(planLabel(makeData()), 'Team Standard');
    assert.strictEqual(planLabel(makeData({ account: null, providerType: 'api-key' })), 'API Key');
  });

  test('shortModelName', () => {
    assert.strictEqual(shortModelName('claude-opus-5-5'), 'Opus 5.5');
    assert.strictEqual(shortModelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5');
    assert.strictEqual(shortModelName('claude-haiku-5'), 'Haiku 5');
    assert.strictEqual(shortModelName('opus'), 'Opus');
    assert.strictEqual(shortModelName('sonnet[1m]'), 'Sonnet [1m]');
    assert.strictEqual(shortModelName('some/custom-model'), 'some/custom-model');
  });

  test('buildStatusText joins chosen items in order', () => {
    const text = buildStatusText(makeData(), [], ['email', 'usage', 'model'], ' | ');
    assert.ok(text.startsWith('$(account) paras@example.com | 🤖 5h ▰▰▰▱▱ 50%'), text);
    assert.ok(text.includes('| 7d ▰▰▱▱▱ 30%'), text);
    assert.ok(text.endsWith(' | $(sparkle) Opus 5.5'), text);
  });

  test('usage group: colour per level, projection after each meter', () => {
    const data = makeData({ utilization5h: 0.37, cost5h: 10, cost15m: 6, resetIn5h: 3600, utilization7d: 0.92, cost7d: 100, cost6h: 0 });
    // 5h: 3.7%/$ × ($6/15 min × 60 min) = +88.8% → 126%; 7d idle → stays 92%
    const segs = usageSegments(data, [], ' | ');
    assert.deepStrictEqual(segs.map(s => s.text), ['🤖 5h ▰▰▱▱▱ 37%', '→¹²⁶﹪', '|', '7d ▰▰▰▰▰ 92%', '→⁹²﹪']);
    assert.deepStrictEqual(segs.map(s => s.color), ['charts.green', 'charts.red', 'descriptionForeground', 'charts.red', 'charts.orange']);
  });

  test('project cost hidden when it equals today, shown when it differs', () => {
    const pj = (cost: number) => [{ projectName: 'Hackathons', projectPath: '', costToday: cost, cost7d: 0, cost30d: 0, sessionCount: 1, lastActive: new Date() }];
    assert.ok(!buildStatusText(makeData({ costDay: 61.39 }), pj(61.39), ['usage'], ' | ').includes('Hackathons'));
    assert.ok(buildStatusText(makeData({ costDay: 61.39 }), pj(20), ['usage'], ' | ').includes('Hackathons $20'));
  });

  test('today / month in whole dollars, last minute with cents', () => {
    const d = makeData({ costDay: 61.39, costMonth: 1363.76, cost1m: 0.4249 });
    assert.strictEqual(buildItemText('costToday', d), 'Today $61');
    assert.strictEqual(buildItemText('costMonth', d), 'Month $1,364');
    assert.strictEqual(buildItemText('lastMinute', d), '$(pulse) $0.42/min');
  });

  test('items with nothing to show are skipped; empty list falls back to usage', () => {
    const noAcct = makeData({ account: null, model: null });
    assert.strictEqual(buildStatusText(noAcct, [], ['email', 'model'], ' | '), buildStatusText(noAcct, [], ['usage'], ' | '));
    assert.strictEqual(buildStatusText(makeData(), [], [], ' | '), buildStatusText(makeData(), [], ['usage'], ' | '));
    assert.strictEqual(buildItemText('reset5h', makeData({ providerType: 'api-key' })), null);
  });

  test('not-logged-in state ignores items', () => {
    const t = buildStatusText(makeData({ dataSource: 'no-credentials' }), [], ['email'], ' | ');
    assert.ok(!t.includes('paras@'), t);
  });

  test('tooltip shows the account section', () => {
    const tip = buildTooltip(makeData());
    assert.ok(tip.includes('Email: paras@example.com'));
    assert.ok(tip.includes('Organization: Acme (admin)'));
    assert.ok(tip.includes('Model: Opus 5.5 (claude-opus-5-5)'));
  });
});

suite('Account profile and configured model', () => {
  let home: string;
  setup(async () => {
    clearAccountInfoCache();
    clearClaudeSettingsCache();
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'account-profile-'));
    setClaudeHome(home);
  });
  teardown(async () => {
    setClaudeHome(DEFAULT_CLAUDE_HOME);
    clearAccountInfoCache();
    clearClaudeSettingsCache();
    await fs.rm(home, { recursive: true, force: true });
  });

  test('reads email, name, org and tier from oauthAccount', async () => {
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({
      oauthAccount: { emailAddress: 'me@example.com', fullName: 'Me', organizationName: 'Org', seatTier: 'max', billingType: 'x' },
    }));
    assert.deepStrictEqual(await readAccountProfile(), {
      email: 'me@example.com', displayName: 'Me', organizationName: 'Org',
      organizationRole: null, seatTier: 'max', billingType: 'x',
    });
  });

  test('null when not signed in or no file', async () => {
    assert.strictEqual(await readAccountProfile(), null);
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ projects: {} }));
    clearAccountInfoCache();
    assert.strictEqual(await readAccountProfile(), null);
  });

  test('reads model from settings.json', async () => {
    assert.strictEqual(await readConfiguredModel(), null);
    await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({ model: 'opus' }));
    assert.strictEqual(await readConfiguredModel(), 'opus');
  });
});
