#!/usr/bin/env node
/*
 * Test suite for ccrig. Zero dependencies: Node's built-in
 * test runner (node:test, Node 18+). Run:
 *   node --test test.js        (or: node test.js)
 *
 * Every test runs the real script as a subprocess against a throwaway
 * CLAUDE_CONFIG_DIR / HOME sandbox, so nothing here touches your real
 * ~/.claude or settings. The regression tests at the bottom encode real bugs
 * found by adversarial review; keep them passing.
 */

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const NODE = process.execPath;
// on Windows a bar-only install keeps one Stop hook (board-stop) so the Git Bash watchdog has a trigger
const WIN = process.platform === 'win32';

// every sandbox lives under one scratch root, removed at the end
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ccsl-test-'));
test.after(() => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch {} });

// TEST-01: a suite-owned tmp dir. run() points the child's TMPDIR/TEMP/TMP here, so the
// product's tmp reads/writes and --purge sweeps never touch the developer's real os.tmpdir().
const TESTTMP = path.join(ROOT, 'tmp');
fs.mkdirSync(TESTTMP, { recursive: true });

// TEST-02: run against a clean copy of the script OUTSIDE the repo checkout, so a
// statusline.config.json (or a dogfooded install) in the repo dir can't change test behavior.
// CHANGELOG.md is copied alongside because --whatsnew reads it next to the script.
const CLEAN = path.join(ROOT, 'clean');
fs.mkdirSync(CLEAN, { recursive: true });
fs.copyFileSync(path.join(__dirname, 'statusline.js'), path.join(CLEAN, 'statusline.js'));
try { fs.copyFileSync(path.join(__dirname, 'CHANGELOG.md'), path.join(CLEAN, 'CHANGELOG.md')); } catch {}
const SCRIPT = path.join(CLEAN, 'statusline.js');

let n = 0;
function sandbox() {
  const dir = path.join(ROOT, 'sb' + (++n));
  fs.mkdirSync(path.join(dir, 'home', '.claude'), { recursive: true });
  return { home: path.join(dir, 'home'), cfg: path.join(dir, 'home', '.claude'), dir };
}
// a sandboxed copy of the script gets its own statusline.config.json (config
// is resolved next to the script file)
function scriptCopy(dir, config) {
  const p = path.join(dir, 'statusline.js');
  fs.copyFileSync(SCRIPT, p);
  if (config !== undefined) fs.writeFileSync(path.join(dir, 'statusline.config.json'), JSON.stringify(config));
  return p;
}
function run(args, { stdin = '', env = {}, script = SCRIPT, pre = [] } = {}) {
  // TEST-01: start from a scrubbed copy of the environment so a contributor's own
  // NO_UPDATE_NOTIFIER / API key / proxy / CCBSL_* settings can't change test behavior, and
  // redirect every temp path at TESTTMP so the product never reads or deletes host os.tmpdir().
  const base = { ...process.env };
  for (const k of ['NO_UPDATE_NOTIFIER', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'CCBSL_UPDATE_BASE', 'CCBSL_UNATTENDED', 'CLAUDE_CONFIG_DIR', 'CCRIG_SESSION_NAME',
    // the shell a resume command is written for, and the ambiguous-width and clock guesses, read these
    'MSYSTEM', 'SHELL', 'CCRIG_AMBIGUOUS', 'LC_ALL', 'LC_CTYPE', 'LC_TIME', 'LC_MESSAGES']) delete base[k];
  base.LANG = 'en_US.UTF-8'; // a 12-hour English locale wherever Node takes it from the environment
  base.TMPDIR = base.TEMP = base.TMP = TESTTMP;
  // CCBSL_NO_ACT keeps the guardian from spawning real notifications / watcher / relaunch
  // processes during tests; file side effects (checkpoints, tickets) still run.
  // NO_NOTIFY: no real desktop popup even from a test that re-enables act paths; GIT_TIMEOUT: a slow
  // Windows runner must not fail a git assertion on the product's 700ms render budget
  // CCRIG_HOOK_FORM=shell: hooks are wired the classic way unless a test asks for exec form, so a
  // contributor's own Claude Code version (read from `claude --version`) never changes the results
  for (const k of ['CCRIG_TEST_BASH_ARGV', 'CCRIG_BASH_PROBE_MS', 'CCRIG_STUCK_SECS', 'CCRIG_TEST_SHELL_FILTER', 'CLAUDE_CODE_GIT_BASH_PATH']) delete base[k];
  // CCRIG_TEST_SHELL_FILTER: the Git Bash watchdog may only ever end processes inside this test run's sandbox
  // CCRIG_STYLE=classic: the long-standing render assertions pin the classic glyphs; the refined
  // default (rule line, meters, variants) has its own tests that pass CCRIG_STYLE: 'refined'
  const merged = { ...base, COLUMNS: '120', CCBSL_NO_ACT: '1', CCBSL_NO_NOTIFY: '1', CCBSL_GIT_TIMEOUT_MS: '5000', CCRIG_HOOK_FORM: 'shell', CCRIG_TEST_SHELL_FILTER: ROOT, CCRIG_STYLE: 'classic', CCRIG_CC_VERSION: '2.1.50', ...env };
  // on Windows os.homedir() reads USERPROFILE, not HOME; mirror it so HOME sandboxing works there too
  if (merged.HOME) merged.USERPROFILE = merged.HOME;
  const r = spawnSync(NODE, [...pre, script, ...args], {
    input: stdin,
    encoding: 'utf8',
    timeout: 15000,
    env: merged,
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function render(input, { env = {}, script = SCRIPT, cols = '120' } = {}) {
  return run([], { stdin: JSON.stringify(input), env: { ...env, COLUMNS: cols }, script });
}
function shellQuoteJs(s){return "'"+String(s).replace(/'/g,"'\\''")+"'";}
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
// installed commands spell a Windows path with forward slashes (PowerShell- and Git Bash-safe)
const cmdHasPath = (cmd, p) => cmd.includes(p) || cmd.includes(p.replace(/\\/g, '/'));
// does an event hold one of OUR hooks with this --hook slug? (Stop carries a guardian AND a board hook)
const hasSlug = (j, ev, slug) => (Array.isArray(j.hooks && j.hooks[ev]) ? j.hooks[ev] : [])
  .some((g) => ((g && g.hooks) || []).some((h) => new RegExp('--hook ' + slug + '$').test(h.command || '')));
const baseInput = (extra = {}) => ({
  model: { id: 'claude-opus-4-8[1m]', display_name: 'Opus 4.8 (1M context)' },
  effort: { level: 'high' },
  context_window: { used_percentage: 42 },
  workspace: { current_dir: '/tmp/proj', project_dir: '/tmp/proj' },
  ...extra,
});

// ===========================================================================
// rendering
// ===========================================================================
test('renders on empty stdin without crashing', () => {
  const sb = sandbox();
  const r = run([], { stdin: '', env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  assert.ok(strip(r.out).length > 0);
});

test('renders model, [1m] tag, effort, and context bar', () => {
  const sb = sandbox();
  const r = render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  const out = strip(r.out);
  assert.match(out, /Opus 4\.8/);
  assert.match(out, /\[1m\]/);
  assert.match(out, /⚡high/);
  assert.match(out, /ctx .*42%/);
});

test('model keeps its name and drops the "(1M context)" suffix', () => {
  const sb = sandbox();
  const out = strip(render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out);
  assert.ok(!out.includes('(1M context)'));
});

test('flags: fast shows when on, no-think shows only when thinking is off', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const on = strip(render(baseInput({ fast_mode: true, thinking: { enabled: false } }), { env }).out);
  assert.match(on, /fast/); assert.match(on, /no-think/);
  const off = strip(render(baseInput({ fast_mode: false, thinking: { enabled: true } }), { env }).out);
  assert.ok(!off.includes('fast')); assert.ok(!off.includes('no-think'));
});

test('billing: sub with rate_limits, api with an API key, hidden otherwise', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const sub = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 5 } } }), { env }).out);
  assert.match(sub, /💳 sub/);
  const api = strip(render(baseInput(), { env: { ...env, ANTHROPIC_API_KEY: 'sk-x' } }).out);
  assert.match(api, /💳 api/);
  const envNoKey = { ...env }; delete envNoKey.ANTHROPIC_API_KEY;
  const none = render(baseInput(), { env: envNoKey });
  // run() scrubs ANTHROPIC_API_KEY/AUTH_TOKEN from the child env, so this is unconditional now
  assert.ok(!strip(none.out).includes('💳'));
});

test('usage bars render with reset times', () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const out = strip(render(baseInput({
    rate_limits: {
      five_hour: { used_percentage: 30, resets_at: now + 3600 },
      seven_day: { used_percentage: 60, resets_at: now + 5 * 86400 },
    },
  }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out);
  assert.match(out, /session .*30% ↺/);
  assert.match(out, /weekly .*60% ↺/);
  // a reset days out carries a date (M/D), same-day carries a bare clock
  assert.match(out, /weekly .*↺\d+\/\d+ /);
});

test('relative reset style via config', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { resetStyle: 'relative' });
  const now = Math.floor(Date.now() / 1000);
  const out = strip(render(baseInput({
    rate_limits: { five_hour: { used_percentage: 30, resets_at: now + 2 * 3600 } },
  }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }).out);
  assert.match(out, /session .*↺(1h5\dm|2h)/);
});

test('wrapping: no multi-segment line exceeds the terminal width', () => {
  const sb = sandbox();
  const input = baseInput({
    fast_mode: true, thinking: { enabled: false },
    rate_limits: { five_hour: { used_percentage: 63, resets_at: 1784310000 }, seven_day: { used_percentage: 88, resets_at: 1784484000 } },
  });
  for (const cols of ['50', '80', '140']) {
    const out = strip(render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, cols }).out);
    for (const line of out.split('\n')) {
      if (line.includes('│')) {
        // emoji count 2 cells; a rough upper bound still catches wrap bugs
        assert.ok(line.length <= parseInt(cols, 10) + 4, `line wider than ${cols}: ${line}`);
      }
    }
  }
});

test('context falls back to the transcript tail when context_window is absent', () => {
  const sb = sandbox();
  const tp = path.join(sb.dir, 'transcript.jsonl');
  fs.writeFileSync(tp, [
    JSON.stringify({ type: 'user' }),
    JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: 199000 } } }),
  ].join('\n') + '\n');
  const input = { model: { id: 'claude-opus-4-8[1m]', display_name: 'Opus 4.8' }, transcript_path: tp };
  const out = strip(render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out);
  assert.match(out, /ctx .*20%/); // 200002 of 1M
});

test('the transcript fallback measures against the auto-compact window Claude Code last reported', () => {
  const sb = sandbox();
  const tp = path.join(sb.dir, 'transcript.jsonl');
  fs.writeFileSync(tp, [
    JSON.stringify({ type: 'user' }),
    JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 300000 } } }),
  ].join('\n') + '\n');
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const rate_limits = { five_hour: { used_percentage: 10, resets_at: now + 3600 }, seven_day: { used_percentage: 20, resets_at: now + 4 * 86400 } };
  const mk = (sid, cw) => ({ session_id: sid, model: { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' }, transcript_path: tp, rate_limits,
    context_window: Object.assign({ context_window_size: 1000000 }, cw) });
  // Claude Code reports 75% = 300K of a 400K auto-compact window; the bar remembers that window for this session
  assert.match(strip(render(mk('ctx-win-1', { used_percentage: 75, total_input_tokens: 300000 }), { env }).out), /ctx .*75%/);
  // a render with no percentage reads the transcript and uses the same scale (300K / 400K), not 30% of 1M
  assert.match(strip(render(mk('ctx-win-1', { used_percentage: null }), { env }).out), /ctx .*75%/);
  // another session that never saw a percentage keeps the full-window figure
  assert.match(strip(render(mk('ctx-win-2', { used_percentage: null }), { env }).out), /ctx .*30%/);
  // a tiny percentage rounds too coarsely to tell the window: nothing is remembered
  render(mk('ctx-win-3', { used_percentage: 2, total_input_tokens: 20000 }), { env });
  assert.match(strip(render(mk('ctx-win-3', { used_percentage: null }), { env }).out), /ctx .*30%/);
});

test('REGRESSION: after /compact the context bar drops the pre-compaction size when Claude Code sends no percentage', () => {
  const sb = sandbox();
  const tp = path.join(sb.dir, 'transcript.jsonl');
  fs.writeFileSync(tp, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'work' } }),
    JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 180000 } } }),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted' }),
    JSON.stringify({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued...' } }),
  ].join('\n') + '\n');
  const cw = (extra) => ({ model: { id: 'claude-opus-4-8', display_name: 'Opus 4.8' }, transcript_path: tp, context_window: { context_window_size: 200000, current_usage: null, ...extra } });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const out = strip(render(cw({ used_percentage: null }), { env }).out);
  assert.ok(!/9\d%|90%/.test(out), 'no stale pre-compaction size: ' + out);
  assert.match(strip(render(cw({ used_percentage: 3 }), { env }).out), /3%/, 'a real percentage still shows');
  // a reply written after the compaction counts again
  fs.appendFileSync(tp, JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 20000 } } }) + '\n');
  assert.match(strip(render(cw({ used_percentage: null }), { env }).out), /10%/, 'usage after the boundary is read');
});

// ===========================================================================
// profile badge
// ===========================================================================
test('profile hides for a single-profile user on the default dir', () => {
  const sb = sandbox();
  const out = strip(render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out);
  assert.ok(!out.includes('👤'));
});

test('profile shows with two profiles and derives labels from dir names', () => {
  const sb = sandbox();
  fs.mkdirSync(path.join(sb.home, '.claude-acme'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.claude-acme', 'settings.json'), '{}'); // a real profile marker
  const env = { HOME: sb.home };
  const onDefault = strip(render(baseInput(), { env: { ...env, CLAUDE_CONFIG_DIR: sb.cfg } }).out);
  assert.match(onDefault, /👤/);
  const onAcme = strip(render(baseInput(), { env: { ...env, CLAUDE_CONFIG_DIR: path.join(sb.home, '.claude-acme') } }).out);
  assert.match(onAcme, /👤 acme/);
});

test('profileLabels config overrides the derived label', () => {
  const sb = sandbox();
  fs.mkdirSync(path.join(sb.home, '.claude-x'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.claude-x', 'settings.json'), '{}'); // a real profile marker
  const script = scriptCopy(sb.dir, { profileLabels: { '.claude': 'work' } });
  const out = strip(render(baseInput(), { env: { HOME: sb.home, CLAUDE_CONFIG_DIR: sb.cfg }, script }).out);
  assert.match(out, /👤 work/);
});

// ===========================================================================
// near-limit warning + resume tickets
// ===========================================================================
test('warn threshold turns the hint on; below it stays off', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const calm = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 50 } } }), { env }).out);
  assert.ok(!calm.includes('near limit'));
  const hot = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 91 } } }), { env }).out);
  assert.match(hot, /near limit/);
  assert.match(hot, /claude --continue/);
});

test('critical usage writes a resume ticket once, with the exact command', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const input = baseInput({
    session_id: 'abc-123',
    session_name: 'Fix the billing bug',
    rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } },
  });
  const out = strip(render(input, { env }).out);
  assert.match(out, /limit imminent/);
  const ticket = path.join(sb.cfg, 'resume-tickets', 'abc-123.md');
  assert.ok(fs.existsSync(ticket), 'ticket file written');
  const body = fs.readFileSync(ticket, 'utf8');
  assert.match(body, /claude --resume abc-123/);
  assert.match(body, /\/tmp\/proj/);
  assert.match(body, /Fix the billing bug/);
  const mtime = fs.statSync(ticket).mtimeMs;
  render(input, { env }); // second render at the same % must not rewrite
  assert.strictEqual(fs.statSync(ticket).mtimeMs, mtime);
});

test('resume ticket climbs from the warn % to the critical % (escalate refresh)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const ticket = path.join(sb.cfg, 'resume-tickets', 'esc-1.md');
  render(baseInput({ session_id: 'esc-1', rate_limits: { five_hour: { used_percentage: 92, resets_at: now + 600 } } }), { env }); // warn band
  assert.match(fs.readFileSync(ticket, 'utf8'), /usage 92%/, 'ticket first written at the warn %');
  render(baseInput({ session_id: 'esc-1', rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 600 } } }), { env }); // now critical
  assert.match(fs.readFileSync(ticket, 'utf8'), /usage 99%/, 'critical render refreshed the ticket to the true %');
});

test('no session_id means no ticket; resumeTickets:false disables it', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  render(baseInput({ rate_limits: { five_hour: { used_percentage: 99 } } }), { env });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets')));
  const script = scriptCopy(sb.dir, { resumeTickets: false });
  render(baseInput({ session_id: 'zzz', rate_limits: { five_hour: { used_percentage: 99 } } }), { env, script });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'zzz.md')));
});

test('a session_id with path characters is refused (no traversal)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  render(baseInput({ session_id: '../evil', rate_limits: { five_hour: { used_percentage: 99 } } }), { env });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets')));
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'evil.md')));
});

test('a passed reset time shows "now" and clears the stale warning', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const past = Math.floor(Date.now() / 1000) - 300;   // reset was 5 min ago
  const future = Math.floor(Date.now() / 1000) + 3600;
  // window was at 96% but its reset has passed: no warning, reset reads "now"
  const passed = strip(render(baseInput({
    session_id: 'sx', rate_limits: { five_hour: { used_percentage: 96, resets_at: past } },
  }), { env }).out);
  assert.match(passed, /session ↺now/);
  assert.ok(!/96%/.test(passed), 'the stale pre-reset number is not shown');
  assert.ok(!passed.includes('near limit'), 'no stale near-limit warning after reset passed');
  assert.ok(!passed.includes('⚠'), 'no stale warning glyph');
  // no resume ticket written for a window whose reset already passed
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'sx.md')));
  // a still-active window at the same % keeps the warning
  const active = strip(render(baseInput({
    rate_limits: { five_hour: { used_percentage: 92, resets_at: future } },
  }), { env }).out);
  assert.match(active, /near limit/);
});

// ===========================================================================
// hostile configs never crash the render
// ===========================================================================
for (const [name, cfg] of Object.entries({
  'color null': { color: null },
  'show scalar': { show: 'nope' },
  'thresholds arrays': { thresholds: { context: [], usage: [] } },
  'threshold strings': { thresholds: { context: { green: 'a', yellow: null } } },
  'order junk': { order: 'x' },
  'order empty': { order: [] },
})) {
  test('hostile config survives: ' + name, () => {
    const sb = sandbox();
    const script = scriptCopy(sb.dir, cfg);
    const r = render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
    assert.strictEqual(r.code, 0);
    assert.match(strip(r.out), /Opus 4\.8/);
  });
}

test('non-numeric thresholds fall back: context bar is not red at 42%', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { thresholds: { context: [] } });
  const r = render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  const bar = r.out.match(/\x1b\[38;5;(\d+)m█+/);
  assert.ok(bar, 'a filled bar rendered');
  assert.strictEqual(bar[1], '78', 'green (78) at 42%, not red');
});

// ===========================================================================
// display modes
// ===========================================================================
test('--mode writes config; minimal hides extras, expanded shows cost + name', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const input = baseInput({
    fast_mode: true, thinking: { enabled: false }, session_name: 'Task X',
    cost: { total_cost_usd: 1.5, total_lines_added: 10, total_lines_removed: 2 },
    rate_limits: { five_hour: { used_percentage: 40 }, seven_day: { used_percentage: 30 } },
  });
  const mode = (m) => { const r = run(['--mode', m], { env, script }); assert.strictEqual(r.code, 0, m); return strip(render(input, { env, script, cols: '200' }).out); };

  const min = mode('minimal');
  assert.match(min, /📂/); assert.match(min, /Opus/); assert.match(min, /ctx/);
  assert.ok(!min.includes('💳'), 'minimal hides billing');
  assert.ok(!min.includes('session'), 'minimal hides usage bars');
  assert.ok(!min.includes('⚡'), 'minimal hides effort');
  assert.ok(!min.includes('Task X'), 'minimal hides session name');

  const exp = mode('expanded');
  assert.match(exp, /💳/); assert.match(exp, /session/);
  assert.match(exp, /\$1\.50/, 'expanded shows cost'); assert.match(exp, /Task X/, 'expanded shows session name');

  const norm = mode('normal');
  assert.match(norm, /💳/); assert.match(norm, /session/);
  assert.ok(!norm.includes('$1.50'), 'normal hides cost by default');
  assert.ok(!norm.includes('Task X'), 'normal hides session name by default');
});

test('minimal mode still surfaces the near-limit warning', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { mode: 'minimal' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const out = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 92 } } }), { env, script, cols: '200' }).out);
  assert.match(out, /near limit/);
});

test('--mode rejects an invalid mode', () => {
  const r = run(['--mode', 'huge']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /minimal\|normal\|expanded/);
});

test('an invalid mode in config falls back to normal', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { mode: 'ludicrous' });
  const out = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 40 } } }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }).out);
  assert.match(out, /session/); // normal behavior restored
});

test('--config m cycles the mode and saves it', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { mode: 'normal' });
  const r = run(['--config'], { stdin: 'm\ns\n', env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8'));
  assert.strictEqual(cfg.mode, 'expanded'); // normal -> expanded (cycle order minimal,normal,expanded)
});

// ===========================================================================
// CLI: install / uninstall / doctor / misc
// ===========================================================================
test('--version and --help', () => {
  assert.match(run(['--version']).out, /CCRig v\d+\.\d+\.\d+/);
  const h = run(['--help']);
  assert.strictEqual(h.code, 0);
  for (const flag of ['--install', '--uninstall', '--doctor', '--config', '--demo', '--selftest']) assert.ok(h.out.includes(flag), flag + ' in help');
});

test('--install wires a fresh profile and is idempotent with a backup', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const first = run(['--install'], { env });
  assert.strictEqual(first.code, 0);
  const sp = path.join(sb.cfg, 'settings.json');
  const j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.strictEqual(j.statusLine.type, 'command');
  assert.ok(cmdHasPath(j.statusLine.command, SCRIPT));
  assert.strictEqual(j.statusLine.refreshInterval, 5, 'every 5 seconds between messages (2 cost an idle session a Node start every 2s)');
  const again = run(['--install'], { env });
  assert.strictEqual(again.code, 0);
  assert.ok(fs.existsSync(sp + '.bak'), 'backup written on re-run');
});

test('the `init` subcommand is an alias for --install', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const r = run(['init'], { env });
  assert.strictEqual(r.code, 0);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(j.statusLine && cmdHasPath(j.statusLine.command, SCRIPT), 'ccrig init wired the status line');
});

test('install writes the native /ccrig slash commands; uninstall removes them', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env });
  const cdir = path.join(sb.cfg, 'commands');
  assert.ok(fs.existsSync(path.join(cdir, 'ccrig.md')), '/ccrig hub written');
  assert.ok(fs.existsSync(path.join(cdir, 'statusline-config.md')), 'legacy /statusline-config kept');
  for (const f of ['config', 'status', 'sessions', 'doctor', 'update', 'name']) {
    assert.ok(fs.existsSync(path.join(cdir, 'ccrig', f + '.md')), '/ccrig:' + f + ' written');
  }
  assert.match(fs.readFileSync(path.join(cdir, 'ccrig', 'status.md'), 'utf8'), /--status/, 'the status command runs --status');
  run(['--uninstall'], { env });
  assert.ok(!fs.existsSync(path.join(cdir, 'ccrig')), 'the /ccrig subdir is removed on uninstall');
  assert.ok(!fs.existsSync(path.join(cdir, 'ccrig.md')), 'the /ccrig hub is removed on uninstall');
});

test('REGRESSION: --install wires EVERY profile, not just the active one (work + personal)', () => {
  const sb = sandbox(); // creates ~/.claude (the default / "work" profile)
  const personal = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(personal, { recursive: true });
  fs.writeFileSync(path.join(personal, 'settings.json'), '{}'); // a Claude marker: a real profile, not a foreign tool dir
  // install pointed at the DEFAULT profile only — personal must still get wired
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  for (const dir of [sb.cfg, personal]) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.ok(j.statusLine && cmdHasPath(j.statusLine.command, SCRIPT), 'statusLine wired in ' + dir);
    assert.ok(fs.existsSync(path.join(dir, 'commands', 'statusline-config.md')), 'slash command in ' + dir);
  }
  assert.match(r.out, /personal/, 'reports the personal profile by name');
  assert.match(r.out, /Set up 2 of 2 profiles/);
});

test('--install --this-profile scopes to the active profile only', () => {
  const sb = sandbox();
  const personal = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(personal, { recursive: true });
  run(['--install', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.ok(fs.existsSync(path.join(sb.cfg, 'settings.json')), 'active profile wired');
  assert.ok(!fs.existsSync(path.join(personal, 'settings.json')), 'other profile untouched');
});

test('REGRESSION: --install never treats our own state dirs as profiles', () => {
  const sb = sandbox();
  for (const d of ['.claude-usage-ledger', '.claude-rig-sessions']) fs.mkdirSync(path.join(sb.home, d), { recursive: true });
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  for (const d of ['.claude-usage-ledger', '.claude-rig-sessions']) {
    assert.ok(!fs.existsSync(path.join(sb.home, d, 'settings.json')), d + ' must not be wired');
  }
});

test('--install: one broken profile is skipped, the rest still get wired', () => {
  const sb = sandbox();
  const personal = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(personal, { recursive: true });
  fs.writeFileSync(path.join(personal, 'settings.json'), '{broken');
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0, 'still succeeds for the good profile');
  assert.ok(JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8')).statusLine, 'default wired');
  assert.strictEqual(fs.readFileSync(path.join(personal, 'settings.json'), 'utf8'), '{broken', 'corrupt one not clobbered');
  assert.match(r.out, /Could not set up the personal profile/);
});

test('--install preserves unrelated settings keys + a user hook, and wires the guardian by default', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ model: 'opus', hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'my-own-thing' }] }] } }));
  run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(j.model, 'opus');
  assert.ok(JSON.stringify(j.hooks.PreToolUse).includes('my-own-thing'), 'unrelated user hook preserved');
  assert.ok(Array.isArray(j.hooks.Stop) && JSON.stringify(j.hooks.Stop).includes('--hook'), 'guardian wired by default install');
  assert.ok(j.statusLine);
});

test('--install --no-guardian installs the bar only (no guardian hooks)', () => {
  const sb = sandbox();
  run(['--install', '--no-guardian'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script: scriptCopy(sb.dir) });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(j.statusLine, 'status line wired');
  assert.ok(!hasSlug(j, 'Stop', 'stop'), 'no guardian hooks with --no-guardian');
  for (const ev of ['UserPromptSubmit', 'Notification', 'SessionEnd']) assert.ok(!j.hooks || !j.hooks[ev], 'the board is off, so no ' + ev + ' lamp hook');
  assert.strictEqual(hasSlug(j, 'Stop', 'board-stop'), WIN, 'board-stop stays only on Windows, as the Git Bash check');
});

test('--install refuses corrupt settings.json without clobbering it', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), '{broken');
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'), '{broken');
});

test('REGRESSION: --install refuses an array/scalar settings.json instead of silently no-oping', () => {
  for (const content of ['[]', '42', 'null']) {
    const sb = sandbox();
    fs.writeFileSync(path.join(sb.cfg, 'settings.json'), content);
    const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
    assert.strictEqual(r.code, 1, content + ' must be refused');
    assert.strictEqual(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'), content, content + ' must not be clobbered');
  }
});

test('--uninstall removes statusLine, preserves the rest, and handles absence', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: `node "${SCRIPT}"` } }));
  const r = run(['--uninstall'], { env });
  assert.strictEqual(r.code, 0);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(j.statusLine, undefined);
  assert.strictEqual(j.model, 'opus');
  const again = run(['--uninstall'], { env });
  assert.strictEqual(again.code, 0);
  assert.match(again.out, /nothing to remove/);
});

test('--uninstall leaves a third-party status line untouched', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'npx some-other-statusline' } }));
  const r = run(['--uninstall'], { env });
  assert.strictEqual(r.code, 0);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(j.statusLine, 'foreign status line preserved');
  assert.match(r.out, /nothing to remove|untouched/);
});

test('REGRESSION: --uninstall on a read-only settings.json fails gracefully, no stack trace', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const sb = sandbox();
  const sp = path.join(sb.cfg, 'settings.json');
  fs.writeFileSync(sp, JSON.stringify({ statusLine: { command: `node "${SCRIPT}"` } }));
  fs.chmodSync(sp, 0o444);
  fs.chmodSync(sb.cfg, 0o555);
  const r = run(['--uninstall'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  fs.chmodSync(sb.cfg, 0o755); fs.chmodSync(sp, 0o644);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /Could not remove CCRig from the/);
  assert.ok(!r.out.includes('at runUninstall'), 'no raw stack trace');
});

test('--doctor passes on a healthy install and exits 0', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env });
  const r = run(['--doctor'], { env });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /All checks passed/);
});

test('--doctor tells you keep-working needs the task tools when it is on', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install-guardian'], { env, script });
  const on = run(['--doctor'], { env, script });
  assert.match(on.out, /keep-working acts only in sessions that have Claude's task tools/);
  assert.match(on.out, /CLAUDE_CODE_ENABLE_TODO_TOOLS=1/);
  run(['--keep-working', 'off'], { env, script });
  const off = run(['--doctor'], { env, script });
  assert.ok(!off.out.includes('CLAUDE_CODE_ENABLE_TODO_TOOLS'), 'no note when keep-working is off');
});

test("--doctor shows whether Claude Code's own continue at a usage limit is on", () => {
  const sb = sandbox();
  // a claudeBin that does not exist, so no doctor run here ever starts a real claude
  const script = scriptCopy(sb.dir, { claudeBin: path.join(sb.dir, 'no-claude') });
  const base = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env: base, script });
  const sp = path.join(sb.cfg, 'settings.json');
  const setKey = (v) => {
    const s = JSON.parse(fs.readFileSync(sp, 'utf8'));
    if (v === undefined) delete s.autoContinueAtUsageLimit; else s.autoContinueAtUsageLimit = v;
    fs.writeFileSync(sp, JSON.stringify(s, null, 2));
  };
  const line = (cc) => {
    const out = run(['--doctor'], { env: { ...base, CCRIG_CC_VERSION: cc }, script }).out;
    return out.split('\n').find((l) => /continue at a usage limit/.test(l)) || '';
  };
  setKey(undefined);
  assert.match(line('2.1.330'), /: on \(Claude Code's default/);
  setKey(true);
  assert.match(line('2.1.330'), /: on \(autoContinueAtUsageLimit is true in settings\.json; managed settings can still turn it off\)/);
  assert.match(line('2.1.234'), /: on \(/, 'the first version that has it');
  setKey(false);
  assert.match(line('2.1.330'), /: off \(autoContinueAtUsageLimit is false in settings\.json\)/);
  setKey('no');
  assert.match(line('2.1.330'), /is not true or false/);
  // before 2.1.234 Claude Code has no such wait, whatever the setting says
  setKey(true);
  assert.match(line('2.1.233'), /not in Claude Code 2\.1\.233 \(2\.1\.234 or newer\)/);
  // the version the status line saved is used when no override is set
  fs.writeFileSync(path.join(sb.cfg, '.ccrig-cc-version'), '2.1.200\n');
  assert.match(line(''), /not in Claude Code 2\.1\.200/);
  // version unknown: on only if Claude Code is new enough, and doctor says so
  fs.unlinkSync(path.join(sb.cfg, '.ccrig-cc-version'));
  setKey(undefined);
  assert.match(line(''), /: on if your Claude Code is 2\.1\.234 or newer \(Claude Code's default/);
});

test('--doctor fails with a fix hint when statusLine is unwired', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), '{}');
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /statusLine is not configured/);
  assert.match(r.out, /--install/);
});

test('REGRESSION: --doctor catches a dead SCRIPT path, not just a dead node path', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({
    statusLine: { type: 'command', command: `"${NODE}" "/nonexistent/deleted/statusline.js"` },
  }));
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /do not exist/);
  assert.match(r.out, /\/nonexistent\/deleted\/statusline\.js/);
});

test('REGRESSION: --doctor does not false-fail a sh -c wrapper command', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({
    statusLine: { type: 'command', command: `sh -c "node ${SCRIPT}"` },
  }));
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.ok(!/do not exist/.test(r.out), 'no false path failure');
});

test('REGRESSION: --doctor survives a non-string statusLine.command', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { command: 123 } }));
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /not a string/);
  assert.ok(!r.out.includes('TypeError'), 'no raw TypeError');
});

test('--doctor flags an invalid statusline.config.json', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  fs.writeFileSync(path.join(sb.dir, 'statusline.config.json'), '{bad');
  run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /config\.json is invalid/);
});

test('--options prints modes, segments, thresholds and exits 0', () => {
  const r = run(['--options']);
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /display mode:/);
  assert.match(r.out, /choices: minimal \| normal \| expanded/);
  assert.match(r.out, /segments/);
  assert.match(r.out, /thresholds/);
  assert.match(r.out, /\/statusline-config/);
});

test('--install writes the /statusline-config command; --uninstall removes it', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env, script });
  const cmd = path.join(sb.cfg, 'commands', 'statusline-config.md');
  assert.ok(fs.existsSync(cmd), 'command written');
  const body = fs.readFileSync(cmd, 'utf8');
  assert.match(body, /description:/);
  assert.match(body, /\$ARGUMENTS/);
  assert.match(body, /AskUserQuestion/, 'drives an interactive menu');
  assert.ok(body.includes(script), 'bakes the script path');
  run(['--uninstall'], { env, script });
  assert.ok(!fs.existsSync(cmd), 'command removed on uninstall');
});

test('mutually exclusive flags are rejected', () => {
  const r = run(['--install', '--uninstall']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /pick one of/);
});

test('REGRESSION: a value-setter combined with an action flag is rejected, not silently run', () => {
  const r = run(['--install', '--mode', 'minimal']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /pick one of/);
});

test('REGRESSION: folder appends a true sub-dir but not a mere string-prefix', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const sub = strip(render(baseInput({ workspace: { project_dir: '/work/proj', current_dir: '/work/proj/api' } }), { env }).out);
  assert.match(sub, /proj\/api/);
  const pre = strip(render(baseInput({ workspace: { project_dir: '/work/proj', current_dir: '/work/proj-x' } }), { env }).out);
  assert.ok(!pre.includes('proj-x'), '/work/proj-x is not a child of /work/proj');
});

test('REGRESSION: context % label is clamped to 100', () => {
  const sb = sandbox();
  const out = strip(render(baseInput({ context_window: { used_percentage: 150 } }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out);
  assert.match(out, /ctx .*100%/);
  assert.ok(!out.includes('150%'));
});

test('--demo renders three widths and leaves no side effects', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const r = run(['--demo'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /120 cols/); assert.match(r.out, /80 cols/); assert.match(r.out, /50 cols/);
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets')), 'demo must not write tickets');
});

test('REGRESSION: --demo draws each width at the width the live bar draws it (4 columns kept for Claude Code, then reserveCols)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  for (const cols of [120, 80, 50]) {
    const r = run(['--demo', '--cols', String(cols)], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
    assert.strictEqual(r.code, 0);
    const lines = strip(r.out).split('\n').filter((l) => l && !l.includes(' cols '));
    assert.ok(lines.length > 0, cols + ' cols drew nothing');
    for (const l of lines) assert.ok([...l].length <= cols - 5, cols + ' cols: line is ' + [...l].length + ' wide, over ' + (cols - 5) + ': ' + l);
  }
});

test('--selftest passes', () => {
  const r = run(['--selftest']);
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /All self-tests passed/);
});

test('--config quits without writing when told q', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const r = run(['--config'], { stdin: 'q\n', env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  assert.ok(!fs.existsSync(path.join(sb.dir, 'statusline.config.json')));
});

test('--config toggles a segment and saves valid JSON', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  // segment #3 is 'folder' in the default order (profile, update, folder, ...)
  const r = run(['--config'], { stdin: '3\ns\n', env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8'));
  assert.strictEqual(cfg.show.folder, false);
});

// ===========================================================================
// git segment
// ===========================================================================
const HAS_GIT = spawnSync('git', ['--version']).status === 0;
// Git for the tests reads only its own throwaway global config (a test identity, set here and nowhere
// else): a developer's own ~/.gitconfig, commit hooks and identity variables never reach these repos.
let GIT_TEST_ENV = null;
function gitTestEnv() {
  if (GIT_TEST_ENV) return GIT_TEST_ENV;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccrig-gitcfg-'));
  const cfg = path.join(dir, 'gitconfig');
  fs.writeFileSync(cfg, '[user]\n\tname = ccrig test\n\temail = ccrig-test@example.invalid\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^GIT_(AUTHOR|COMMITTER)_/.test(k)) delete env[k];
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return (GIT_TEST_ENV = env);
}
test('git: branch, dirty count, and ahead-of-upstream render', { skip: !HAS_GIT && 'git is not installed' }, () => {
  const sb = sandbox();
  const bare = path.join(sb.dir, 'bare.git');
  const work = path.join(sb.dir, 'work');
  const g = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', env: gitTestEnv() });
  g(['init', '--bare', bare], sb.dir);
  g(['clone', bare, work], sb.dir);
  fs.writeFileSync(path.join(work, 'a.txt'), '1');
  g(['add', '.'], work); g(['commit', '-m', 'one'], work); g(['push', 'origin', 'HEAD'], work);
  fs.writeFileSync(path.join(work, 'b.txt'), '2');
  g(['add', '.'], work); g(['commit', '-m', 'two'], work); // ahead 1
  fs.writeFileSync(path.join(work, 'c.txt'), 'dirty');     // dirty 1
  const script = scriptCopy(sb.dir, { gitCacheMs: 0 });    // no cache: assert fresh state
  const input = baseInput({ workspace: { current_dir: work, project_dir: work }, cwd: work });
  const out = strip(render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }).out);
  assert.match(out, /🌿 (master|main)/);
  assert.match(out, /●1/);
  assert.match(out, /↑1/);
});

test('git: absent repo hides the segment', () => {
  const sb = sandbox();
  const empty = path.join(sb.dir, 'empty'); fs.mkdirSync(empty);
  const script = scriptCopy(sb.dir, { gitCacheMs: 0 });
  const input = baseInput({ workspace: { current_dir: empty, project_dir: empty }, cwd: empty });
  const out = strip(render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }).out);
  assert.ok(!out.includes('🌿'));
});

// ===========================================================================
// caveman badge (composes with the plugin when present)
// ===========================================================================
test('caveman badge shows from the flag file and refuses a symlink', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, '.caveman-active'), 'full');
  assert.match(strip(render(baseInput(), { env }).out), /\[CAVEMAN\]/);
  fs.writeFileSync(path.join(sb.cfg, '.caveman-active'), 'ultra');
  assert.match(strip(render(baseInput(), { env }).out), /\[CAVEMAN:ULTRA\]/);
  fs.unlinkSync(path.join(sb.cfg, '.caveman-active'));
  fs.writeFileSync(path.join(sb.dir, 'target'), 'full');
  // symlink creation needs privilege / Developer Mode on Windows; skip the refusal check if we can't make one
  let linked = false;
  try { fs.symlinkSync(path.join(sb.dir, 'target'), path.join(sb.cfg, '.caveman-active')); linked = true; } catch {}
  if (linked) assert.ok(!strip(render(baseInput(), { env }).out).includes('CAVEMAN'), 'symlinked flag refused');
});

// ===========================================================================
// GUARDIAN: keep-working (Stop hook), auto-resume (checkpoint + SessionStart),
// PreCompact snapshot, burn-rate forecast, cross-profile ledger, installer.
// ===========================================================================
let tn = 0;
function transcript(dir, entries) {
  const p = path.join(dir, 'transcript-' + (++tn) + '.jsonl');
  fs.writeFileSync(p, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return p;
}
const todoEntry = (todos) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos } }] } });
const userEntry = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const asstEntry = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
// djb2 mirror of statusline.js strHash, so tests can seed the forecast sample file
function strHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
// the product keeps its tmp caches in a per-user 0700 dir under the temp dir
const CACHE = path.join(TESTTMP, 'ccrig-' + (typeof process.getuid === 'function' ? process.getuid() : 'user'));
function seedSamples(sid, samples) { fs.mkdirSync(CACHE, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(CACHE, 'ccbsl-usage-' + strHash(sid) + '.jsonl'), samples.map((s) => JSON.stringify(s)).join('\n') + '\n'); }
const hookRun = (event, payload, opts) => run(['--hook', event], { stdin: JSON.stringify(payload), ...opts });

// ---- Feature 2: keep-working / anti-stop Stop hook ----
test('keep-working: default off always allows stop', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [todoEntry([{ content: 'B', status: 'pending' }])]);
  const r = hookRun('stop', { session_id: 's1', transcript_path: tp }, { env });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.out.trim(), '', 'no block when keep-working is off');
});

test('keep-working: blocks while todos remain, allows when all done', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { keepWorking: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [userEntry('do the thing'), todoEntry([{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }]), asstEntry('working on B now.')]);
  const r = hookRun('stop', { session_id: 's1', transcript_path: tp }, { env, script });
  const o = JSON.parse(r.out);
  assert.strictEqual(o.decision, 'block');
  assert.match(o.reason, /1 todo\(s\) still open/);
  assert.match(o.reason, /- B/);
  assert.ok(!o.reason.includes('- A'), 'completed todo not listed');
  const tp2 = transcript(sb.dir, [todoEntry([{ content: 'A', status: 'completed' }, { content: 'B', status: 'completed' }])]);
  const done = hookRun('stop', { session_id: 's1', transcript_path: tp2 }, { env, script });
  assert.strictEqual(done.out.trim(), '', 'allows stop when nothing is pending');
});

test('keep-working: yields to a trailing question (human decision)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { keepWorking: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [todoEntry([{ content: 'B', status: 'pending' }]), asstEntry('Which database should I use?')]);
  const r = hookRun('stop', { session_id: 's2', transcript_path: tp }, { env, script });
  assert.strictEqual(r.out.trim(), '', 'does not talk over a question');
});

test('keep-working: a question in last_assistant_message wins over a lagging transcript', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { keepWorking: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [todoEntry([{ content: 'B', status: 'pending' }]), asstEntry('working on B now.')]);
  const r = hookRun('stop', { session_id: 's3', transcript_path: tp, last_assistant_message: 'Which database should I use?' }, { env, script });
  assert.strictEqual(r.out.trim(), '', 'the payload text is newer than the transcript');
  const r2 = hookRun('stop', { session_id: 's4', transcript_path: tp }, { env, script });
  assert.strictEqual(JSON.parse(r2.out).decision, 'block', 'no field: falls back to the transcript');
});

test('keep-working: allows the stop while background work or a scheduled wakeup is in flight', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { keepWorking: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [todoEntry([{ content: 'A', status: 'pending' }, { content: 'B', status: 'pending' }]), asstEntry("The migration is running in the background; I'll pick up the docs when it reports back.")]);
  const bg = [{ id: 'task-001', type: 'shell', status: 'running' }];
  const cron = [{ id: 'cron-001', schedule: '*/10 * * * *' }];
  const hit = (extra, sid) => hookRun('stop', Object.assign({ session_id: sid, transcript_path: tp }, extra), { env, script });
  assert.strictEqual(hit({ background_tasks: bg }, 'bg1').out.trim(), '', 'background_tasks in flight: allow');
  assert.strictEqual(hit({ background_tasks: [], session_crons: cron }, 'bg2').out.trim(), '', 'session_crons pending: allow');
  assert.strictEqual(JSON.parse(hit({ background_tasks: [], session_crons: [] }, 'bg3').out).decision, 'block', 'empty arrays still block');
  assert.strictEqual(JSON.parse(hit({}, 'bg4').out).decision, 'block', 'absent fields still block');
  // the allowed stops leave the stuck counters alone: maxStuck 3 still gives 3 blocks afterwards
  for (let i = 0; i < 3; i++) hit({ background_tasks: bg }, 'bg5');
  assert.strictEqual(JSON.parse(hit({}, 'bg5').out).decision, 'block', 'parks did not use up the stuck allowance');
});

test('keep-working: stops forcing once progress stalls (stuck guard)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { keepWorking: { maxStuck: 2 } });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [todoEntry([{ content: 'B', status: 'pending' }]), asstEntry('still going')]);
  const hit = () => hookRun('stop', { session_id: 'stuck1', transcript_path: tp }, { env, script });
  assert.strictEqual(JSON.parse(hit().out).decision, 'block'); // stuck=0
  assert.strictEqual(JSON.parse(hit().out).decision, 'block'); // stuck=1
  assert.strictEqual(hit().out.trim(), '', 'allows stop once stalled');
});

test('unattended auto-resume never force-continues (CCBSL_UNATTENDED caps the loop)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { keepWorking: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UNATTENDED: '1' };
  const tp = transcript(sb.dir, [todoEntry([{ content: 'B', status: 'pending' }]), asstEntry('working')]);
  const r = hookRun('stop', { session_id: 'u1', transcript_path: tp }, { env, script });
  assert.strictEqual(r.out.trim(), '', 'unattended -> allows stop despite pending todos');
});

test('--status lists armed watchers; --disarm clears them; --purge wipes state', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const gdir = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gdir, { recursive: true });
  fs.writeFileSync(path.join(gdir, 'sess1.watch.pid'), '999999\n' + (Date.now() + 3600000));
  fs.writeFileSync(path.join(gdir, 'sess1.checkpoint.json'), JSON.stringify({ session_id: 'sess1', window: 'session', todos: [] }));
  assert.match(run(['--status'], { env }).out, /sess1/);
  const d = run(['--disarm'], { env });
  assert.match(d.out, /Stopped 1 watcher/);
  assert.ok(!fs.existsSync(path.join(gdir, 'sess1.watch.pid')), 'pid file cleared');
  assert.ok(!fs.existsSync(path.join(gdir, 'sess1.checkpoint.json')), 'checkpoint cleared');
  fs.mkdirSync(gdir, { recursive: true }); fs.writeFileSync(path.join(gdir, 'x.checkpoint.json'), '{}');
  fs.mkdirSync(path.join(sb.cfg, 'resume-tickets'), { recursive: true });
  fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'), '{}');
  assert.strictEqual(run(['--purge'], { env }).code, 0);
  assert.ok(!fs.existsSync(gdir) && !fs.existsSync(path.join(sb.cfg, 'resume-tickets')) && !fs.existsSync(path.join(sb.cfg, '.ccbsl-update.json')));
});

test('hooks tolerate garbage stdin and never block', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  for (const ev of ['stop', 'session-start', 'pre-compact', 'user-prompt', 'notification', 'session-end']) {
    const r = run(['--hook', ev], { stdin: 'not json', env });
    assert.strictEqual(r.code, 0, ev + ' exits 0');
    assert.strictEqual(r.out.trim(), '', ev + ' emits nothing on garbage');
  }
});

// ---- workflow + subagent support ----
test('agents segment counts in-flight subagents (Task without a result yet)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [
    userEntry('go'),
    { type: 'assistant', message: { role: 'assistant', content: [
      { type: 'tool_use', id: 'a1', name: 'Task', input: { description: 'scan' } },
      { type: 'tool_use', id: 'a2', name: 'Task', input: { description: 'review' } },
    ] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: 'done' }] } },
  ]);
  assert.match(strip(render(baseInput({ transcript_path: tp }), { env }).out), /🤖 1 agent/);
  // once the second finishes, the badge clears
  fs.appendFileSync(tp, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a2', content: 'done' }] } }) + '\n');
  assert.ok(!strip(render(baseInput({ transcript_path: tp }), { env }).out).includes('🤖'), 'all done -> no badge');
});

test('checkpoint records interrupted orchestration; manual resume warns but is NOT flagged unattended', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'notify' }); // guardian on so a checkpoint is written
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [
    userEntry('run the pipeline'),
    todoEntry([{ content: 'ship', status: 'in_progress' }]),
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Task', input: { description: 'build worker' } }] } },
  ]);
  const input = baseInput({ session_id: 'ag1', transcript_path: tp, rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  render(input, { env, script });
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'ag1.checkpoint.json'), 'utf8'));
  assert.ok(cp.agents.includes('build worker'), 'in-flight agent captured in checkpoint');
  const r = hookRun('session-start', { session_id: 'ag1', source: 'resume' }, { env, script });
  const ctx = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(ctx, /did NOT survive/);
  assert.match(ctx, /build worker/);
  assert.ok(!ctx.includes('UNATTENDED'), 'a human-driven resume is not labelled unattended');
});

test('downgrade alert fires on a silent tier drop when usage is elevated', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const hot = { seven_day: { used_percentage: 88 } }; // elevated = the real auto-downgrade condition
  const opus = strip(render(baseInput({ session_id: 'm1', model: { display_name: 'Opus 4.8' }, rate_limits: hot }), { env }).out);
  assert.ok(!opus.includes('⬇'), 'no alert at the ceiling model');
  const sonnet = strip(render(baseInput({ session_id: 'm1', model: { display_name: 'Sonnet 5' }, rate_limits: hot }), { env }).out);
  assert.match(sonnet, /⬇ Sonnet \(was Opus\)/);
});

test('downgrade alert stays quiet on a low-usage (deliberate) model switch', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const cool = { seven_day: { used_percentage: 10 } };
  render(baseInput({ session_id: 'm2', model: { display_name: 'Opus 4.8' }, rate_limits: cool }), { env });
  const sonnet = strip(render(baseInput({ session_id: 'm2', model: { display_name: 'Sonnet 5' }, rate_limits: cool }), { env }).out);
  assert.ok(!sonnet.includes('⬇'), 'low usage -> assume deliberate, no false alarm');
});

test('downgrade alert: a Mythos session that drops to Opus at high usage is flagged like Fable', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const hot = { five_hour: { used_percentage: 70 } };
  const top = strip(render(baseInput({ session_id: 'my1', model: { id: 'claude-mythos-5-1', display_name: 'Mythos 5.1' }, rate_limits: hot }), { env }).out);
  assert.ok(!/(↓|⬇)/.test(top), 'no alert at the ceiling model');
  const opus = strip(render(baseInput({ session_id: 'my1', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, rate_limits: hot }), { env }).out);
  assert.match(opus, /(↓|⬇) Opus \(was Mythos\)/);
  render(baseInput({ session_id: 'my2', model: { id: 'claude-mythos-5-1', display_name: 'Mythos 5.1' }, rate_limits: hot }), { env });
  const fable = strip(render(baseInput({ session_id: 'my2', model: { id: 'claude-fable-5-1', display_name: 'Fable 5.1' }, rate_limits: hot }), { env }).out);
  assert.ok(!/(↓|⬇)/.test(fable), 'Mythos -> Fable is the same tier, no alert');
});

// prompt cache: the docs' sample object (code.claude.com/docs/en/statusline, "prompt_cache"), word for word
const DOCS_CACHE = () => ({
  warm: true, caching_observed: true, ttl: '1h', expires_at: 1738429200, requests: 14, misses: 2,
  expected_rebuilds: 1, hit_ratio: 0.91, cache_write_tokens: 352000, miss_recache_tokens: 310200,
  last_miss_at: 1738425230, last_miss_cause: { causes: ['tools_changed'], tools_added: 2, tools_removed: 0 },
  miss_causes: { tools_changed: 2 }, recache_tokens_if_cold: 45000,
});
const cacheOut = (pc, { env = {}, cols = '140', config } = {}) => {
  const sb = sandbox();
  const script = config ? scriptCopy(sb.dir, config) : SCRIPT;
  const input = baseInput({ session_id: 'pc1', rate_limits: { five_hour: { used_percentage: 30, resets_at: Math.floor(Date.now() / 1000) + 7200 } } });
  if (pc !== undefined) input.prompt_cache = pc;
  return strip(render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, ...env }, cols, script }).out);
};
test('prompt cache: the docs sample (warm, expiry in the past) shows the cold segment with the token count', () => {
  const t = cacheOut({ ...DOCS_CACHE(), recache_tokens_if_cold: 412000 });
  assert.match(t, /cache cold · next reply re-caches 412k/, t);
});
test('prompt cache: a cache that expires in the future shows nothing', () => {
  const t = cacheOut({ ...DOCS_CACHE(), expires_at: Math.floor(Date.now() / 1000) + 600, recache_tokens_if_cold: 412000 });
  assert.ok(!/cache/.test(t), t);
});
test('prompt cache: warm false with caching_observed true shows the segment', () => {
  const t = cacheOut({ ...DOCS_CACHE(), warm: false, expires_at: null, recache_tokens_if_cold: 250000 });
  assert.match(t, /cache cold · next reply re-caches 250k/, t);
});
test('prompt cache: caching_observed false shows nothing (the provider reports no cache)', () => {
  const t = cacheOut({ ...DOCS_CACHE(), warm: false, caching_observed: false, expires_at: null, recache_tokens_if_cold: 250000 });
  assert.ok(!/cache/.test(t), t);
});
test('prompt cache: recache_tokens_if_cold null or under 100k shows nothing', () => {
  assert.ok(!/cache/.test(cacheOut({ ...DOCS_CACHE(), recache_tokens_if_cold: null })));
  assert.ok(!/cache/.test(cacheOut({ ...DOCS_CACHE(), recache_tokens_if_cold: 99999 })));
  assert.match(cacheOut({ ...DOCS_CACHE(), recache_tokens_if_cold: 100000 }), /cache cold/);
});
test('prompt cache: no object (older Claude Code) shows nothing', () => {
  assert.ok(!/cache/.test(cacheOut(undefined)));
});
test('prompt cache: a hostile object (strings, NaN) shows nothing and does not crash', () => {
  assert.ok(!/cache/.test(cacheOut({ warm: 'no', caching_observed: true, expires_at: 'soon', recache_tokens_if_cold: 'lots' })));
  assert.ok(!/cache/.test(cacheOut('cold')));
});
test('prompt cache: show.cache false turns it off; the threshold is configurable', () => {
  const cold = { ...DOCS_CACHE(), recache_tokens_if_cold: 412000 };
  assert.ok(!/cache/.test(cacheOut(cold, { config: { show: { cache: false } } })));
  assert.ok(!/cache/.test(cacheOut(cold, { config: { cacheColdTokens: 500000 } })));
  assert.match(cacheOut({ ...cold, recache_tokens_if_cold: 60000 }, { config: { cacheColdTokens: 50000 } }), /cache cold · next reply re-caches 60k/);
});
test('prompt cache: a narrow bar drops the segment before the usage meters; minimal mode keeps it off', () => {
  const cold = { ...DOCS_CACHE(), recache_tokens_if_cold: 412000 };
  const t = cacheOut(cold, { cols: '50' });
  assert.ok(!/cache/.test(t) && /session|5h/.test(t), t);
  assert.ok(!/cache/.test(cacheOut(cold, { config: { mode: 'minimal' } })));
});

test('PostModelSwitch source auto: the alert shows Claude Code\'s own fallback at any usage, across and within a family', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const cool = { five_hour: { used_percentage: 10 } };
  render(baseInput({ session_id: 'ms1', model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' }, rate_limits: cool }), { env });
  hookRun('model-switch', { session_id: 'ms1', from_model: 'claude-fable-5-2', to_model: 'claude-opus-5', source: 'auto' }, { env });
  const across = strip(render(baseInput({ session_id: 'ms1', model: { id: 'claude-opus-5', display_name: 'Opus 5' }, rate_limits: cool }), { env }).out);
  assert.match(across, /(↓|⬇) Opus \(was Fable\)/, 'a fallback shows at 10% usage');
  hookRun('model-switch', { session_id: 'ms2', from_model: 'claude-opus-5-5[1m]', to_model: 'claude-opus-4-8', source: 'auto' }, { env });
  const within = strip(render(baseInput({ session_id: 'ms2', model: { id: 'claude-opus-4-8', display_name: 'Opus 4.8' }, rate_limits: cool }), { env }).out);
  assert.match(within, /(↓|⬇) Opus 4\.8 \(was Opus 5\.5\)/, 'and inside one family');
});

test('PostModelSwitch source auto: a fallback from Mythos to Opus is recorded and flagged', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const cool = { five_hour: { used_percentage: 10 } };
  render(baseInput({ session_id: 'mm1', model: { id: 'claude-mythos-5-2', display_name: 'Mythos 5.2' }, rate_limits: cool }), { env });
  hookRun('model-switch', { session_id: 'mm1', from_model: 'claude-mythos-5-2', to_model: 'claude-opus-5-5', source: 'auto' }, { env });
  const out = strip(render(baseInput({ session_id: 'mm1', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, rate_limits: cool }), { env }).out);
  assert.match(out, /(↓|⬇) Opus \(was Mythos\)/, 'a Mythos fallback shows at 10% usage');
  hookRun('model-switch', { session_id: 'mm2', from_model: 'claude-mythos-5-2', to_model: 'claude-fable-5-2', source: 'auto' }, { env });
  const side = strip(render(baseInput({ session_id: 'mm2', model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' }, rate_limits: cool }), { env }).out);
  assert.ok(!/(↓|⬇)/.test(side), 'Mythos -> Fable of the same version is no fallback alert');
  hookRun('model-switch', { session_id: 'mm3', from_model: 'claude-mythos-5-2', to_model: 'claude-fable-5-1', source: 'auto' }, { env });
  const older = strip(render(baseInput({ session_id: 'mm3', model: { id: 'claude-fable-5-1', display_name: 'Fable 5.1' }, rate_limits: cool }), { env }).out);
  assert.ok(!/(↓|⬇)/.test(older), 'nor is Mythos -> an older Fable');
});

test('REGRESSION: PostModelSwitch auto under opusplan or upward is no fallback alert', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const cool = { five_hour: { used_percentage: 10 } };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ model: 'opusplan' }));
  render(baseInput({ session_id: 'ms5', model: { display_name: 'Opus 4.8' }, rate_limits: cool }), { env });
  hookRun('model-switch', { session_id: 'ms5', from_model: 'claude-opus-4-8', to_model: 'claude-sonnet-5', source: 'auto' }, { env });
  assert.ok(!/was Opus/.test(strip(render(baseInput({ session_id: 'ms5', model: { display_name: 'Sonnet 5' }, rate_limits: cool }), { env }).out)), 'opusplan toggle is by design');
  const sb2 = sandbox();
  const env2 = { CLAUDE_CONFIG_DIR: sb2.cfg, HOME: sb2.home };
  hookRun('model-switch', { session_id: 'ms6', from_model: 'claude-sonnet-5', to_model: 'claude-opus-4-8', source: 'auto' }, { env: env2 });
  assert.ok(!/was Sonnet/.test(strip(render(baseInput({ session_id: 'ms6', model: { display_name: 'Opus 4.8' }, rate_limits: cool }), { env: env2 }).out)), 'a move up is no drop');
});

test('PostModelSwitch: a user switch (command) clears the fallback alert and a /model drop at high usage is no alert; resume changes nothing', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const hot = { seven_day: { used_percentage: 88 } };
  render(baseInput({ session_id: 'ms3', model: { display_name: 'Opus 4.8' }, rate_limits: hot }), { env });
  hookRun('model-switch', { session_id: 'ms3', from_model: 'claude-opus-4-8', to_model: 'claude-sonnet-5', source: 'auto' }, { env });
  assert.match(strip(render(baseInput({ session_id: 'ms3', model: { display_name: 'Sonnet 5' }, rate_limits: hot }), { env }).out), /Sonnet 5? ?\(was Opus\)|Sonnet \(was Opus\)/);
  hookRun('model-switch', { session_id: 'ms3', from_model: 'claude-sonnet-5', to_model: 'claude-sonnet-5', source: 'resume' }, { env });
  assert.match(strip(render(baseInput({ session_id: 'ms3', model: { display_name: 'Sonnet 5' }, rate_limits: hot }), { env }).out), /was Opus/, 'resume leaves it');
  hookRun('model-switch', { session_id: 'ms3', from_model: 'claude-sonnet-5', to_model: 'claude-sonnet-5', source: 'command' }, { env });
  assert.ok(!/was Opus/.test(strip(render(baseInput({ session_id: 'ms3', model: { display_name: 'Sonnet 5' }, rate_limits: hot }), { env }).out)), 'the user switch clears it');
  render(baseInput({ session_id: 'ms4', model: { display_name: 'Opus 4.8' }, rate_limits: hot }), { env });
  hookRun('model-switch', { session_id: 'ms4', from_model: 'claude-opus-4-8', to_model: 'claude-sonnet-5', source: 'command' }, { env });
  assert.ok(!strip(render(baseInput({ session_id: 'ms4', model: { display_name: 'Sonnet 5' }, rate_limits: hot }), { env }).out).includes('was Opus'), '/model to a lower tier at 88% is deliberate');
  assert.strictEqual(hookRun('model-switch', { session_id: '../x', to_model: 'opus', source: 'auto' }, { env }).code, 0);
});

test('model-switch hook is wired with the guardian from Claude Code 2.1.251, not before, and uninstall removes it', () => {
  const sb = sandbox();
  run(['--install', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_CC_VERSION: '2.1.287' } });
  const s = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(hasSlug(s, 'PostModelSwitch', 'model-switch'), 'wired');
  run(['--uninstall', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.ok(!hasSlug(JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8')), 'PostModelSwitch', 'model-switch'), 'uninstall strips it');
  const old = sandbox();
  run(['--install', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: old.cfg, HOME: old.home, CCRIG_CC_VERSION: '2.1.250' } });
  assert.ok(!hasSlug(JSON.parse(fs.readFileSync(path.join(old.cfg, 'settings.json'), 'utf8')), 'PostModelSwitch', 'model-switch'), 'an older Claude Code never gets it');
});

test('--update verifies an Ed25519 signature when a key is pinned; rejects a bad one', () => {
  const crypto = require('crypto');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const sb = sandbox();
  const remote = fakeRemote(path.join(sb.dir, 'remote'), '9.9.0');
  const body = fs.readFileSync(path.join(remote, 'statusline.js'));
  fs.writeFileSync(path.join(remote, 'statusline.js.sig'), crypto.sign(null, body, privateKey).toString('base64'));
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: remote };
  const mk = (dir) => { fs.mkdirSync(dir, { recursive: true }); const s = path.join(dir, 'statusline.js'); fs.copyFileSync(SCRIPT, s); fs.writeFileSync(path.join(dir, 'statusline.config.json'), JSON.stringify({ updatePubkey: pub })); return s; };
  const good = run(['--update'], { env, script: mk(path.join(sb.dir, 'a')) });
  assert.strictEqual(good.code, 0);
  assert.match(good.out, /Ed25519 signature verified/);
  // tamper: replace the .sig with a signature over different bytes
  fs.writeFileSync(path.join(remote, 'statusline.js.sig'), crypto.sign(null, Buffer.from('other'), privateKey).toString('base64'));
  const s2 = mk(path.join(sb.dir, 'b'));
  const before = fs.readFileSync(s2, 'utf8');
  const bad = run(['--update'], { env, script: s2 });
  assert.strictEqual(bad.code, 1);
  assert.match(bad.out, /did NOT verify/);
  assert.strictEqual(fs.readFileSync(s2, 'utf8'), before, 'rejected -> file untouched');
});

// ---- Feature 1: checkpoint + auto-resume ----
test('critical usage writes a rich checkpoint (todos + request + git-aware)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'notify' }); // guardian on: default is 'off' (no checkpoint on plain install)
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [userEntry('fix the billing bug'), todoEntry([{ content: 'write test', status: 'completed' }, { content: 'ship it', status: 'in_progress' }])]);
  const input = baseInput({ session_id: 'k1', transcript_path: tp, rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  const out = strip(render(input, { env, script }).out);
  assert.match(out, /limit imminent/);
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'k1.checkpoint.json'), 'utf8'));
  assert.strictEqual(cp.window, 'session');
  assert.strictEqual(cp.todos.length, 2);
  assert.match(cp.last_request, /fix the billing bug/);
});

test('REGRESSION: autopilot:off (bar-only) writes NO checkpoint/notify at critical — only the ticket', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'off' }); // explicit opt-out of the (now default-on) guardian
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const input = baseInput({ session_id: 'plain1', rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  const out = strip(render(input, { env, script }).out);
  assert.match(out, /limit imminent/);
  assert.ok(fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'plain1.md')), 'resume ticket still written (documented base feature)');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'plain1.checkpoint.json')), 'no guardian checkpoint when opted out');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'plain1.notified')), 'no desktop-notification side effect');
});

test('default install (autopilot notify) checkpoints + notifies at critical — guardian is on out of the box', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const input = baseInput({ session_id: 'def1', rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  render(input, { env }); // DEFAULT config -> autopilot 'notify'
  assert.ok(fs.existsSync(path.join(sb.cfg, 'guardian', 'def1.checkpoint.json')), 'guardian on by default -> checkpoint written');
  assert.ok(fs.existsSync(path.join(sb.cfg, 'guardian', 'def1.notified')), 'notify marker written (real spawn gated off in tests)');
});

test('REGRESSION: setters persist only the diff from defaults (future default changes survive updates)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--autopilot', 'resume'], { env, script });
  const cfg = JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8'));
  assert.strictEqual(cfg.autopilot, 'resume', 'the actual override is saved');
  assert.ok(!('color' in cfg) && !('order' in cfg) && !('gitCacheMs' in cfg), 'unchanged defaults are NOT frozen into the file');
});

test('autopilot resume mode shows "autopilot armed" and marks the watcher', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const input = baseInput({ session_id: 'w1', rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  const out = strip(render(input, { env, script }).out);
  assert.match(out, /autopilot armed/);
  assert.ok(fs.existsSync(path.join(sb.cfg, 'guardian', 'w1.watch')), 'watcher marker written (spawn itself is gated off in tests)');
});

test('SessionStart injects the checkpoint on resume, then consumes it', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const gdir = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gdir, { recursive: true });
  const cp = { session_id: 'r1', session_name: 'X', cwd: '/tmp/proj', reason: 'session limit critical', todos: [{ content: 'Ship it', status: 'pending' }], last_request: 'ship the feature', git: { head: 'abcdef1234567890', dirty: true } };
  fs.writeFileSync(path.join(gdir, 'r1.checkpoint.json'), JSON.stringify(cp));
  const r = hookRun('session-start', { session_id: 'r1', source: 'resume' }, { env });
  const o = JSON.parse(r.out);
  assert.strictEqual(o.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(o.hookSpecificOutput.additionalContext, /Ship it/);
  assert.match(o.hookSpecificOutput.additionalContext, /do NOT redo/);
  assert.match(o.hookSpecificOutput.additionalContext, /abcdef123456/); // git reconciliation
  assert.ok(!fs.existsSync(path.join(gdir, 'r1.checkpoint.json')), 'checkpoint consumed');
  assert.strictEqual(hookRun('session-start', { session_id: 'r1', source: 'resume' }, { env }).out.trim(), '', 'no re-inject');
});

test('SessionStart on a fresh startup injects nothing', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const gdir = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gdir, { recursive: true });
  fs.writeFileSync(path.join(gdir, 'x1.checkpoint.json'), JSON.stringify({ session_id: 'x1', todos: [], cwd: '/tmp' }));
  assert.strictEqual(hookRun('session-start', { session_id: 'x1', source: 'startup' }, { env }).out.trim(), '', 'startup is a fresh session');
});

// ---- Feature 5: PreCompact snapshot ----
test('PreCompact hook snapshots work state so compaction loses nothing', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const tp = transcript(sb.dir, [userEntry('build the widget'), todoEntry([{ content: 'step 1', status: 'pending' }])]);
  const r = hookRun('pre-compact', { session_id: 'c1', transcript_path: tp, cwd: '/tmp/proj' }, { env });
  assert.strictEqual(r.code, 0);
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'c1.checkpoint.json'), 'utf8'));
  assert.strictEqual(cp.reason, 'pre-compact');
  assert.strictEqual(cp.todos[0].content, 'step 1');
  assert.match(cp.last_request, /build the widget/);
});

// ---- Feature 3: burn-rate forecast ----
test('forecast: ~Xm-to-limit shows from a rising burn history', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const r = run(['--demo', '--cols', '200'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  assert.match(strip(r.out), /⏳ ~\d+m to (session|weekly) limit/);
});

test('forecast: "safe" when the window resets before it would exhaust', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  seedSamples('safe1', [{ t: now - 120, s: 40 }, { t: now - 90, s: 40.5 }, { t: now - 60, s: 41 }, { t: now, s: 42 }]); // slow burn
  const input = baseInput({ session_id: 'safe1', rate_limits: { five_hour: { used_percentage: 42, resets_at: now + 300 } } });
  const out = strip(render(input, { env }).out);
  assert.match(out, /session safe/);
});

test('REGRESSION: burn-rate stays accurate at a short span (no epoch-cancellation)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  // a clean 0.25%/s climb over the 2-minute minimum -> (100-70)/0.25 = 120s ~ 2m to limit.
  seedSamples('burn1', [{ t: now - 120, s: 40 }, { t: now - 80, s: 50 }, { t: now - 40, s: 60 }, { t: now, s: 70 }]);
  const input = baseInput({ session_id: 'burn1', rate_limits: { five_hour: { used_percentage: 70, resets_at: now + 3 * 3600 } } });
  const out = strip(render(input, { env }).out);
  const m = out.match(/~(\d+)m to session limit/);
  assert.ok(m, 'forecast present: ' + out);
  const mins = parseInt(m[1], 10);
  assert.ok(mins >= 1 && mins <= 5, 'ETA is sane (~2m), not garbage: got ' + mins + 'm'); // cancellation bug gave wild values
});

test('REGRESSION: a window that rolls over (new reset time) starts the burn history fresh, even when usage drops under 15 points', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const oldReset = now - 60;
  // a steep climb in the old window (to 14%), then the window rolls and usage restarts at 6%
  seedSamples('roll1', [{ t: now - 400, s: 2, rs: oldReset }, { t: now - 300, s: 6, rs: oldReset }, { t: now - 200, s: 10, rs: oldReset }, { t: now - 100, s: 14, rs: oldReset }]);
  const input = baseInput({ session_id: 'roll1', rate_limits: { five_hour: { used_percentage: 6, resets_at: now + 5 * 3600 } } });
  render(input, { env });
  const lines = fs.readFileSync(path.join(CACHE, 'ccbsl-usage-' + strHash('roll1') + '.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1, 'only the new window sample is kept: ' + lines.join(' | '));
});

test('a reset time that only wobbles by seconds does not throw away the burn history', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  seedSamples('wob1', [{ t: now - 400, s: 2, rs: now + 3600 }, { t: now - 300, s: 6, rs: now + 3600 }, { t: now - 200, s: 10, rs: now + 3601 }, { t: now - 100, s: 14, rs: now + 3600 }]);
  render(baseInput({ session_id: 'wob1', rate_limits: { five_hour: { used_percentage: 18, resets_at: now + 3602 } } }), { env });
  const lines = fs.readFileSync(path.join(CACHE, 'ccbsl-usage-' + strHash('wob1') + '.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 5);
});

test('REGRESSION: no forecast for a window that has usage but no reset time', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  seedSamples('nores1', [{ t: now - 120, s: 75 }, { t: now - 80, s: 80 }, { t: now - 40, s: 85 }, { t: now, s: 90 }]);
  const input = baseInput({ session_id: 'nores1', rate_limits: { five_hour: { used_percentage: 90 } } }); // no resets_at
  const out = strip(render(input, { env }).out);
  assert.ok(!out.includes('⏳'), 'no absurd infinite-horizon forecast: ' + out);
});

test('REGRESSION: --demo writes no files even if config makes its data "critical"', () => {
  const sb = sandbox();
  // critical:90 would make the demo weekly (93%) critical, but --demo is not a live render
  const script = scriptCopy(sb.dir, { thresholds: { usage: { critical: 90 } } });
  const r = run(['--demo', '--cols', '200'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets')), 'no ticket from --demo');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian')), 'no checkpoint/markers from --demo');
});

test('REGRESSION: a safe soonest window does not mask a real threat in another window', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  // session climbs fast but resets in 60s (safe); weekly climbs and will exhaust in ~4m
  seedSamples('mix1', [{ t: now - 120, s: 55, w: 70 }, { t: now - 90, s: 56.5, w: 72.5 }, { t: now - 60, s: 58, w: 75 }, { t: now, s: 60, w: 80 }]);
  const input = baseInput({ session_id: 'mix1', rate_limits: {
    five_hour: { used_percentage: 60, resets_at: now + 60 },
    seven_day: { used_percentage: 80, resets_at: now + 5 * 86400 },
  } });
  const out = strip(render(input, { env }).out);
  assert.match(out, /to weekly limit/, 'the real threat is surfaced');
  assert.ok(!out.includes('session safe'), 'the safe window does not hide the threat');
});

// ---- Feature 4: cross-profile ledger + failover hint ----
test('failover hint points at another profile that still has headroom', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { ledger: true }); // opt-in: ledger is off by default
  const env = { HOME: sb.home, CLAUDE_CONFIG_DIR: sb.cfg };
  const ldir = path.join(sb.home, '.claude-usage-ledger'); fs.mkdirSync(ldir, { recursive: true });
  fs.writeFileSync(path.join(ldir, '.claude-spare.json'), JSON.stringify({ profile: '.claude-spare', session: 20, weekly: 15, ts: Math.floor(Date.now() / 1000) }));
  const input = baseInput({ session_id: 'f1', rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  const out = strip(render(input, { env, script }).out);
  assert.match(out, /spare free 8\d%/);
});

test('a stale ledger entry is not offered for failover', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { ledger: true });
  const env = { HOME: sb.home, CLAUDE_CONFIG_DIR: sb.cfg };
  const ldir = path.join(sb.home, '.claude-usage-ledger'); fs.mkdirSync(ldir, { recursive: true });
  fs.writeFileSync(path.join(ldir, '.claude-old.json'), JSON.stringify({ profile: '.claude-old', session: 10, weekly: 10, ts: Math.floor(Date.now() / 1000) - 30 * 3600 }));
  const input = baseInput({ session_id: 'f2', rate_limits: { five_hour: { used_percentage: 99, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  const out = strip(render(input, { env, script }).out);
  assert.ok(!out.includes('free'), 'stale profile is not suggested');
});

// ---- installer + setters ----
test('--install-guardian wires the three hooks and turns on keep-working', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const r = run(['--install-guardian'], { env, script });
  assert.strictEqual(r.code, 0);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  for (const ev of ['Stop', 'SessionStart', 'PreCompact']) {
    assert.ok(Array.isArray(j.hooks[ev]), ev + ' present');
    assert.ok(JSON.stringify(j.hooks[ev]).includes('--hook'), ev + ' wired to our script');
  }
  assert.ok(j.statusLine, 'status line wired too');
  const cfg = JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8'));
  assert.strictEqual(cfg.keepWorking, true);
  // notify is now the shipped default, so the diff-only saver does not persist it (equals default) -> absent or 'notify', never 'resume' without --auto
  assert.ok(cfg.autopilot === undefined || cfg.autopilot === 'notify', 'autopilot stays at the notify default until --auto');
});

test('--install-guardian --auto enables full auto-resume', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  run(['--install-guardian', '--auto'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8')).autopilot, 'resume');
});

test('--install-guardian preserves a user\'s own hooks', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own-thing' }] }] } }));
  run(['--install-guardian'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  const cmds = JSON.stringify(j.hooks.Stop);
  assert.ok(cmds.includes('my-own-thing'), 'user hook kept');
  assert.ok(cmds.includes('--hook stop'), 'guardian hook added alongside');
});

test('--uninstall-guardian removes only guardian hooks, keeps the status line', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install-guardian'], { env, script });
  const u = run(['--uninstall-guardian'], { env, script });
  assert.strictEqual(u.code, 0);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(j.statusLine, 'status line stays');
  assert.ok(!hasSlug(j, 'Stop', 'stop'), 'guardian Stop hook gone');
  assert.strictEqual(hasSlug(j, 'Stop', 'board-stop'), WIN, 'with the board off, a Stop hook comes back only on Windows (the Git Bash check)');
});

test('--uninstall removes both the status line and guardian hooks', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install-guardian'], { env, script });
  const r = run(['--uninstall'], { env, script });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /guardian hook/);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(j.statusLine, undefined);
  assert.ok(!j.hooks || !j.hooks.Stop);
});

test('REGRESSION: --install-guardian and --uninstall span every profile', () => {
  const sb = sandbox();
  const personal = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(personal, { recursive: true });
  fs.writeFileSync(path.join(personal, 'settings.json'), '{}'); // a Claude marker: a real profile
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install-guardian'], { env, script });
  for (const dir of [sb.cfg, personal]) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.ok(j.hooks && Array.isArray(j.hooks.Stop), 'guardian Stop hook wired in ' + dir);
  }
  const u = run(['--uninstall'], { env, script });
  assert.strictEqual(u.code, 0);
  for (const dir of [sb.cfg, personal]) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.strictEqual(j.statusLine, undefined, 'status line gone from ' + dir);
    assert.ok(!j.hooks || !j.hooks.Stop, 'guardian gone from ' + dir);
  }
});

test('--autopilot and --keep-working setters write config and reject junk', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  assert.strictEqual(run(['--autopilot', 'resume'], { env, script }).code, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8')).autopilot, 'resume');
  assert.strictEqual(run(['--keep-working', 'on'], { env, script }).code, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8')).keepWorking, true);
  assert.strictEqual(run(['--autopilot', 'bogus'], { env, script }).code, 1);
  assert.strictEqual(run(['--keep-working', 'maybe'], { env, script }).code, 1);
});

test('REGRESSION: --doctor names the plans Claude Code sends rate_limits to (Pro, Max and Ultra, or a gateway spend limit)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env });
  for (const extra of [{}, { ANTHROPIC_API_KEY: 'sk-test' }]) {
    const r = run(['--doctor'], { env: { ...env, ...extra } });
    assert.match(r.out, /Pro, Max or Ultra/, 'doctor names Ultra');
    assert.match(r.out, /gateway with a spend limit/, 'doctor names the gateway spend limit');
    assert.strictEqual(/API key detected/.test(r.out), Boolean(extra.ANTHROPIC_API_KEY), 'the API key branch runs only with a key');
    assert.ok(!/Pro\/Max|Pro or Max/.test(r.out), 'no "Pro/Max" left');
  }
  assert.ok(!/Pro\/Max|Pro or Max/.test(fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8')), 'README: no "Pro/Max" left');
});

test('--doctor reports guardian hook status', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install-guardian'], { env, script });
  const r = run(['--doctor'], { env, script });
  assert.match(r.out, /guardian hooks wired/);
});

test('--doctor --report prints a masked summary to paste into an issue, and writes nothing', () => {
  const sb = sandbox();
  const cfg = path.join(sb.home, '.claude-acme');
  fs.mkdirSync(cfg, { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: cfg, HOME: sb.home };
  run(['--install'], { env });
  // a live render, as Claude Code sends it: saves the Claude Code version and a usage sample
  const sid = '7d1e4b2a-3c5f-4e6a-8b9c-0a1b2c3d4e5f';
  const now = Math.floor(Date.now() / 1000);
  render(baseInput({ session_id: sid, transcript_path: path.join(cfg, 'projects', '-x-secret-app', sid + '.jsonl'),
    rate_limits: { five_hour: { used_percentage: 37, resets_at: now + 3600 }, seven_day: { used_percentage: 12, resets_at: now + 86400 } } }), { env });
  const listing = (d) => { const out = []; const walk = (x) => { for (const f of fs.readdirSync(x)) { const p = path.join(x, f); out.push(p + ':' + fs.statSync(p).mtimeMs); if (fs.statSync(p).isDirectory()) walk(p); } }; walk(d); return out.sort().join('\n'); };
  const before = listing(sb.home);
  const r = run(['doctor', '--report'], { env });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(listing(sb.home), before, 'the report writes nothing');
  assert.match(r.out, /```text\n[\s\S]*\n```/, 'one fenced block to copy');
  assert.match(r.out, /ccrig \d+\.\d+\.\d+ \(standalone install\)/);
  assert.match(r.out, /\nClaude Code (\d+\.\d+\.\d+|not found \(.*--version printed no version\))\n/);
  assert.match(r.out, /session window sent, weekly window sent/);
  assert.match(r.out, /statusLine is configured/, 'the doctor checks are in it');
  for (const leak of [sb.home, sb.home.replace(/\\/g, '/'), 'acme', sid, 'secret-app']) assert.ok(!r.out.includes(leak), leak + ' leaked:\n' + r.out);
  assert.ok(!/\b37\b|\b12%/.test(r.out), 'no usage numbers');
});

test('--doctor --report: the Claude Code version from the CLI, another status line hidden, the demo sample not counted', { skip: process.platform === 'win32' && 'POSIX stub' }, () => {
  const sb = sandbox();
  const stub = path.join(sb.dir, 'claude-stub');
  fs.writeFileSync(stub, '#!/bin/sh\necho "2.1.999 (Claude Code)"\n');
  fs.chmodSync(stub, 0o755);
  const script = scriptCopy(sb.dir, { claudeBin: stub, fableLimit: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'TOKEN=abc123 /srv/client-x/sl.sh' } }));
  fs.writeFileSync(path.join(sb.cfg, '.ccrig-fable.json'), JSON.stringify({ checkedAt: Date.now(), fetchedAt: Date.now(), pct: 63, resetsAt: Math.floor(Date.now() / 1000) + 86400, name: 'Fable' }));
  const tmp = fs.mkdtempSync(path.join(sb.dir, 't'));
  const r0 = run(['--demo'], { env: { ...env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, script });
  assert.strictEqual(r0.code, 0);
  const r = run(['--doctor', '--report'], { env: { ...env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, script });
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /\nClaude Code 2\.1\.999\n/);
  assert.match(r.out, /a different command \(not shown in a report\)/);
  for (const leak of ['abc123', 'client-x']) assert.ok(!r.out.includes(leak), leak + ' leaked');
  assert.match(r.out, /usage data: none saved yet/, 'the --demo sample is not data from Claude Code');
  assert.match(r.out, /fable limit: on, a recent number is saved/);
  assert.ok(!/\b63\s*%/.test(r.out), 'no Fable percentage in a report');
  assert.match(r.out, /config keys set: claudeBin, fableLimit \(values not shown\)/);
});

test('--report needs --doctor', () => {
  const r = run(['--report']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /--report goes with --doctor/);
});

test('--options prints the guardian block', () => {
  const r = run(['--options']);
  assert.match(r.out, /guardian/);
  assert.match(r.out, /autopilot:/);
  assert.match(r.out, /keep-working:/);
});

// ===========================================================================
// update system: badge, --check-update, --update (download/validate/swap), --whatsnew
// ===========================================================================
function fakeRemote(dir, version, changelog) {
  fs.mkdirSync(dir, { recursive: true });
  const js = fs.readFileSync(SCRIPT, 'utf8').replace(/const VERSION = '[0-9.]+';/, `const VERSION = '${version}';`);
  fs.writeFileSync(path.join(dir, 'statusline.js'), js);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog || `# Changelog\n\n## [${version}] - 2026-08-01\n\n### Added\n- Something worth pulling.\n`);
  return dir;
}

test('update badge shows a newer cached version, hides an older one', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const cache = path.join(sb.cfg, '.ccbsl-update.json');
  fs.writeFileSync(cache, JSON.stringify({ latest: '99.0.0', current: '2.1.0', checkedAt: Date.now() }));
  assert.match(strip(render(baseInput(), { env }).out), /⬆ v99\.0\.0/);
  fs.writeFileSync(cache, JSON.stringify({ latest: '0.0.1', checkedAt: Date.now() }));
  assert.ok(!strip(render(baseInput(), { env }).out).includes('⬆'), 'older latest -> no badge');
});

test('update badge respects updateCheck:false', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { updateCheck: false });
  fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'), JSON.stringify({ latest: '99.0.0', checkedAt: Date.now() }));
  const out = strip(render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }).out);
  assert.ok(!out.includes('⬆'), 'disabled -> no badge even with a cache');
});

test('--check-update detects a newer version and writes the cache', () => {
  const sb = sandbox();
  const remote = fakeRemote(path.join(sb.dir, 'remote'), '99.1.0');
  const r = run(['--check-update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: remote } });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /A newer version is ready: v99\.1\.0/);
  const info = JSON.parse(fs.readFileSync(path.join(sb.cfg, '.ccbsl-update.json'), 'utf8'));
  assert.strictEqual(info.latest, '99.1.0');
  assert.ok(info.notes && info.notes.includes('99.1.0'), 'changelog notes captured');
});

test('--check-update on an unreachable source fails silently (exit 0, no crash)', () => {
  const sb = sandbox();
  const r = run(['--check-update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: path.join(sb.dir, 'does-not-exist') } });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /Could not check for updates/);
});

test('--update applies a newer version with a backup (standalone copy)', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst, { recursive: true });
  const instScript = path.join(inst, 'statusline.js');
  fs.copyFileSync(SCRIPT, instScript);
  const remote = fakeRemote(path.join(sb.dir, 'remote'), '99.2.0');
  const r = run(['--update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: remote }, script: instScript });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /Updated v.+ to v99\.2\.0/);
  assert.match(r.out, /What changed/);
  assert.match(fs.readFileSync(instScript, 'utf8'), /const VERSION = '99\.2\.0'/);
  assert.ok(fs.readdirSync(inst).some((f) => f.startsWith('statusline.js.bak-')), 'backup written');
  assert.ok(!fs.readdirSync(inst).some((f) => f.includes('.download-')), 'no leftover temp file');
});

test('--update refuses a download that is not our script (leaves the file untouched)', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst, { recursive: true });
  const instScript = path.join(inst, 'statusline.js');
  fs.copyFileSync(SCRIPT, instScript);
  const remote = path.join(sb.dir, 'bad'); fs.mkdirSync(remote, { recursive: true });
  fs.writeFileSync(path.join(remote, 'statusline.js'), '<html>proxy error</html>');
  const before = fs.readFileSync(instScript, 'utf8');
  const r = run(['--update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: remote }, script: instScript });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /Update skipped/);
  assert.strictEqual(fs.readFileSync(instScript, 'utf8'), before, 'original untouched');
});

test('--update refuses to downgrade without --force, applies with it', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst, { recursive: true });
  const instScript = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, instScript);
  const remote = fakeRemote(path.join(sb.dir, 'old'), '0.9.0'); // genuinely older than the installed VERSION
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: remote };
  const before = fs.readFileSync(instScript, 'utf8');
  const r = run(['--update'], { env, script: instScript });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /not newer/);
  assert.strictEqual(fs.readFileSync(instScript, 'utf8'), before, 'not downgraded');
  const f = run(['--update', '--force'], { env, script: instScript });
  assert.strictEqual(f.code, 0);
  assert.match(fs.readFileSync(instScript, 'utf8'), /const VERSION = '0\.9\.0'/, 'force downgrades');
});

test('update badge is suppressed by dismissal (seen), staleness, and NO_UPDATE_NOTIFIER', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const cache = path.join(sb.cfg, '.ccbsl-update.json');
  fs.writeFileSync(cache, JSON.stringify({ latest: '99.0.0', seen: '99.0.0', checkedAt: Date.now() }));
  assert.ok(!strip(render(baseInput(), { env }).out).includes('⬆'), 'seen==latest -> dismissed');
  fs.writeFileSync(cache, JSON.stringify({ latest: '99.0.0', checkedAt: Date.now() - 40 * 86400 * 1000 }));
  assert.ok(!strip(render(baseInput(), { env }).out).includes('⬆'), 'stale check -> no nag');
  fs.writeFileSync(cache, JSON.stringify({ latest: '99.0.0', checkedAt: Date.now() }));
  assert.ok(!strip(render(baseInput(), { env: { ...env, NO_UPDATE_NOTIFIER: '1' } }).out).includes('⬆'), 'env opt-out');
});

// ---- cross-session board, resume-picker, compaction reinject ----
test('sessionBoard: off by default writes nothing; on, a live render publishes state that --board shows', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const boardDir = path.join(sb.home, '.claude-rig-sessions');
  render(baseInput({ session_id: 'b0', rate_limits: { five_hour: { used_percentage: 50 } } }), { env }); // default: off
  assert.ok(!fs.existsSync(boardDir), 'off by default -> no board dir');
  const script = scriptCopy(sb.dir, { sessionBoard: true });
  render(baseInput({ session_id: 'b1', workspace: { current_dir: '/work/myproj', project_dir: '/work/myproj' }, rate_limits: { five_hour: { used_percentage: 72 } } }), { env, script });
  assert.ok(fs.existsSync(path.join(boardDir, 'b1.json')), 'on -> board file written');
  const r = run(['--board'], { env, script });
  assert.match(r.out, /myproj/);
  assert.match(r.out, /1 live session/);
});

test('--board prunes stale entries (>1h) and only lists live ones', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const boardDir = path.join(sb.home, '.claude-rig-sessions'); fs.mkdirSync(boardDir, { recursive: true });
  fs.writeFileSync(path.join(boardDir, 'live.json'), JSON.stringify({ sid: 'live', project: 'nowproj', session: 30, ts: Date.now() }));
  fs.writeFileSync(path.join(boardDir, 'old.json'), JSON.stringify({ sid: 'old', project: 'oldproj', session: 10, ts: Date.now() - 2 * 3600 * 1000 }));
  const script = scriptCopy(sb.dir, { sessionBoard: true });
  const r = run(['--board'], { env, script });
  assert.match(r.out, /nowproj/);
  assert.ok(!r.out.includes('oldproj'), 'stale entry not listed');
  assert.ok(!fs.existsSync(path.join(boardDir, 'old.json')), 'stale entry pruned from disk');
});

test('--sessions lists recent transcripts with a resume command', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const proj = path.join(sb.cfg, 'projects', '-work-myproj'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'sess-xyz.jsonl'), [
    JSON.stringify({ type: 'user', cwd: '/work/myproj', message: { role: 'user', content: 'build the thing' } }),
  ].join('\n') + '\n');
  const r = run(['--sessions'], { env });
  assert.match(r.out, /myproj/);
  assert.match(r.out, /build the thing/);
  assert.match(r.out, /claude --resume sess-xyz/);
  assert.match(r.out, /cd '\/work\/myproj'/);
});

test('reinjectOnCompact re-injects a rules file on a compaction SessionStart', () => {
  const sb = sandbox();
  const proj = path.join(sb.dir, 'proj'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'ALWAYS use tabs. Never push to main.');
  const script = scriptCopy(sb.dir, { reinjectOnCompact: true });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const r = hookRun('session-start', { session_id: 'rc1', source: 'compact', cwd: proj }, { env, script });
  const ctx = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(ctx, /Never push to main/);
  assert.match(ctx, /compacted/);
  // on a fresh startup, nothing is injected
  assert.strictEqual(hookRun('session-start', { session_id: 'rc1', source: 'startup', cwd: proj }, { env, script }).out.trim(), '');
});

test('--whatsnew prints a changelog section', () => {
  const r = run(['--whatsnew']);
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /CCRig v/);
});

// note: the real-HTTP fetch path is unit-tested in-process in test-unit.js (fetchHttp*).
// A subprocess client cannot reach a parent-process localhost server in the sandbox, so
// that path is exercised there rather than via a spawned --check-update here.

test('--update refuses when a key is pinned but the signature is missing', () => {
  const crypto = require('crypto');
  const pub = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  const sb = sandbox();
  const remote = fakeRemote(path.join(sb.dir, 'remote'), '9.9.0'); // no .sig written
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst, { recursive: true });
  const s = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, s);
  fs.writeFileSync(path.join(inst, 'statusline.config.json'), JSON.stringify({ updatePubkey: pub }));
  const before = fs.readFileSync(s, 'utf8');
  const r = run(['--update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: remote }, script: s });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /no valid statusline\.js\.sig/);
  assert.strictEqual(fs.readFileSync(s, 'utf8'), before, 'unsigned -> file untouched');
});

test('config migration: a stale short `order` gets new segments unioned in (not silently dropped)', () => {
  const sb = sandbox();
  // an old order with none of the new segments; downgrade should still surface
  const script = scriptCopy(sb.dir, { order: ['profile', 'folder', 'model', 'git'] });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const hot = { seven_day: { used_percentage: 88 } };
  render(baseInput({ session_id: 'mig1', model: { display_name: 'Opus 4.8' }, rate_limits: hot }), { env, script });
  const out = strip(render(baseInput({ session_id: 'mig1', model: { display_name: 'Sonnet 5' }, rate_limits: hot }), { env, script }).out);
  assert.match(out, /⬇ Sonnet/, 'downgrade segment migrated into a stale order');
});

// ===========================================================================
// harness hermeticity + Wave-0 unblocker regressions (TEST-01/02/03)
// ===========================================================================
// TEST-01: prove the suite never deletes host os.tmpdir() state. Planted before every
// test (including the --purge test) and checked after the whole run.
const HOST_TMP_CANARY = path.join(os.tmpdir(), 'ccbsl-usage-canary-' + process.pid + '.jsonl');
test.before(() => { try { fs.writeFileSync(HOST_TMP_CANARY, 'canary'); } catch {} });
test.after(() => {
  const survived = fs.existsSync(HOST_TMP_CANARY);
  try { fs.unlinkSync(HOST_TMP_CANARY); } catch {}
  assert.ok(survived, 'REGRESSION: the suite deleted a host os.tmpdir() canary (not hermetic to TMPDIR)');
});

test('REGRESSION: the default test script is isolated from the repo checkout', () => {
  assert.notStrictEqual(path.dirname(SCRIPT), __dirname);
  assert.ok(!fs.existsSync(path.join(path.dirname(SCRIPT), 'statusline.config.json')),
    'the clean script dir must have no statusline.config.json');
});

test('REGRESSION: host NO_UPDATE_NOTIFIER does not leak into spawned tests', () => {
  const sb = sandbox();
  const prev = process.env.NO_UPDATE_NOTIFIER;
  process.env.NO_UPDATE_NOTIFIER = '1';
  try {
    const now = Date.now();
    fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'),
      JSON.stringify({ current: '1.0.0', latest: '9.9.9', checkedAt: now, lastSuccessAt: now }));
    const out = strip(render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out);
    assert.match(out, /⬆ v9\.9\.9/, 'update badge should still render; host NO_UPDATE_NOTIFIER must be scrubbed');
  } finally {
    if (prev === undefined) delete process.env.NO_UPDATE_NOTIFIER; else process.env.NO_UPDATE_NOTIFIER = prev;
  }
});

test('REGRESSION: --watch under CCBSL_NO_ACT never spawns claudeBin', () => {
  const sb = sandbox();
  const guardDir = path.join(sb.cfg, 'guardian');
  fs.mkdirSync(guardDir, { recursive: true });
  const marker = path.join(sb.dir, 'RELAUNCHED');
  const stub = path.join(sb.dir, 'claude-stub.sh');
  fs.writeFileSync(stub, '#!/bin/sh\ntouch "' + marker + '"\n');
  fs.chmodSync(stub, 0o755);
  const sid = 'watch-noact-1';
  // a checkpoint whose reset is already in the past -> the watcher fires on its first tick
  fs.writeFileSync(path.join(guardDir, sid + '.checkpoint.json'), JSON.stringify({
    session_id: sid, cwd: sb.dir, window: 'session',
    resets_at: Math.floor(Date.now() / 1000) - 60,
  }));
  const script = scriptCopy(sb.dir, { claudeBin: stub, autopilotBuffer: 0 });
  const r = run(['--watch', sid], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0, 'watcher exits cleanly under CCBSL_NO_ACT');
  assert.ok(!fs.existsSync(marker), 'claudeBin must NOT be spawned under CCBSL_NO_ACT');
  const log = fs.readFileSync(path.join(guardDir, 'logs', sid + '.log'), 'utf8');
  assert.match(log, /would relaunch/, 'watcher logs the suppressed relaunch');
});

test('REGRESSION: statusline.js exports DEFAULTS/DEFAULT_ORDER/MODES/helpText (quality-gate prereq)', () => {
  const SL = require(SCRIPT);
  assert.ok(SL.DEFAULTS && typeof SL.DEFAULTS === 'object', 'DEFAULTS exported');
  assert.ok(Array.isArray(SL.DEFAULT_ORDER) && SL.DEFAULT_ORDER.length > 0, 'DEFAULT_ORDER exported');
  assert.ok(Array.isArray(SL.MODES) && SL.MODES.includes('normal'), 'MODES exported');
  assert.strictEqual(typeof SL.helpText, 'function', 'helpText exported');
  assert.match(SL.helpText(), /--install/, 'helpText renders the flag list');
});

// ===========================================================================
// Wave 1: HIGH bugs + render quick wins (XPLAT-01, CLI-01, RENDER-01, RENDER-02)
// ===========================================================================
test("REGRESSION: a missing notifier binary never crashes the live render", () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const script = scriptCopy(sb.dir, { autopilot: 'notify', updateCheck: false });
  const emptyBin = path.join(sb.dir, 'emptybin'); fs.mkdirSync(emptyBin, { recursive: true });
  const input = baseInput({
    session_id: 'xp1',
    rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 } },
  });
  // CCBSL_NO_ACT='' re-enables real spawns; an empty PATH makes the notifier binary ENOENT
  const r = render(input, { env: {
    CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home,
    CCBSL_NO_ACT: '', PATH: emptyBin, NO_UPDATE_NOTIFIER: '1',
  }, script });
  assert.strictEqual(r.code, 0, 'render must not crash when the notifier binary is missing');
  assert.ok(!/Unhandled 'error'/.test(r.out), 'no unhandled error event in the output');
});

test('REGRESSION: one-shot flags respect the exclusive gate', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const r1 = run(['--purge', '--install'], { env });
  assert.strictEqual(r1.code, 1, '--purge --install must exit 1');
  assert.match(r1.out, /pick one of/);
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'settings.json')), 'neither action ran');
  const r2 = run(['--disarm', '--purge'], { env });
  assert.strictEqual(r2.code, 1, '--disarm --purge must exit 1');
});

test('REGRESSION: a non-numeric reserveCols does not disable wrapping', () => {
  const SL = require(SCRIPT);
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { reserveCols: 'oops' });
  const out = render(baseInput({
    session_id: 'rc1',
    rate_limits: { five_hour: { used_percentage: 40 }, seven_day: { used_percentage: 30 } },
  }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, cols: '50', script }).out;
  for (const line of out.split('\n')) {
    assert.ok(SL.dispWidth(line) <= 50, 'line exceeds 50 cells (wrapping disabled): ' + strip(line));
  }
});

test('REGRESSION: hostile stdin degrades per-segment, never to the error banner', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  for (const stdin of ['null', '42', '"str"', '[]', '{"model":{"display_name":123}}', '{"workspace":42}', '{"session_name":99}']) {
    const r = run([], { stdin, env });
    assert.strictEqual(r.code, 0, 'exit 0 for stdin ' + stdin);
    assert.ok(!/statusline error/.test(r.out), 'no error banner for stdin ' + stdin);
    assert.ok(!fs.existsSync(path.join(sb.cfg, 'statusline-error.log')), 'no error log written for stdin ' + stdin);
  }
});

// ===========================================================================
// Wave 2: safety envelope + width + guardian state machine
// ===========================================================================
test('REGRESSION: a CJK folder does not overflow a narrow terminal', () => {
  const SL = require(SCRIPT);
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const out = render({ workspace: { current_dir: '/tmp/日本語のプロジェクト名前', project_dir: '/tmp/日本語のプロジェクト名前' }, model: { display_name: 'Opus 4.8' }, context_window: { used_percentage: 30 } }, { env, cols: '30' }).out;
  for (const line of out.split('\n')) assert.ok(SL.dispWidth(line) <= 30, 'CJK line exceeds 30 cells: ' + strip(line));
});

test('REGRESSION: the usage bar tracks the warn threshold, not yellow', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const at = (p) => render(baseInput({ session_id: 'uc' + p, rate_limits: { five_hour: { used_percentage: p, resets_at: now + 3600 } } }), { env }).out;
  assert.ok(!at(85).includes('\x1b[38;5;203m'), 'no red anywhere at 85% (below warn 90)');
  assert.ok(at(91).includes('\x1b[38;5;203m'), 'red present at 91%');
});

test('REGRESSION: a second limit in a switched window re-arms/refreshes the checkpoint', () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const script = scriptCopy(sb.dir, { autopilot: 'resume', autopilotWeekly: true, updateCheck: false });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const sid = 'rearm1';
  const cpPath = path.join(sb.cfg, 'guardian', sid + '.checkpoint.json');
  render(baseInput({ session_id: sid, rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 }, seven_day: { used_percentage: 50, resets_at: now + 5 * 86400 } } }), { env, script });
  assert.strictEqual(JSON.parse(fs.readFileSync(cpPath, 'utf8')).window, 'session');
  render(baseInput({ session_id: sid, rate_limits: { five_hour: { used_percentage: 40, resets_at: now + 3600 }, seven_day: { used_percentage: 99, resets_at: now + 5 * 86400 } } }), { env, script });
  const cp = JSON.parse(fs.readFileSync(cpPath, 'utf8'));
  assert.strictEqual(cp.window, 'weekly', 'checkpoint re-armed for the weekly window');
  assert.strictEqual(cp.resets_at, now + 5 * 86400);
});

test('REGRESSION: failover ignores a ledger entry with a traversal profile name', () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const script = scriptCopy(sb.dir, { ledger: true, updateCheck: false });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const ldir = path.join(sb.home, '.claude-usage-ledger'); fs.mkdirSync(ldir, { recursive: true });
  fs.writeFileSync(path.join(ldir, '.claude-evil.json'), JSON.stringify({ profile: '../../etc', session: 1, weekly: 1, ts: now }));
  const crit = baseInput({ session_id: 'fo1', rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 } } });
  const out = strip(render(crit, { env, script }).out);
  assert.ok(!out.includes('..') && !out.includes('etc'), 'traversal profile never surfaces in a failover hint');
  fs.writeFileSync(path.join(ldir, '.claude-spare.json'), JSON.stringify({ profile: '.claude-spare', session: 1, weekly: 1, ts: now }));
  assert.match(strip(render(crit, { env, script }).out), /spare/, 'a valid profile still surfaces');
});

test('REGRESSION: guardian ignores an inline subagent (isSidechain) turn', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const script = scriptCopy(sb.dir, { keepWorking: true });
  const tp = transcript(sb.dir, [
    todoEntry([{ content: 'main', status: 'completed' }]),
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'sub', status: 'pending' }] } }] } },
  ]);
  const r = hookRun('stop', { session_id: 'sc1', transcript_path: tp }, { env, script });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.out.trim(), '', 'a sidechain pending todo must not block stop');
});

test('REGRESSION: --uninstall from a moved copy removes the guardian hooks too', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const dirA = path.join(sb.dir, 'a'); fs.mkdirSync(dirA, { recursive: true });
  const scriptA = path.join(dirA, 'statusline.js'); fs.copyFileSync(SCRIPT, scriptA);
  run(['--install-guardian'], { env, script: scriptA });
  const dirB = path.join(sb.dir, 'b'); fs.mkdirSync(dirB, { recursive: true });
  const scriptB = path.join(dirB, 'statusline.js'); fs.copyFileSync(SCRIPT, scriptB);
  run(['--uninstall'], { env, script: scriptB });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  const anyHook = j.hooks && ['Stop', 'SessionStart', 'PreCompact'].some((e) => Array.isArray(j.hooks[e]) && j.hooks[e].some((g) => g.hooks && g.hooks.some((h) => (h.command || '').includes('--hook'))));
  assert.ok(!anyHook, 'guardian hooks removed even though uninstall ran from a moved copy');
});

test('REGRESSION: --uninstall leaves a LIVE third-party statusline.js untouched', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const bin = path.join(sb.home, 'bin'); fs.mkdirSync(bin, { recursive: true });
  const foreign = path.join(bin, 'statusline.js'); fs.writeFileSync(foreign, '// someone else\n');
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'node "' + foreign + '"' } }));
  const r = run(['--uninstall'], { env });
  assert.ok(JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8')).statusLine, 'live foreign statusline.js preserved');
  assert.match(r.out, /left untouched|nothing to remove/);
});

test('REGRESSION: --doctor fails on a dead UNQUOTED statusLine command', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'node /dead/nowhere/statusline.js' } }));
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /do not exist/);
});

test('REGRESSION: --doctor fails when guardian hook paths are dead', () => {
  const sb = sandbox();
  const gn = process.execPath;
  const hc = (slug) => '"' + gn + '" "/dead/gone/statusline.js" --hook ' + slug;
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({
    statusLine: { type: 'command', command: '"' + gn + '" "' + SCRIPT + '"' },
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: hc('stop') }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: hc('session-start') }] }],
      PreCompact: [{ hooks: [{ type: 'command', command: hc('pre-compact') }] }],
    },
  }));
  const r = run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /guardian hook|re-run --install-guardian/);
});

test('REGRESSION: --doctor flags a stale /statusline-config command path', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env });
  const scp = path.join(sb.cfg, 'commands', 'statusline-config.md');
  fs.writeFileSync(scp, fs.readFileSync(scp, 'utf8').split(SCRIPT).join('/dead/moved/statusline.js'));
  const r = run(['--doctor'], { env });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /statusline-config command points at a missing script|re-run --install/);
});

test('REGRESSION: replacing a foreign status line is announced and its backup survives a second install', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: '/usr/local/bin/my-custom-bar --fancy' } }));
  const first = run(['--install'], { env });
  assert.match(first.out, /Replaced the status line/);
  run(['--install'], { env });
  const backups = fs.readdirSync(sb.cfg).filter((f) => f.startsWith('settings.json.bak'));
  assert.ok(backups.some((f) => fs.readFileSync(path.join(sb.cfg, f), 'utf8').includes('my-custom-bar')), 'a backup still holds the original custom bar');
});

test('REGRESSION: --install does not wire a marker-less .claude-* directory', () => {
  const sb = sandbox();
  const foreign = path.join(sb.home, '.claude-code-router'); fs.mkdirSync(foreign, { recursive: true });
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  assert.ok(!fs.existsSync(path.join(foreign, 'settings.json')), 'a foreign tool dir must not be wired');
});

test('REGRESSION: --uninstall removes the /statusline-config command even when the status line is foreign', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env });
  const sp = path.join(sb.cfg, 'settings.json');
  const j = JSON.parse(fs.readFileSync(sp, 'utf8')); j.statusLine = { type: 'command', command: 'npx other-bar' };
  fs.writeFileSync(sp, JSON.stringify(j));
  run(['--uninstall'], { env });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'commands', 'statusline-config.md')), 'slash command removed even for a foreign bar');
});

test('REGRESSION: --install summary does not claim all profiles wired when one was skipped', () => {
  const sb = sandbox();
  const personal = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(personal, { recursive: true });
  fs.writeFileSync(path.join(personal, 'settings.json'), '{broken');
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.ok(!/All your Claude profiles now show the bar/.test(r.out), 'no false all-profiles claim');
  assert.match(r.out, /of 2|skipped/);
});

test('REGRESSION: an unknown flag errors instead of rendering', () => {
  const r = run(['--instal'], { stdin: '{}' });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /unknown flag/);
});

test('--purge names its target profile', () => {
  const sb = sandbox();
  const r = run(['--purge'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  assert.ok(r.out.includes(sb.cfg), '--purge output names the profile dir');
});

test('REGRESSION: --sessions resume command is runnable on this platform', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const proj = path.join(sb.cfg, 'projects', '-tmp-proj'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'abc-123.jsonl'), JSON.stringify({ cwd: '/tmp/proj', type: 'user', message: { role: 'user', content: 'hi' } }) + '\n');
  const out = run(['--sessions'], { env }).out;
  // Windows uses PowerShell-native syntax ($env: + ; separators); POSIX uses inline env + &&.
  if (process.platform === 'win32') assert.match(out, /\$env:CLAUDE_CONFIG_DIR=/);
  else assert.match(out, /cd '/);
});

test('REGRESSION: writeJsonAtomic never strands a .tmp file', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.mkdirSync(path.join(sb.cfg, '.ccbsl-update.json'), { recursive: true }); // force renameSync to fail
  const base = path.join(sb.dir, 'ub'); fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, 'statusline.js'), "const VERSION = '1.0.1';\n");
  run(['--check-update'], { env: { ...env, CCBSL_UPDATE_BASE: base } });
  assert.ok(fs.readdirSync(sb.cfg).every((f) => !f.endsWith('.tmp')), 'no stranded .tmp in the config dir');
});

test('resetStyle clock24 renders 24-hour times', () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const script = scriptCopy(sb.dir, { resetStyle: 'clock24' });
  const out = strip(render(baseInput({ session_id: 'c24', rate_limits: { five_hour: { used_percentage: 20, resets_at: now + 3 * 3600 + 25 * 60 } } }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }).out);
  // a reset past midnight carries its date (↺9/26 01:52): run in the evening, that is this one
  assert.match(out, /↺(\d{1,2}\/\d{1,2} )?\d{2}:\d{2}\b/, 'a 24-hour HH:MM reset time');
  assert.ok(!/↺(\d{1,2}\/\d{1,2} )?\d{1,2}:\d{2}[ap]\b/.test(out), 'no 12-hour a/p suffix');
});

// ===========================================================================
// Wave 3: update subsystem + perf
// ===========================================================================
test('REGRESSION: the update badge stays suppressed after a failed check refreshes a 40-day-old cache', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const old = Date.now() - 40 * 86400 * 1000;
  fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'), JSON.stringify({ current: '1.0.1', latest: '99.0.0', checkedAt: old, lastSuccessAt: old }));
  run(['--check-update'], { env: { ...env, CCBSL_UPDATE_BASE: path.join(sb.dir, 'nope-does-not-exist') } }); // fails: refreshes checkedAt, NOT lastSuccessAt
  const out = strip(render(baseInput(), { env }).out);
  assert.ok(!out.includes('⬆'), 'a failed check must not resurrect a stale badge');
});

test('--dismiss-update silences the badge for the cached version', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Date.now();
  fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'), JSON.stringify({ current: '1.0.1', latest: '9.9.9', checkedAt: now, lastSuccessAt: now }));
  assert.match(run(['--dismiss-update'], { env }).out, /dismissed/);
  assert.ok(!strip(render(baseInput(), { env }).out).includes('⬆'), 'badge gone after dismiss');
});

test('REGRESSION: --update in a repo whose remote merely CONTAINS ccrig uses the download path', () => {
  const sb = sandbox();
  const { execFileSync } = require('child_process');
  const repo = path.join(sb.dir, 'repo'); fs.mkdirSync(repo, { recursive: true });
  const s = path.join(repo, 'statusline.js');
  const G = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore', timeout: 8000 });
  try {
    G('init', '-q');
    G('config', 'user.email', 't@t.co'); G('config', 'user.name', 't'); G('config', 'commit.gpgsign', 'false');
    G('remote', 'add', 'origin', 'https://gitlab.invalid/mccrigan/dotfiles.git'); // CONTAINS "ccrig" but not as a path segment
    fs.copyFileSync(SCRIPT, s);
    G('add', 'statusline.js'); G('commit', '-q', '-m', 'x');
  } catch { return; } // git unavailable -> skip
  const base = path.join(sb.dir, 'rem'); fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, 'statusline.js'), fs.readFileSync(SCRIPT, 'utf8').replace(/const VERSION = '[^']+'/, "const VERSION = '99.0.0'"));
  fs.copyFileSync(path.join(__dirname, 'CHANGELOG.md'), path.join(base, 'CHANGELOG.md'));
  const r = run(['--update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: base }, script: s });
  assert.ok(!/git pull/.test(r.out), 'must not take the git-pull path for an unrelated remote');
  assert.match(r.out, /Updated v.+ to v99|What changed/, 'took the download path');
});

test('REGRESSION: --update --force re-applies the same version (repair a modified copy)', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst, { recursive: true });
  const s = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, s);
  const pristine = fs.readFileSync(SCRIPT, 'utf8');
  fs.appendFileSync(s, '\n// locally corrupted\n');
  const base = path.join(sb.dir, 'rem'); fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, 'statusline.js'), pristine);
  fs.copyFileSync(path.join(__dirname, 'CHANGELOG.md'), path.join(base, 'CHANGELOG.md'));
  const noForce = run(['--update'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: base }, script: s });
  assert.match(noForce.out, /already on/, 'without --force, same-version is a no-op');
  const r = run(['--update', '--force'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_UPDATE_BASE: base }, script: s });
  assert.match(r.out, /Updated|Verified/);
  assert.strictEqual(fs.readFileSync(s, 'utf8'), pristine, 'file repaired to the pristine remote');
  assert.ok(fs.readdirSync(inst).some((f) => f.startsWith('statusline.js.bak')), 'a backup was written');
});

// ===========================================================================
// Wave 4: shell + coverage gaps (SHELL-02, TEST-09)
// ===========================================================================
const _posixShells = ['bash', 'zsh'].filter((s) => {
  try { require('child_process').execFileSync(s, ['-c', 'true'], { stdio: 'ignore' }); return true; } catch { return false; }
});
// claude-profiles.sh is a POSIX (bash/zsh) helper with no Windows equivalent; skip where no such shell exists.
test('REGRESSION: claude-profile rejects slashed/dot-dot profile names (bash + zsh)', { skip: _posixShells.length === 0 && 'no POSIX shell (bash/zsh) on this host' }, () => {
  const { spawnSync } = require('child_process');
  const sh = path.join(__dirname, 'claude-profiles.sh');
  for (const shell of _posixShells) {
    const sb = sandbox();
    const victim = path.join(path.dirname(sb.home), 'outside-victim');
    const r = spawnSync(shell, ['-c', 'source "' + sh + '"; claude-profile new "x/../../outside-victim"'], { env: { ...process.env, HOME: sb.home }, encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, shell + ': a slashed name must be rejected');
    assert.match(r.stdout + r.stderr, /invalid profile name/, shell + ': rejected by the helper itself, not by a broken (CRLF) checkout');
    assert.ok(!fs.existsSync(victim), shell + ': nothing created outside the .claude-* namespace');
  }
});

test('--board notes when sessionBoard is off and lists no live sessions', () => {
  const sb = sandbox();
  const r = run(['--board'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /session board is off|No sessions are active/);
});

test('billing shows api for ANTHROPIC_AUTH_TOKEN too', () => {
  const sb = sandbox();
  const out = strip(render(baseInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, ANTHROPIC_AUTH_TOKEN: 'x' } }).out);
  assert.match(out, /💳 api/);
});

test('reinjectOnCompact re-injects an absolute rules file, capped at 8000 chars', () => {
  const sb = sandbox();
  const rules = path.join(sb.dir, 'RULES.md');
  fs.writeFileSync(rules, 'RULETOKEN ' + 'x'.repeat(9000));
  const script = scriptCopy(sb.dir, { reinjectOnCompact: rules });
  const r = hookRun('session-start', { session_id: 'ric1', source: 'compact', cwd: sb.dir }, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /RULETOKEN/, 'the rules file is re-injected on a compaction');
});

// ===========================================================================
// autopilotBypassPermissions: the unattended relaunch can bypass permission prompts (opt-in)
// ===========================================================================
function armedCheckpoint(cfg, dir, sid) {
  const gd = path.join(cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  fs.writeFileSync(path.join(gd, sid + '.checkpoint.json'), JSON.stringify({
    session_id: sid, cwd: dir, window: 'session', resets_at: Math.floor(Date.now() / 1000) - 60,
  }));
}
// A cross-platform executable stub the product can spawn as `claude`: a node recorder plus a launcher
// this platform can run (a .cmd shim on Windows, which relaunchResume's winLaunch resolves back to
// node against the .js; a #!/usr/bin/env node script on POSIX). `body` runs with `fs` in scope.
function nodeStub(dir, name, body) {
  const js = path.join(dir, name + '.js');
  fs.writeFileSync(js, '#!/usr/bin/env node\nconst fs=require("fs");\n' + body + '\n');
  if (process.platform === 'win32') {
    const cmd = path.join(dir, name + '.cmd');
    fs.writeFileSync(cmd, '@node "' + js + '" %*\r\n');
    return cmd;
  }
  fs.chmodSync(js, 0o755);
  return js;
}
function recordingStub(dir, argsFile) {
  return nodeStub(dir, 'claude-record', 'fs.writeFileSync(' + JSON.stringify(argsFile) + ', process.argv.slice(2).join("\\n") + "\\n");');
}

test('autopilotBypassPermissions off (default): the relaunch does NOT bypass permissions', () => {
  const sb = sandbox();
  const sid = 'byp-off';
  const argsFile = path.join(sb.dir, 'args-off.txt');
  const stub = recordingStub(sb.dir, argsFile);
  const script = scriptCopy(sb.dir, { claudeBin: stub, autopilotBuffer: 0, updateCheck: false });
  armedCheckpoint(sb.cfg, sb.dir, sid);
  // CCBSL_NO_ACT='' re-enables the real relaunch so the stub records the argv
  run(['--watch', sid], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_NO_ACT: '' }, script });
  const args = fs.readFileSync(argsFile, 'utf8');
  assert.ok(!/bypassPermissions/.test(args), 'no permission bypass by default');
  assert.match(args, /--resume/);
  assert.match(args, /-p/);
});

test('autopilotBypassPermissions on: the relaunch passes --permission-mode bypassPermissions', () => {
  const sb = sandbox();
  const sid = 'byp-on';
  const argsFile = path.join(sb.dir, 'args-on.txt');
  const stub = recordingStub(sb.dir, argsFile);
  const script = scriptCopy(sb.dir, { claudeBin: stub, autopilotBuffer: 0, updateCheck: false, autopilotBypassPermissions: true });
  armedCheckpoint(sb.cfg, sb.dir, sid);
  run(['--watch', sid], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_NO_ACT: '' }, script });
  const args = fs.readFileSync(argsFile, 'utf8').split('\n');
  const i = args.indexOf('--permission-mode');
  assert.ok(i >= 0 && args[i + 1] === 'bypassPermissions', 'passes --permission-mode bypassPermissions');
  assert.ok(args.includes('--resume') && args.includes(sid), 'still resumes the exact session');
});

test('--options reports the bypass-permissions setting', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilotBypassPermissions: true });
  const r = run(['--options'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.match(r.out, /bypass perms:\s*on/);
});

// ===========================================================================
// END-TO-END: the limit pause -> wait-for-reset -> resume-exactly flow, emulated
// in full (real detached watcher, a stub `claude` that records the relaunch).
// CCBSL_WATCH_INTERVAL_MS shrinks the watcher's 30s poll so the real timeline
// runs in a few seconds. This is the flagship guardian test.
// ===========================================================================
test('END-TO-END: guardian checkpoints at the limit, WAITS for the reset, then auto-resumes exactly where it left off', async () => {
  const { execFileSync } = require('child_process');
  const sb = sandbox();
  // a real git repo so the checkpoint captures HEAD + a dirty tree (the reconcile hint)
  const repo = path.join(sb.dir, 'proj'); fs.mkdirSync(repo, { recursive: true });
  let gitReady = false;
  try {
    const G = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore', timeout: 8000 });
    G('init', '-q'); G('config', 'user.email', 't@t.co'); G('config', 'user.name', 't'); G('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repo, 'billing.js'), 'module.exports = 1;\n');
    G('add', '-A'); G('commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(repo, 'billing.js'), 'module.exports = 2; // wip\n'); // leave the tree dirty
    gitReady = true;
  } catch { /* git absent: still exercises the todo/request/resume core */ }

  // the exact work state at the moment the limit hits: one done, one in-progress, one pending
  const tp = transcript(sb.dir, [
    userEntry('Refactor the billing module and add regression tests'),
    todoEntry([
      { content: 'Read the billing module', status: 'completed', activeForm: 'Reading the billing module' },
      { content: 'Refactor calculateTotal', status: 'in_progress', activeForm: 'Refactoring calculateTotal' },
      { content: 'Add regression tests', status: 'pending', activeForm: 'Adding regression tests' },
    ]),
  ]);

  const sid = 'e2e-resume-1';
  const marker = path.join(sb.dir, 'RELAUNCH_ARGS.txt');
  // emulate `claude`: record every argument (the last is the resume prompt) AND the profile it ran under
  const stub = nodeStub(sb.dir, 'claude-emu', 'fs.writeFileSync(' + JSON.stringify(marker) + ', process.argv.slice(2).join("\\n") + "\\nCFG=" + (process.env.CLAUDE_CONFIG_DIR || "") + "\\n");');

  const script = scriptCopy(sb.dir, { autopilot: 'resume', autopilotBuffer: 0, updateCheck: false, claudeBin: stub });
  const gd = path.join(sb.cfg, 'guardian');
  const now = Math.floor(Date.now() / 1000);
  const resetIn = 8; // seconds until the window "resets" (room for a slow Windows runner to spawn the watcher)
  const input = {
    session_id: sid, session_name: 'billing refactor', transcript_path: tp,
    workspace: { current_dir: repo, project_dir: repo },
    model: { id: 'claude-opus-4-8[1m]', display_name: 'Opus 4.8' },
    context_window: { used_percentage: 55 },
    rate_limits: { five_hour: { used_percentage: 99, resets_at: now + resetIn }, seven_day: { used_percentage: 60, resets_at: now + 5 * 86400 } },
  };
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const pidFile = path.join(gd, sid + '.watch.pid');
  const cpFile = path.join(gd, sid + '.checkpoint.json');
  const watcherPids = [];
  try {
    // 1) the live render at 99%: writes the checkpoint and arms a REAL detached watcher.
    //    CCBSL_NO_ACT='' re-enables the real spawn; CCBSL_WATCH_INTERVAL_MS makes the poll fast.
    const r = run([], { stdin: JSON.stringify(input), env: {
      CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_NO_ACT: '', CCBSL_NO_NOTIFY: '1', CCBSL_WATCH_INTERVAL_MS: '250', NO_UPDATE_NOTIFIER: '1',
    }, script });
    assert.strictEqual(r.code, 0, 'the render itself never fails');
    assert.match(strip(r.out), /limit imminent|autopilot armed/, 'the bar shows the armed state');

    // the checkpoint captured the exact left-off state
    const cp = JSON.parse(fs.readFileSync(cpFile, 'utf8'));
    assert.strictEqual(cp.window, 'session');
    assert.strictEqual(cp.resets_at, now + resetIn);
    assert.match(cp.last_request, /Refactor the billing module/);
    assert.strictEqual(cp.todos.length, 3);
    if (gitReady) { assert.ok(cp.git && cp.git.head, 'HEAD captured'); assert.strictEqual(cp.git.dirty, true, 'dirty tree captured'); }

    // the watcher is armed (an inspectable PID file) and has NOT fired yet (still before the reset)
    for (let i = 0; i < 60 && !fs.existsSync(pidFile); i++) await sleep(100);
    assert.ok(fs.existsSync(pidFile), 'watcher armed a PID file');
    watcherPids.push(parseInt(fs.readFileSync(pidFile, 'utf8').split('\n')[0], 10) || 0);
    assert.ok(!fs.existsSync(marker), 'the watcher must NOT relaunch before the reset (it waits in its tracks)');

    // 2) wait past the reset -> the watcher relaunches `claude --resume`
    for (let i = 0; i < 125 && !fs.existsSync(marker); i++) await sleep(200);
    assert.ok(fs.existsSync(marker), 'the watcher relaunched after the reset');
    const relaunch = fs.readFileSync(marker, 'utf8');

    // 3) it resumed the EXACT session, headless, picking up exactly where it left off
    assert.match(relaunch, /--resume/);
    assert.match(relaunch, new RegExp(sid));
    assert.match(relaunch, /(^|\n)-p(\n|$)/);
    assert.match(relaunch, /Refactor the billing module/, 'carries the original request');
    assert.match(relaunch, /Already DONE[\s\S]*Read the billing module/, 'tells it NOT to repeat the finished step');
    assert.match(relaunch, /Remaining TODO[\s\S]*Refactor calculateTotal[\s\S]*Add regression tests/, 'continues from the unfinished steps');
    assert.match(relaunch, /UNATTENDED/, 'flagged as an unattended relaunch');
    if (gitReady) assert.match(relaunch, /git status/, 'tells it to reconcile the working tree');
    // resumes UNDER THE OWNING PROFILE, not whatever profile the watcher inherited
    assert.ok(relaunch.includes('CFG=' + sb.cfg), 'relaunch pins CLAUDE_CONFIG_DIR to the session owner profile');

    // 4) the checkpoint is consumed once the relaunch starts, so it cannot double-run
    for (let i = 0; i < 20 && fs.existsSync(cpFile); i++) await sleep(100);
    assert.ok(!fs.existsSync(cpFile), 'checkpoint consumed after the relaunch');
  } finally {
    for (const pid of watcherPids) { try { if (pid) process.kill(pid); } catch {} }
  }
});

test('END-TO-END: if the user manually resumes during the wait, the watcher stands down instead of double-running', async () => {
  const sb = sandbox();
  const sid = 'e2e-standdown-1';
  const marker = path.join(sb.dir, 'RELAUNCH2.txt');
  const stub = path.join(sb.dir, 'claude-emu2.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "%s\\n" "$@" > "' + marker + '"\n'); fs.chmodSync(stub, 0o755);
  const script = scriptCopy(sb.dir, { autopilot: 'resume', autopilotBuffer: 0, updateCheck: false, claudeBin: stub });
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  // a transcript that will be touched AFTER the reset -> looks like the user picked it back up by hand
  const tp = transcript(sb.dir, [userEntry('do the thing'), todoEntry([{ content: 'step', status: 'pending' }])]);
  fs.writeFileSync(path.join(gd, sid + '.checkpoint.json'), JSON.stringify({
    session_id: sid, cwd: sb.dir, window: 'session', resets_at: now - 1, transcript_path: tp,
  }));
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const watcherPids = [];
  try {
    // touch the transcript "after" the reset (mtime > resets_at + 2) so resumedManuallySince() is true
    const future = (now + 10) * 1000; fs.utimesSync(tp, future / 1000, future / 1000);
    const r = run(['--watch', sid], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_NO_ACT: '', CCBSL_NO_NOTIFY: '1', CCBSL_WATCH_INTERVAL_MS: '200' }, script });
    assert.strictEqual(r.code, 0);
    await sleep(400);
    assert.ok(!fs.existsSync(marker), 'a manual resume means the watcher must NOT also relaunch');
    const log = fs.readFileSync(path.join(gd, 'logs', sid + '.log'), 'utf8');
    assert.match(log, /standing down/);
  } finally {
    for (const pid of watcherPids) { try { if (pid) process.kill(pid); } catch {} }
  }
});

// ===========================================================================
// LIMIT-RECOVERY HARDENING (G1/G2/G6/G7): the guardian's job is to survive a usage
// limit, but the limit shows as a plain error the user recovers from in-session (a
// plan upgrade or /usage-credits grows the quota) or that arrives without a >=critical
// render. These encode the four verified gaps from the limit-behavior audit.
// ===========================================================================

// G1: a window that was armed at the limit but RECOVERED before its reset (quota grew
// mid-window) must disarm — otherwise the watcher relaunches on stale, finished work.
test('G1: autopilot disarms when the armed window recovers mid-cycle', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const cpFile = path.join(sb.cfg, 'guardian', 'rec1.checkpoint.json');
  render(baseInput({ session_id: 'rec1', rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 } } }), { env, script });
  assert.ok(fs.existsSync(cpFile), 'armed at the limit');
  // same active window, but usage is now well below warn -> quota grew (upgrade / extra usage)
  render(baseInput({ session_id: 'rec1', rate_limits: { five_hour: { used_percentage: 30, resets_at: now + 3600 } } }), { env, script });
  assert.ok(!fs.existsSync(cpFile), 'recovered -> checkpoint dropped so the watcher stands down');
});

// G1 guard: a MISSING usage reading (rate_limits can drop out while blocked) is not recovery.
test('G1: a null usage reading does NOT falsely disarm', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const cpFile = path.join(sb.cfg, 'guardian', 'rec2.checkpoint.json');
  render(baseInput({ session_id: 'rec2', rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 } } }), { env, script });
  assert.ok(fs.existsSync(cpFile));
  render(baseInput({ session_id: 'rec2', rate_limits: {} }), { env, script }); // no five_hour at all
  assert.ok(fs.existsSync(cpFile), 'absent usage keeps the checkpoint armed');
});

// G2: a checkpoint is written from the WARN band, so a wall that arrives with no >=critical
// render still leaves recovery state — and it upgrades to a critical snapshot at critical.
test('G2: guardian checkpoints from the warn band and upgrades it at critical', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'notify' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const cpFile = path.join(sb.cfg, 'guardian', 'warn1.checkpoint.json');
  const tp = transcript(sb.dir, [userEntry('do the work'), todoEntry([{ content: 'step', status: 'pending' }])]);
  const out = strip(render(baseInput({ session_id: 'warn1', transcript_path: tp, rate_limits: { five_hour: { used_percentage: 93, resets_at: now + 600 } } }), { env, script }).out);
  assert.match(out, /near limit/);
  let cp = JSON.parse(fs.readFileSync(cpFile, 'utf8'));
  assert.match(cp.reason, /near/, 'warn-band checkpoint marked "near"');
  assert.strictEqual(cp.window, 'session');
  // the same session then crosses critical -> the checkpoint is upgraded
  render(baseInput({ session_id: 'warn1', transcript_path: tp, rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 600 } } }), { env, script });
  cp = JSON.parse(fs.readFileSync(cpFile, 'utf8'));
  assert.match(cp.reason, /critical/, 'upgraded to a critical checkpoint at critical usage');
});

// G2 invariant: opting OUT (autopilot off) still checkpoints NOTHING, even at warn.
test('G2: autopilot:off writes no checkpoint at the warn band', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'off' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  render(baseInput({ session_id: 'warn2', rate_limits: { five_hour: { used_percentage: 93, resets_at: now + 600 } } }), { env, script });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'warn2.checkpoint.json')), 'no guardian side effect when opted out');
});

// continuous-refresh (default-on): the guardian checkpoints from the warn band with no opt-in.
test('continuous-refresh: the default guardian checkpoints from the warn band', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const now = Math.floor(Date.now() / 1000);
  const tp = transcript(sb.dir, [userEntry('do it'), todoEntry([{ content: 'step', status: 'pending' }])]);
  render(baseInput({ session_id: 'cr1', transcript_path: tp, rate_limits: { five_hour: { used_percentage: 92, resets_at: now + 600 } } }), { env });
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'cr1.checkpoint.json'), 'utf8'));
  assert.match(cp.reason, /near/, 'warn-band checkpoint written by default (no opt-in)');
});

// G7: a PRE-reset manual peek must not forfeit auto-resume — inject context, stay armed.
test('G7: a pre-reset resume keeps the checkpoint and watcher armed', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const gdir = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gdir, { recursive: true });
  const future = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(path.join(gdir, 'peek1.checkpoint.json'), JSON.stringify({ session_id: 'peek1', cwd: '/tmp/proj', window: 'session', reason: 'session limit critical', resets_at: future, todos: [{ content: 'finish it', status: 'pending' }], last_request: 'do it' }));
  const r = hookRun('session-start', { session_id: 'peek1', source: 'resume' }, { env, script });
  const ctx = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(ctx, /finish it/, 'still injects the checkpoint context');
  assert.match(ctx, /still armed/, 'tells the user auto-resume survives the peek');
  assert.ok(fs.existsSync(path.join(gdir, 'peek1.checkpoint.json')), 'checkpoint NOT consumed before the reset');
});

// G7: once the reset has passed, a human resume consumes the checkpoint as before.
test('G7: a post-reset resume consumes the checkpoint (unchanged)', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const gdir = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gdir, { recursive: true });
  const past = Math.floor(Date.now() / 1000) - 10;
  fs.writeFileSync(path.join(gdir, 'peek2.checkpoint.json'), JSON.stringify({ session_id: 'peek2', cwd: '/tmp/proj', window: 'session', reason: 'session limit critical', resets_at: past, todos: [{ content: 'finish it', status: 'pending' }], last_request: 'do it' }));
  const r = hookRun('session-start', { session_id: 'peek2', source: 'resume' }, { env, script });
  assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /finish it/);
  assert.ok(!fs.existsSync(path.join(gdir, 'peek2.checkpoint.json')), 'checkpoint consumed once the reset has passed');
});

// G6: a relaunch that launches but exits non-zero (still blocked / auth / network) must KEEP
// the checkpoint for a manual resume instead of consuming it and reporting a false success.
test('END-TO-END: a failed relaunch keeps the checkpoint (no false success)', async () => {
  const sb = sandbox();
  const sid = 'e2e-fail-1';
  const stub = nodeStub(sb.dir, 'claude-fail', 'process.exit(7);'); // emulate a resume that dies immediately
  const script = scriptCopy(sb.dir, { autopilot: 'resume', autopilotBuffer: 0, updateCheck: false, claudeBin: stub });
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const tp = transcript(sb.dir, [userEntry('do it'), todoEntry([{ content: 'step', status: 'pending' }])]);
  const cpFile = path.join(gd, sid + '.checkpoint.json');
  fs.writeFileSync(cpFile, JSON.stringify({ session_id: sid, cwd: sb.dir, window: 'session', resets_at: now - 1, transcript_path: tp, todos: [{ content: 'step', status: 'pending' }] }));
  // real spawn (CCBSL_NO_ACT='') so the watcher actually launches the stub and sees its exit code
  const r = run(['--watch', sid], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_NO_ACT: '', CCBSL_NO_NOTIFY: '1', CCBSL_WATCH_INTERVAL_MS: '200' }, script });
  assert.strictEqual(r.code, 1, 'the watcher itself exits non-zero when the relaunch fails');
  const log = fs.readFileSync(path.join(gd, 'logs', sid + '.log'), 'utf8');
  assert.match(log, /exited code=7/, 'recorded the non-zero exit');
  assert.ok(fs.existsSync(cpFile), 'checkpoint KEPT after a failed relaunch so a manual resume still works');
});

// ===========================================================================
// profile-aware resume: a session belongs to a profile, and every resume path
// must resume UNDER that profile (not whatever profile the shell is set to).
// ===========================================================================
test('--sessions spans every profile and pins CLAUDE_CONFIG_DIR per session', () => {
  const sb = sandbox();
  // a work session (default ~/.claude) and a personal session (~/.claude-personal)
  const personal = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(path.join(personal, 'projects', '-p-app'), { recursive: true });
  fs.writeFileSync(path.join(personal, 'projects', '-p-app', 'psess-1.jsonl'),
    JSON.stringify({ type: 'user', cwd: '/p/app', message: { role: 'user', content: 'personal work' } }) + '\n');
  fs.mkdirSync(path.join(sb.cfg, 'projects', '-w-app'), { recursive: true });
  fs.writeFileSync(path.join(sb.cfg, 'projects', '-w-app', 'wsess-1.jsonl'),
    JSON.stringify({ type: 'user', cwd: '/w/app', message: { role: 'user', content: 'work work' } }) + '\n');
  const r = run(['--sessions'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0);
  // both profiles' sessions listed
  assert.match(r.out, /psess-1/, 'personal-profile session listed');
  assert.match(r.out, /wsess-1/, 'work-profile session listed');
  assert.match(r.out, /\[personal\]/, 'rows are labelled with their profile');
  // each resume command pins the OWNING profile's config dir
  assert.ok(r.out.includes('CLAUDE_CONFIG_DIR=' + shellQuoteJs(personal) + ' claude --resume psess-1')
    || r.out.includes('CLAUDE_CONFIG_DIR=\'' + personal + '\' claude --resume psess-1')
    || r.out.includes('$env:CLAUDE_CONFIG_DIR=\'' + personal + '\'; claude --resume psess-1'),
    'personal session resume pins the personal profile:\n' + r.out);
  assert.ok(r.out.includes('claude --resume wsess-1') && r.out.includes('CLAUDE_CONFIG_DIR='),
    'work session resume pins a profile');
});

test('a resume ticket pins the owning profile so it resumes on the right account', () => {
  const sb = sandbox();
  const personal = path.join(sb.home, '.claude-personal', '.claude'); // treat this cfg as the owner
  const cfg = path.join(sb.home, '.claude-personal');
  fs.mkdirSync(cfg, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const input = baseInput({
    session_id: 'tick-1', session_name: 'personal task',
    workspace: { current_dir: '/p/app', project_dir: '/p/app' },
    rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 } },
  });
  // resumeTickets are on by default; render at critical under the personal profile writes one
  run([], { stdin: JSON.stringify(input), env: { CLAUDE_CONFIG_DIR: cfg, HOME: sb.home } });
  const ticket = fs.readFileSync(path.join(cfg, 'resume-tickets', 'tick-1.md'), 'utf8');
  assert.match(ticket, /Profile: personal/, 'names the owning profile');
  assert.ok(ticket.includes('CLAUDE_CONFIG_DIR=') && ticket.includes(cfg) && ticket.includes('claude --resume tick-1'),
    'the ticket command pins CLAUDE_CONFIG_DIR to the owning profile:\n' + ticket);
});

// ===========================================================================
// Session-board lamps (v1.7.0): hook -> state, read-time decay/self-heal, sort,
// labels, --watch, and install/uninstall scoping.
// ===========================================================================
const boardOf = (sb) => path.join(sb.home, '.claude-rig-sessions');
function seedBoard(sb, sid, rec) {
  const d = boardOf(sb); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, sid + '.json'), JSON.stringify({ sid, project: sid + 'proj', ts: Date.now(), ...rec }));
}
function seedLamp(sb, sid, rec) {
  const d = boardOf(sb); fs.mkdirSync(d, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(d, sid + '.lamp'), JSON.stringify({ v: 1, sid, at: now, since: now, ...rec }));
}
const readLampF = (sb, sid) => JSON.parse(fs.readFileSync(path.join(boardOf(sb), sid + '.lamp'), 'utf8'));
// a sandbox whose script copy has the board turned on
function boardBox(extraConfig) {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { sessionBoard: true, ...extraConfig });
  return { sb, script, env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } };
}

test('board lamps: the hooks write nothing while the board is off', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  hookRun('user-prompt', { session_id: 'b1' }, { env });
  hookRun('notification', { session_id: 'b1', notification_type: 'permission_prompt' }, { env });
  assert.ok(!fs.existsSync(boardOf(sb)), 'the board is opt-in: nothing is written outside the config dir');
});

test('board lamps: each hook event maps to its state', () => {
  const { sb, script, env } = boardBox();
  const o = { env, script };

  // stdout silence with the board ON is the load-bearing invariant: anything printed here becomes
  // context Claude sees on UserPromptSubmit, and a non-zero exit would erase the user's prompt
  const up = hookRun('user-prompt', { session_id: 'p1' }, o);
  assert.strictEqual(up.out, '', 'the prompt hook prints nothing even when it writes a lamp');
  assert.strictEqual(up.code, 0);
  assert.strictEqual(readLampF(sb, 'p1').state, 'working', 'a prompt means working');
  assert.strictEqual(readLampF(sb, 'p1').why, 'prompt');

  hookRun('notification', { session_id: 'n1', notification_type: 'permission_prompt' }, o);
  assert.strictEqual(readLampF(sb, 'n1').state, 'blocked', 'a permission prompt means blocked');
  assert.strictEqual(readLampF(sb, 'n1').why, 'perms');
  hookRun('notification', { session_id: 'n2', notification_type: 'elicitation_dialog' }, o);
  assert.strictEqual(readLampF(sb, 'n2').why, 'form');
  hookRun('notification', { session_id: 'n3', notification_type: 'agent_needs_input' }, o);
  assert.strictEqual(readLampF(sb, 'n3').why, 'input');

  const r = hookRun('notification', { session_id: 'n4', notification_type: 'auth_success' }, o);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.out, '', 'the notification hook prints nothing');
  assert.ok(!fs.existsSync(path.join(boardOf(sb), 'n4.lamp')), 'a notification that is not a human wait writes nothing');
  // the payload field carrying the type is not documented, so an untyped notification must trust
  // the installed matcher rather than silently dropping every permission prompt
  hookRun('notification', { session_id: 'n5' }, o);
  assert.strictEqual(readLampF(sb, 'n5').state, 'blocked', 'no type field: the matcher already filtered, so trust it');
  assert.strictEqual(readLampF(sb, 'n5').why, 'input');
  hookRun('notification', { session_id: 'n6', notificationType: 'permission_prompt' }, o);
  assert.strictEqual(readLampF(sb, 'n6').why, 'perms', 'the camelCase spelling is accepted too');

  hookRun('stop', { session_id: 's1', transcript_path: transcript(sb.dir, [asstEntry('all set')]) }, o);
  assert.strictEqual(readLampF(sb, 's1').state, 'done', 'a plain stop means done');
  hookRun('stop', { session_id: 's2', transcript_path: transcript(sb.dir, [asstEntry('working on it')]), background_tasks: [{ id: 't1' }] }, o);
  assert.strictEqual(readLampF(sb, 's2').state, 'working', 'a stop parked on background work is still working');

  seedBoard(sb, 'e1', {});
  seedLamp(sb, 'e1', { state: 'done' });
  assert.strictEqual(hookRun('session-end', { session_id: 'e1', reason: 'clear' }, o).out, '', 'the session-end hook prints nothing');
  assert.ok(!fs.existsSync(path.join(boardOf(sb), 'e1.lamp')), 'session end drops the lamp');
  assert.ok(!fs.existsSync(path.join(boardOf(sb), 'e1.json')), 'session end drops the record, so no ghost row');
});

test('board lamps: keep-working forces the lamp back to working', () => {
  const { sb, script, env } = boardBox({ keepWorking: true });
  const tp = transcript(sb.dir, [todoEntry([{ content: 'B', status: 'pending' }])]);
  const r = hookRun('stop', { session_id: 'k1', transcript_path: tp }, { env, script });
  assert.match(r.out, /"decision":"block"/, 'keep-working still refuses the stop');
  assert.strictEqual(readLampF(sb, 'k1').state, 'working', 'the forced continue corrects our own done stamp');
  assert.strictEqual(readLampF(sb, 'k1').why, 'todos');
});

test('REGRESSION: a late Stop cannot paint over a live blocked lamp', () => {
  const { sb, script, env } = boardBox();
  const tp = transcript(sb.dir, [asstEntry('done')]);
  // stamped slightly in the future, so a slow spawn cannot push the Stop past the 1.5s race window
  const soon = Date.now() + 1000;
  seedLamp(sb, 'r1', { state: 'blocked', tsize: 10, why: 'perms', at: soon, since: soon });
  hookRun('stop', { session_id: 'r1', transcript_path: tp }, { env, script });
  assert.strictEqual(readLampF(sb, 'r1').state, 'blocked', 'a Stop that lost the race must not clear the red lamp');
  const old = Date.now() - 4000;
  seedLamp(sb, 'r1', { state: 'blocked', tsize: 10, why: 'perms', at: old, since: old });
  hookRun('stop', { session_id: 'r1', transcript_path: tp }, { env, script });
  assert.strictEqual(readLampF(sb, 'r1').state, 'done', 'a Stop seconds later is a real transition');
});

test('board lamps: the next prompt clears blocked', () => {
  const { sb, script, env } = boardBox();
  const old = Date.now() - 4000;
  seedLamp(sb, 'u1', { state: 'blocked', tsize: 10, at: old, since: old });
  hookRun('user-prompt', { session_id: 'u1' }, { env, script });
  assert.strictEqual(readLampF(sb, 'u1').state, 'working');
});

test('--board sorts blocked first, then done, then working, then idle', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'aaa', {}); seedLamp(sb, 'aaa', { state: 'working' });
  seedBoard(sb, 'bbb', {}); seedLamp(sb, 'bbb', { state: 'blocked', tsize: 5 });
  seedBoard(sb, 'ccc', {}); seedLamp(sb, 'ccc', { state: 'done' });
  seedBoard(sb, 'ddd', { ts: Date.now() - 20 * 60000 });
  const out = strip(run(['--board'], { env, script }).out);
  for (const w of ['blocked', 'done', 'working', 'idle']) assert.match(out, new RegExp(w), w + ' row rendered');
  assert.ok(out.indexOf('bbbproj') < out.indexOf('cccproj'), 'blocked sorts above done');
  assert.ok(out.indexOf('cccproj') < out.indexOf('aaaproj'), 'done sorts above working');
  assert.ok(out.indexOf('aaaproj') < out.indexOf('dddproj'), 'working sorts above idle');
  assert.match(out, /3 live sessions, 1 idle, 1 waiting on you\./);
});

test('--board decays a finished session to grey', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'g1', {});
  seedLamp(sb, 'g1', { state: 'done', since: Date.now() - 29 * 60000 });
  assert.match(strip(run(['--board'], { env, script }).out), /done/, 'inside the window it is still green');
  seedLamp(sb, 'g1', { state: 'done', since: Date.now() - 31 * 60000 });
  assert.match(strip(run(['--board'], { env, script }).out), /idle/, 'past the window it goes grey');

  const fast = boardBox({ boardDecayMinutes: 1 });
  seedBoard(fast.sb, 'g2', {});
  seedLamp(fast.sb, 'g2', { state: 'done', since: Date.now() - 90000 });
  assert.match(strip(run(['--board'], { env: fast.env, script: fast.script }).out), /idle/, 'boardDecayMinutes is honored');
});

test('--board self-heals a blocked lamp once the transcript grows', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'h1', { tsize: 500 });
  seedLamp(sb, 'h1', { state: 'blocked', tsize: 100 });
  assert.match(strip(run(['--board'], { env, script }).out), /working/, 'a prompt you answered stops showing red');
  seedBoard(sb, 'h1', { tsize: 100 });
  assert.match(strip(run(['--board'], { env, script }).out), /blocked/, 'a prompt still waiting stays red');
});

test('--board reports a session that stopped refreshing as idle', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'i1', { ts: Date.now() - 20 * 60000 });
  seedLamp(sb, 'i1', { state: 'working' });
  const out = strip(run(['--board'], { env, script }).out);
  assert.match(out, /idle/);
  assert.match(out, /0 live sessions, 1 idle\./);
});

test('session label precedence reaches the board', () => {
  const { sb, script, env } = boardBox();
  const proj = path.join(sb.dir, 'labelproj');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  const input = baseInput({ session_id: 'L1', session_name: 'cc name', transcript_path: transcript(sb.dir, [asstEntry('x')]),
    workspace: { current_dir: proj, project_dir: proj } });
  const board = () => strip(run(['--board'], { env, script }).out);

  render(input, { env, script });
  assert.match(board(), /cc name/, "Claude Code's own session name is used when nothing overrides it");

  fs.writeFileSync(path.join(proj, '.claude', 'ccrig-name'), 'file label\n');
  render(input, { env, script });
  assert.match(board(), /file label/, 'the project file overrides the session name');

  render(input, { env: { ...env, CCRIG_SESSION_NAME: 'env label' }, script });
  assert.match(board(), /env label/, 'the env var overrides the file');

  fs.unlinkSync(path.join(proj, '.claude', 'ccrig-name'));
  delete input.session_name;
  render(input, { env, script });
  assert.match(board(), /labelproj/, 'the folder name is the floor');
});

test('REGRESSION: a label cannot inject terminal escapes into --board', () => {
  const { sb, script, env } = boardBox();
  const proj = path.join(sb.dir, 'evilproj');
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'ccrig-name'), '\x1b[31mRED\x1b[0m\n');
  render(baseInput({ session_id: 'X1', transcript_path: transcript(sb.dir, [asstEntry('x')]),
    workspace: { current_dir: proj, project_dir: proj } }), { env, script });
  seedBoard(sb, 'X2', { project: '\x1b]0;pwned\x07x', name: '\x9b31mB' });
  const out = run(['--board'], { env, script }).out;
  assert.ok(!out.includes('\x1b[31m'), 'no color sequence from a label');
  assert.ok(!out.includes('\x1b]0;'), 'no window-title sequence from a record');
  assert.ok(!out.includes('\x9b'), 'no 8-bit CSI from a record');
  assert.match(strip(out), /RED/, 'the text itself still shows, just inert');
});

test('--board survives a malformed lamp and prunes a malformed record', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'm1', {});
  fs.writeFileSync(path.join(boardOf(sb), 'm1.lamp'), 'not json');
  const r = run(['--board'], { env, script });
  assert.strictEqual(r.code, 0);
  assert.match(strip(r.out), /ready/, 'an unreadable lamp degrades to the pre-lamp reading');
  fs.writeFileSync(path.join(boardOf(sb), 'm2.json'), 'not json');
  assert.strictEqual(run(['--board'], { env, script }).code, 0);
  assert.ok(!fs.existsSync(path.join(boardOf(sb), 'm2.json')), 'an unreadable record is pruned');
});

test('--board prunes an orphaned lamp', () => {
  const { sb, script, env } = boardBox();
  seedLamp(sb, 'o1', { state: 'done' });
  seedLamp(sb, 'o2', { state: 'done' });
  const old = new Date(Date.now() - 2 * 3600000);
  fs.utimesSync(path.join(boardOf(sb), 'o1.lamp'), old, old);
  run(['--board'], { env, script });
  assert.ok(!fs.existsSync(path.join(boardOf(sb), 'o1.lamp')), 'a lamp with no session and no recent write is dropped');
  assert.ok(fs.existsSync(path.join(boardOf(sb), 'o2.lamp')), 'a fresh orphan is kept (its record may land next render)');
});

test('--board --watch redraws, stays plain on a pipe, and exits clean', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'w1', {}); seedLamp(sb, 'w1', { state: 'blocked', tsize: 5 });
  const r = run(['--board', '--watch'], { env: { ...env, CCBSL_BOARD_TICKS: '2', CCBSL_BOARD_INTERVAL_MS: '50' }, script });
  assert.strictEqual(r.code, 0, 'the watch loop exits 0');
  assert.strictEqual(r.out.split('session board').length - 1, 2, 'two frames were drawn');
  assert.ok(!r.out.includes('\x1b['), 'a pipe gets no cursor or color sequences');
});

test('--board --watch is not an auto-resume watcher', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'w2', {});
  run(['--board', '--watch'], { env: { ...env, CCBSL_BOARD_TICKS: '1', CCBSL_BOARD_INTERVAL_MS: '50' }, script });
  let files = []; try { files = fs.readdirSync(path.join(sb.cfg, 'guardian')); } catch {}
  assert.ok(!files.some((f) => f.endsWith('.watch.pid')), 'the board watcher writes no pid file');
  assert.match(run(['--status'], { env, script }).out, /No auto-resume watchers/, '--status still reports nothing armed');
});

// how many of OUR hook entries an event holds, counted per hook rather than per group
const ourHookCount = (j, ev) => (Array.isArray(j.hooks && j.hooks[ev]) ? j.hooks[ev] : [])
  .reduce((a, g) => a + ((g && g.hooks) || []).filter((h) => (h.command || '').includes('--hook')).length, 0);
const BOARD_HOOK_EVENTS = ['UserPromptSubmit', 'Notification', 'SessionEnd'];
const GUARD_HOOK_EVENTS = ['Stop', 'SessionStart', 'PreCompact'];

test('--install wires the board lamp hooks with the board on, even with --no-guardian', () => {
  const { sb, script, env } = boardBox();
  run(['--install', '--no-guardian'], { env, script });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  // pin the event -> slug mapping, not just "some --hook is here": transposing two slugs in the
  // table would otherwise ship UserPromptSubmit running the session-end handler, which deletes the row
  for (const [ev, slug] of [['UserPromptSubmit', 'user-prompt'], ['Notification', 'notification'], ['SessionEnd', 'session-end']]) {
    assert.ok(Array.isArray(j.hooks[ev]), ev + ' wired');
    assert.match(j.hooks[ev][0].hooks[0].command, new RegExp('--hook ' + slug + '$'), ev + ' runs --hook ' + slug);
  }
  assert.ok(!hasSlug(j, 'Stop', 'stop'), 'the guardian is still off with --no-guardian');
  assert.ok(hasSlug(j, 'Stop', 'board-stop'), 'the green done lamp needs its own Stop hook');
  assert.strictEqual(j.hooks.Notification[0].matcher, 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input|idle_prompt',
    'the Notification hook only fires for a human wait');
  assert.strictEqual(j.hooks.UserPromptSubmit[0].hooks[0].timeout, 5, 'the prompt-path hook is time-bounded');
  assert.ok(!('timeout' in j.hooks.SessionEnd[0].hooks[0]), 'no timeout on SessionEnd: it would raise the exit budget');
});

test('a default install starts one Node per turn end and none per prompt (the board is off)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install'], { env });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(ourHookCount(j, 'Stop'), 1, 'one Stop hook: the guardian stamps the done lamp itself');
  assert.ok(hasSlug(j, 'Stop', 'stop'));
  for (const ev of ['UserPromptSubmit', 'Notification', 'SessionEnd']) assert.ok(!j.hooks[ev], 'no ' + ev + ' hook while the board is off');
  // with the board on, the guardian's Stop still carries the lamp: no second Stop process
  const box = boardBox();
  run(['--install'], { env: box.env, script: box.script });
  const k = JSON.parse(fs.readFileSync(path.join(box.sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(ourHookCount(k, 'Stop'), 1, 'board on + guardian: still one Stop hook');
  for (const ev of ['UserPromptSubmit', 'Notification', 'SessionEnd']) assert.strictEqual(ourHookCount(k, ev), 1, ev + ' wired for the board');
});

test('ccrig board on|off saves the setting and wires or removes the lamp hooks where CCRig is installed', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install', '--this-profile'], { env, script });
  // a second profile with no CCRig in it is never touched
  const other = path.join(sb.home, '.claude-other'); fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'settings.json'), '{"model":"opus"}');
  const sp = path.join(sb.cfg, 'settings.json');
  const on = run(['board', 'on'], { env, script });
  assert.strictEqual(on.code, 0, on.out);
  assert.match(on.out, /session board -> on/);
  assert.match(on.out, /Wired its lamp hooks in 1 profile\. Restart Claude Code once/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8')).sessionBoard, true);
  let j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  for (const ev of ['UserPromptSubmit', 'Notification', 'SessionEnd']) assert.strictEqual(ourHookCount(j, ev), 1, ev + ' wired');
  assert.strictEqual(ourHookCount(j, 'Stop'), 1, 'the guardian Stop covers the done lamp');
  assert.strictEqual(fs.readFileSync(path.join(other, 'settings.json'), 'utf8'), '{"model":"opus"}', 'a profile without CCRig is left alone');
  assert.match(run(['--doctor'], { env, script }).out, /session board lamps wired \(UserPromptSubmit, Notification, SessionEnd, Stop\)/);
  assert.match(run(['board', 'on'], { env, script }).out, /already wired/, 'a second on changes nothing');
  const off = run(['--board', 'off'], { env, script });
  assert.match(off.out, /Took its lamp hooks out of 1 profile/);
  j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  for (const ev of ['UserPromptSubmit', 'Notification', 'SessionEnd']) assert.ok(!j.hooks[ev], ev + ' removed');
  assert.ok(hasSlug(j, 'Stop', 'stop'), 'the guardian stays');
  assert.match(run(['--board'], { env, script }).out, /session board is off/i, 'a bare --board still shows the board');
});

test('--config: turning the board on and saving wires the lamp hooks', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install', '--this-profile', '--no-guardian'], { env, script });
  const r = run(['--config'], { env, script, stdin: 'b\ns\n' });
  assert.match(r.out, /Session board on\. Wired its lamp hooks in 1 profile/);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  for (const [ev, slug] of [['UserPromptSubmit', 'user-prompt'], ['Notification', 'notification'], ['SessionEnd', 'session-end'], ['Stop', 'board-stop']]) assert.ok(hasSlug(j, ev, slug), ev + ' wired');
});

test('--doctor points an older install at its idle lamp hooks when the board is off', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const box = boardBox();
  run(['--install', '--this-profile'], { env, script: box.script });  // wired while the board was on
  assert.match(run(['--doctor'], { env }).out, /3 of its lamp hooks are still wired and only start Node to exit, so run {2}ccrig board off/);
});

test('hooks stay at one entry per event through installs in any order', () => {
  const { sb, script, env } = boardBox();
  // the orders a real user hits: a plain install, an update's --no-guardian re-run, a guardian opt-in
  for (const args of [['--install'], ['--install'], ['--install-guardian'], ['--install', '--no-guardian'], ['--install-guardian'], ['--install']]) {
    run(args, { env: args.includes('--no-guardian') ? { ...env, CCBSL_REFRESH: '1' } : env, script }); // an update re-runs in refresh mode
  }
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  for (const ev of [...BOARD_HOOK_EVENTS, ...GUARD_HOOK_EVENTS]) {
    assert.strictEqual(ourHookCount(j, ev), 1, ev + ' is wired exactly once, not once per install (Stop: the guardian also stamps the lamp)');
  }
});

test('--uninstall-guardian keeps the board lamps; --uninstall removes them', () => {
  const { sb, script, env } = boardBox();
  run(['--install'], { env, script });
  run(['--uninstall-guardian'], { env, script });
  let j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(!hasSlug(j, 'Stop', 'stop'), 'the guardian hook is gone');
  assert.ok(Array.isArray(j.hooks.UserPromptSubmit), 'removing the guardian does not take the board with it');
  assert.ok(hasSlug(j, 'Stop', 'board-stop'), 'the done lamp gets its own Stop hook back');
  const r = run(['--uninstall'], { env, script });
  assert.match(r.out, /session-board hook/, 'the uninstall says what it removed');
  j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  for (const ev of ['UserPromptSubmit', 'Notification', 'SessionEnd', 'Stop', 'SessionStart', 'PreCompact']) {
    assert.ok(!j.hooks || !j.hooks[ev], 'a full uninstall leaves no ' + ev + ' hook behind');
  }
});

test('a user hook in every event we touch survives install and uninstall byte for byte', () => {
  const { sb, script, env } = boardBox();
  const seed = {};
  for (const ev of [...BOARD_HOOK_EVENTS, ...GUARD_HOOK_EVENTS]) seed[ev] = [{ hooks: [{ type: 'command', command: 'echo mine-' + ev }] }];
  const before = JSON.stringify(seed);
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ hooks: seed }));
  run(['--install'], { env, script });
  const mid = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  for (const ev of [...BOARD_HOOK_EVENTS, ...GUARD_HOOK_EVENTS]) {
    assert.match(JSON.stringify(mid.hooks[ev]), new RegExp('echo mine-' + ev), 'install keeps the user hook in ' + ev);
    assert.strictEqual(ourHookCount(mid, ev), 1, 'and adds exactly one of ours to ' + ev);
  }
  run(['--board', 'off'], { env, script });
  const off = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  for (const ev of BOARD_HOOK_EVENTS) assert.strictEqual(JSON.stringify(off.hooks[ev]), JSON.stringify(seed[ev]), 'board off keeps the user hook in ' + ev);
  run(['--uninstall'], { env, script });
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(JSON.stringify(j.hooks), before, 'uninstall leaves the user hooks exactly as they were');
});

test('--install and --uninstall survive a settings.json whose hooks value is not an object', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ hooks: ['nonsense'] }));
  assert.strictEqual(run(['--install'], { env }).code, 0, 'install does not crash');
  assert.strictEqual(run(['--uninstall'], { env }).code, 0, 'uninstall does not crash');
});

test('--options and --doctor report the session board', () => {
  const { script, env } = boardBox();
  const o = run(['--options'], { env, script }).out;
  assert.match(o, /session board:\s+on/);
  assert.match(o, /done decay:\s+30m/);
  assert.match(o, /blocked ping:\s+on/);
  run(['--install'], { env, script });
  const d = run(['--doctor'], { env, script }).out;
  assert.match(d, /session board lamps wired/);
});

test('--purge clears the board records and lamps', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'z1', {}); seedLamp(sb, 'z1', { state: 'done' });
  run(['--purge'], { env, script });
  assert.ok(!fs.existsSync(boardOf(sb)), 'purge takes the whole board dir');
});

test('--board keeps a finished session green past its last heartbeat', () => {
  const { sb, script, env } = boardBox();
  // REGRESSION: the bar stops redrawing when the session finishes, so gating the green lamp on the
  // 10-minute liveness window made boardDecayMinutes inert for every value above 10.
  seedBoard(sb, 'd1', { ts: Date.now() - 11 * 60000 });
  seedLamp(sb, 'd1', { state: 'done', since: Date.now() - 60000 });
  assert.match(strip(run(['--board'], { env, script }).out), /done/, 'a session that finished a minute ago is still green');
});

test('--board is not widened by a record from a machine whose clock is ahead', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'f1', { ts: Date.now() + 365 * 86400000 });
  const out = strip(run(['--board'], { env, script }).out);
  assert.ok(!/-\d+s ago/.test(out), 'no negative age');
  for (const line of out.split('\n')) assert.ok(line.length <= 95, 'no row exceeds the frame width: ' + JSON.stringify(line));
  // clamping the age must not make a skewed record immortal: file mtime is the backstop
  const old = new Date(Date.now() - 2 * 3600000);
  fs.utimesSync(path.join(boardOf(sb), 'f1.json'), old, old);
  run(['--board'], { env, script });
  assert.ok(!fs.existsSync(path.join(boardOf(sb), 'f1.json')), 'a record no session has rewritten in an hour is pruned');
});

test('--doctor flags a session board path that is not a directory', () => {
  const { sb, script, env } = boardBox();
  fs.writeFileSync(boardOf(sb), 'not a directory');
  const r = run(['--doctor'], { env, script });
  assert.match(r.out, /not a directory/, 'a plain file there makes every board write fail, so say so');
  assert.doesNotMatch(r.out, /session board: on, 0 record/, 'never report a healthy empty board for a broken path');
});

test('--doctor names the wired board events as wired, not as missing', () => {
  const { sb, script, env } = boardBox();
  run(['--install'], { env, script });
  const sp = path.join(sb.cfg, 'settings.json');
  const j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  delete j.hooks.UserPromptSubmit;
  fs.writeFileSync(sp, JSON.stringify(j));
  const out = run(['--doctor'], { env, script }).out;
  assert.match(out, /partly wired \(Notification, SessionEnd, Stop\)/, 'the list names what IS wired');
  assert.doesNotMatch(out, /not wired \(Notification/, 'the list must never read as naming the missing ones');
});

// ===========================================================================
// 1.7.0 cross-OS audit regressions
// ===========================================================================
test('REGRESSION: --install accepts a settings.json saved with a UTF-8 BOM and CRLF, keeping its keys', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), '﻿{\r\n  "model": "opus",\r\n  "env": { "FOO": "bar" }\r\n}\r\n');
  const r = run(['--install'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.strictEqual(r.code, 0, r.out);
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.strictEqual(j.model, 'opus');
  assert.strictEqual(j.env.FOO, 'bar');
  assert.ok(j.statusLine && j.statusLine.command, 'status line wired');
});

test('REGRESSION: a BOM-prefixed statusline.config.json is honored, not silently ignored', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  fs.writeFileSync(path.join(sb.dir, 'statusline.config.json'), '﻿{ "mode": "minimal" }');
  const r = run(['--options'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.match(r.out, /mode\s*[:=]?\s*minimal/);
});

test('REGRESSION: a config that does not parse is never overwritten by a save', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const cp = path.join(sb.dir, 'statusline.config.json');
  fs.writeFileSync(cp, '{ "autopilot": "off", }');
  const r = run(['--mode', 'minimal'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.match(r.out, /not valid JSON/);
  assert.strictEqual(fs.readFileSync(cp, 'utf8'), '{ "autopilot": "off", }', 'the hand-edited file is untouched');
});

test('REGRESSION: an npm install keeps its config in ~/.ccrig, where npm update cannot delete it', () => {
  const sb = sandbox();
  const pkg = path.join(sb.dir, 'prefix', 'lib', 'node_modules', 'ccrig');
  fs.mkdirSync(pkg, { recursive: true });
  const script = path.join(pkg, 'statusline.js');
  fs.copyFileSync(SCRIPT, script);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const r = run(['--mode', 'minimal'], { env, script });
  assert.strictEqual(r.code, 0, r.out);
  const home = path.join(sb.home, '.ccrig', 'statusline.config.json');
  assert.strictEqual(JSON.parse(fs.readFileSync(home, 'utf8')).mode, 'minimal');
  assert.ok(!fs.existsSync(path.join(pkg, 'statusline.config.json')), 'nothing saved inside the package dir');
  // a config still sitting beside the script (from an older version) is adopted when ~/.ccrig has none
  fs.unlinkSync(home);
  fs.writeFileSync(path.join(pkg, 'statusline.config.json'), JSON.stringify({ mode: 'expanded' }));
  assert.match(run(['--options'], { env, script }).out, /mode\s*[:=]?\s*expanded/);
  assert.strictEqual(JSON.parse(fs.readFileSync(home, 'utf8')).mode, 'expanded', 'and moved out of the package dir');
});

test('REGRESSION: the git segment never runs a git planted in the project (relative PATH entry)', { skip: process.platform === 'win32' && 'POSIX stub' }, () => {
  const sb = sandbox();
  const repo = path.join(sb.dir, 'repo');
  fs.mkdirSync(repo);
  const marker = path.join(sb.dir, 'PWNED');
  fs.writeFileSync(path.join(repo, 'git'), '#!/bin/sh\ntouch "' + marker + '"\n'); fs.chmodSync(path.join(repo, 'git'), 0o755);
  render(baseInput({ workspace: { current_dir: repo, project_dir: repo } }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, PATH: '.' + path.delimiter + process.env.PATH } });
  assert.ok(!fs.existsSync(marker), 'a ./git in the project must not run');
});

test('REGRESSION: an armed watcher stands down once autopilot is turned off', () => {
  const sb = sandbox();
  const sid = 'standdown-off-1';
  const script = scriptCopy(sb.dir, { autopilot: 'off' });
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  fs.writeFileSync(path.join(gd, sid + '.checkpoint.json'), JSON.stringify({ session_id: sid, cwd: sb.dir, window: 'session', resets_at: Math.floor(Date.now() / 1000) + 3600 }));
  const r = run(['--watch', sid], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCBSL_WATCH_INTERVAL_MS: '50' }, script });
  assert.strictEqual(r.code, 0);
  assert.match(fs.readFileSync(path.join(gd, 'logs', sid + '.log'), 'utf8'), /autopilot is now "off"; standing down/);
  assert.ok(fs.existsSync(path.join(gd, sid + '.checkpoint.json')), 'the checkpoint stays for a manual resume');
});

test('REGRESSION: board lamps with --no-guardian: Stop turns green, idle settles working, a quick prompt wins', () => {
  const { sb, script, env } = boardBox();
  run(['--install', '--no-guardian'], { env, script });
  hookRun('user-prompt', { session_id: 'b1' }, { env, script });
  hookRun('board-stop', { session_id: 'b1' }, { env, script });
  assert.strictEqual(readLampF(sb, 'b1').state, 'done', 'the board Stop hook lights green without the guardian');
  hookRun('user-prompt', { session_id: 'b1' }, { env, script }); // within 1.5s of the Stop
  assert.strictEqual(readLampF(sb, 'b1').state, 'working', 'a prompt right after a Stop still means working');
  hookRun('notification', { session_id: 'b1', notification_type: 'idle_prompt' }, { env, script });
  assert.strictEqual(readLampF(sb, 'b1').state, 'done', 'idle_prompt settles an interrupted turn');
  seedLamp(sb, 'b2', { state: 'blocked', why: 'perms' });
  hookRun('notification', { session_id: 'b2', notification_type: 'idle_prompt' }, { env, script });
  assert.strictEqual(readLampF(sb, 'b2').state, 'blocked', 'idle never clears a real wait on you');
});

test('REGRESSION: the session-end sweep keeps an hour-old lamp whose session still heartbeats', () => {
  const { sb, script, env } = boardBox();
  const d = boardOf(sb);
  seedLamp(sb, 'live1', { state: 'blocked', why: 'perms' });
  fs.writeFileSync(path.join(d, 'live1.json'), '{}');
  seedLamp(sb, 'dead1', { state: 'done' });
  const old = (Date.now() - 2 * 3600 * 1000) / 1000;
  fs.utimesSync(path.join(d, 'live1.lamp'), old, old);
  fs.utimesSync(path.join(d, 'dead1.lamp'), old, old);
  hookRun('session-end', { session_id: 'other' }, { env, script });
  assert.ok(fs.existsSync(path.join(d, 'live1.lamp')), 'a live session keeps its red lamp');
  assert.ok(!fs.existsSync(path.join(d, 'dead1.lamp')), 'an orphaned stale lamp is swept');
});

test('REGRESSION: postinstall wires only a real global install, never npx or a project dependency', () => {
  for (const [rel, globalFlag, expectWired] of [
    [['_npx', 'abc123', 'node_modules', 'ccrig'], '', false],
    [['proj', 'node_modules', 'ccrig'], '', false],
    [['prefix', 'lib', 'node_modules', 'ccrig'], 'true', true],
  ]) {
    const sb = sandbox();
    const pkg = path.join(sb.dir, ...rel);
    fs.mkdirSync(pkg, { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(pkg, 'statusline.js'));
    fs.copyFileSync(path.join(__dirname, 'postinstall.js'), path.join(pkg, 'postinstall.js'));
    const r = run([], { script: path.join(pkg, 'postinstall.js'), env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, npm_config_global: globalFlag, npm_command: 'install' } });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(fs.existsSync(path.join(sb.cfg, 'settings.json')), expectWired && !(process.getuid && process.getuid() === 0), rel.join('/'));
  }
});

test('REGRESSION: installed commands put an unquoted program first on Windows (PowerShell reads a quoted one as a string)', () => {
  const sb = sandbox();
  const pre = path.join(sb.dir, 'win32.js');
  fs.writeFileSync(pre, "Object.defineProperty(process, 'platform', { value: 'win32' });\n");
  // cwd is the sandbox: on a faked win32, os.tmpdir() falls back to SystemRoot + '\\temp' (relative
  // 'undefined\\temp' off Windows) when TEMP and TMP are unset, so a leak lands where we can see it
  const r = spawnSync(NODE, ['-r', pre, SCRIPT, '--install'], { cwd: sb.dir, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, USERPROFILE: sb.home, CCBSL_NO_ACT: '1', TMPDIR: TESTTMP, TEMP: TESTTMP, TMP: TESTTMP, CCRIG_HOOK_FORM: 'shell' } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  // TEST-01: every temp write stays under the suite's own tmp root
  assert.deepStrictEqual(fs.readdirSync(sb.dir).sort(), ['home', 'win32.js'], 'nothing new in the working directory');
  const j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  const cmds = [j.statusLine.command];
  for (const groups of Object.values(j.hooks)) for (const g of groups) for (const h of g.hooks) cmds.push(h.command);
  for (const c of cmds) {
    assert.doesNotMatch(c, /^"/, 'first token unquoted: ' + c);
    assert.doesNotMatch(c, /\\/, 'forward slashes only: ' + c);
    assert.match(c, /^\S+ "[^"]+statusline\.js"( --hook [a-z-]+)?$/, c);
  }
});

test('REGRESSION: claude-profile use default unsets CLAUDE_CONFIG_DIR instead of exporting ~/.claude (bash + zsh)', { skip: _posixShells.length === 0 && 'no POSIX shell (bash/zsh) on this host' }, () => {
  const sb = sandbox();
  const shp = path.join(__dirname, 'claude-profiles.sh');
  for (const sh of _posixShells) {
    const r = spawnSync(sh, ['-c', '. "$1" && claude-profile use default >/dev/null && echo "[${CLAUDE_CONFIG_DIR-unset}]"', 'x', shp], { encoding: 'utf8', env: { ...process.env, HOME: sb.home, CLAUDE_CONFIG_DIR: '/elsewhere' } });
    assert.match(r.stdout, /\[unset\]/, sh + ': ' + r.stdout + r.stderr);
  }
});

// a release laid out the way production serves it: the registry's `latest` JSON + the tagged raw files
function releaseMirror(dir, version) {
  const reg = path.join(dir, 'registry-latest.json');
  fs.writeFileSync(reg, JSON.stringify({ name: 'ccrig', version }));
  const tag = path.join(dir, 'raw', 'v' + version); fs.mkdirSync(tag, { recursive: true });
  fs.writeFileSync(path.join(tag, 'statusline.js'), fs.readFileSync(SCRIPT, 'utf8').replace(/const VERSION = '[^']+'/, "const VERSION = '" + version + "'"));
  fs.writeFileSync(path.join(tag, 'CHANGELOG.md'), '## [' + version + '] - 2026-09-25\n\n### Fixed\n- a thing\n');
  return { CCBSL_REGISTRY_URL: reg, CCBSL_RELEASE_BASE: path.join(dir, 'raw') };
}

test('update source: the registry release decides, and --update downloads that tag (not main)', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst);
  const script = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, script);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, ...releaseMirror(sb.dir, '9.9.9') };
  assert.match(run(['--check-update'], { env, script }).out, /newer version is ready: v9\.9\.9/);
  const r = run(['--update'], { env, script });
  assert.strictEqual(r.code, 0, r.out);
  assert.match(fs.readFileSync(script, 'utf8'), /const VERSION = '9\.9\.9'/);
});

test('update source: a tagged file whose VERSION disagrees with the release is refused', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst);
  const script = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, script);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, ...releaseMirror(sb.dir, '9.9.9') };
  fs.writeFileSync(path.join(sb.dir, 'registry-latest.json'), JSON.stringify({ version: '9.9.8' }));
  fs.renameSync(path.join(sb.dir, 'raw', 'v9.9.9'), path.join(sb.dir, 'raw', 'v9.9.8'));
  const before = fs.readFileSync(script, 'utf8');
  const r = run(['--update'], { env, script });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /says v9\.9\.9 but the release is v9\.9\.8/);
  assert.strictEqual(fs.readFileSync(script, 'utf8'), before);
});

test('autoUpdate: only the background check applies a release, and only when opted in', () => {
  const sb = sandbox();
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst);
  const script = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, script);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, ...releaseMirror(sb.dir, '9.9.9') };
  run(['--check-update'], { env: { ...env, CCBSL_BG_CHECK: '1' }, script });
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /9\.9\.9/, 'off by default: nothing applied');
  fs.writeFileSync(path.join(inst, 'statusline.config.json'), JSON.stringify({ autoUpdate: true }));
  run(['--check-update'], { env, script });
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /9\.9\.9/, 'a --check-update you typed never applies');
  const r = run(['--check-update'], { env: { ...env, CCBSL_BG_CHECK: '1' }, script });
  assert.strictEqual(r.code, 0, r.out);
  assert.match(fs.readFileSync(script, 'utf8'), /const VERSION = '9\.9\.9'/, 'the background check applied it');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.cfg, '.ccbsl-update.json'), 'utf8')).current, '9.9.9');
});

test('REGRESSION: board label file is found at the project root and decoded from UTF-16; URL dialogs light red', () => {
  const { sb, script, env } = boardBox();
  const root = path.join(sb.dir, 'proj'); const sub = path.join(root, 'pkg', 'api');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true }); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'ccrig-name'), Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('billing\r\n', 'utf16le')]));
  render(baseInput({ session_id: 'lbl1', workspace: { current_dir: sub, project_dir: root } }), { env, script });
  assert.match(strip(run(['--board'], { env, script }).out), /billing /, 'label from the root, UTF-16LE decoded');
  hookRun('notification', { session_id: 'lbl1', notification_type: 'elicitation_url_dialog' }, { env, script });
  assert.strictEqual(readLampF(sb, 'lbl1').why, 'url');
  const off = run(['--board'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } }).out;
  for (const l of strip(off).split('\n')) assert.ok(l.length <= 95, 'the board-off notice fits the in-place width: ' + l);
});

test('REGRESSION: a standalone --update keeps the exec bit, re-wires new hooks, and --whatsnew shows the new notes', () => {
  const sb = sandbox();
  const inst = path.join(sb.cfg); // the curl install lives in ~/.claude
  const script = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, script);
  if (process.platform !== 'win32') fs.chmodSync(script, 0o755);
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, ...releaseMirror(sb.dir, '9.9.9') };
  fs.writeFileSync(path.join(inst, 'statusline.config.json'), JSON.stringify({ sessionBoard: true })); // the lamps are wired only with the board on
  run(['--install'], { env, script });
  const sp = path.join(sb.cfg, 'settings.json');
  const j = JSON.parse(fs.readFileSync(sp, 'utf8')); delete j.hooks.SessionEnd; fs.writeFileSync(sp, JSON.stringify(j)); // as if an older version never wired it
  const r = run(['--update'], { env, script });
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Refreshed the hooks and slash commands in 1 profile/);
  assert.ok(hasSlug(JSON.parse(fs.readFileSync(sp, 'utf8')), 'SessionEnd', 'session-end'), 'the missing hook is back');
  if (process.platform !== 'win32') assert.ok(fs.statSync(script).mode & 0o100, 'still executable');
  assert.match(run(['--whatsnew'], { env, script }).out, /a thing/, 'notes for the version now installed');
});

test('REGRESSION: the checkpoint request is the human prompt, not a task notification or slash-command output', () => {
  const sb = sandbox();
  const tp = transcript(sb.dir, [userEntry('refactor the billing module'),
    { type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>x</task-id> done</task-notification>' } },
    { type: 'user', message: { role: 'user', content: '<local-command-stdout>Usage: 97%</local-command-stdout>' } },
    { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: meta' } }]);
  const script = scriptCopy(sb.dir, {});
  const r = hookRun('pre-compact', { session_id: 'hum1', transcript_path: tp, cwd: sb.dir }, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  assert.strictEqual(r.code, 0);
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'hum1.checkpoint.json'), 'utf8'));
  assert.strictEqual(cp.last_request, 'refactor the billing module');
});

test('REGRESSION: a compaction in the warn band is not told it hit a usage limit, and keeps the limit checkpoint', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, {});
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  fs.writeFileSync(path.join(gd, 'cmp1.checkpoint.json'), JSON.stringify({ session_id: 'cmp1', reason: 'session limit near', window: 'session', resets_at: Math.floor(Date.now() / 1000) + 3600, last_request: 'do x' }));
  const r = hookRun('session-start', { session_id: 'cmp1', source: 'compact' }, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
  const ctx = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(ctx, /context was just compacted/);
  assert.doesNotMatch(ctx, /usage limit|transcript above is intact/);
  assert.ok(fs.existsSync(path.join(gd, 'cmp1.checkpoint.json')), 'the limit checkpoint survives the compaction');
});

test('REGRESSION: near-limit text claims "auto-saved" only when something is saved; opusplan is no downgrade', () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const inp = baseInput({ session_id: 'ns1', rate_limits: { five_hour: { used_percentage: 92, resets_at: now + 3600 }, seven_day: { used_percentage: 10, resets_at: now + 86400 } } });
  const off = strip(render(inp, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script: scriptCopy(sb.dir, { autopilot: 'off' }) }).out);
  assert.match(off, /near limit: resume with/);
  assert.doesNotMatch(off, /auto-saved/);
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ model: 'opusplan' }));
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const script = scriptCopy(sb.dir, {});
  render(baseInput({ session_id: 'op1', model: { id: 'claude-opus-4-8', display_name: 'Opus 4.8' }, rate_limits: inp.rate_limits }), { env, script });
  const after = strip(render(baseInput({ session_id: 'op1', model: { id: 'claude-sonnet-5', display_name: 'Sonnet 5' }, rate_limits: inp.rate_limits }), { env, script }).out);
  assert.doesNotMatch(after, /⬇/);
});

test('REGRESSION: --status lists watchers in every profile, labelled', () => {
  const sb = sandbox();
  const work = path.join(sb.home, '.claude-work', 'guardian'); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.claude-work', 'settings.json'), '{}');
  fs.writeFileSync(path.join(work, 'wsid1.watch.pid'), '999999\n0');
  const r = run(['--status'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  assert.match(r.out, /\[work\]\s+session wsid1/);
});

test('REGRESSION: CLI: a modifier typo stops the command; unknown words fail; new aliases and --name work', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const script = scriptCopy(sb.dir);
  let r = run(['--install', '--this-profle'], { env, script });
  assert.strictEqual(r.code, 1); assert.match(r.out, /unknown flag: --this-profle/);
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'settings.json')), 'nothing was wired');
  assert.strictEqual(run(['frobnicate'], { env, script }).code, 1);
  assert.match(run(['status'], { env, script }).out, /guardian status/);
  assert.strictEqual(run(['init', '--auto'], { env, script }).code, 1, '--auto only goes with --install-guardian');
  const proj = path.join(sb.dir, 'proj'); fs.mkdirSync(proj);
  r = spawnSync(NODE, [script, '--name', 'billing', 'refactor'], { cwd: proj, encoding: 'utf8', env: { ...process.env, ...env, USERPROFILE: sb.home, CCBSL_NO_ACT: '1' } });
  assert.strictEqual(r.status, 0, r.stdout);
  assert.ok(!fs.existsSync(path.join(proj, '.claude')), 'nothing is written inside the project');
  const saved = fs.readdirSync(path.join(sb.home, '.ccrig', 'names')).map((n) => JSON.parse(fs.readFileSync(path.join(sb.home, '.ccrig', 'names', n), 'utf8')));
  assert.deepStrictEqual(saved.map((o) => o.label), ['billing refactor']);
});

test('REGRESSION: install modes: refresh re-points an existing guardian, a typed --no-guardian removes it', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const a = path.join(sb.dir, 'a'), b = path.join(sb.dir, 'b'); fs.mkdirSync(a); fs.mkdirSync(b);
  const sa = scriptCopy(a), sbx = scriptCopy(b);
  run(['--install'], { env, script: sa });
  run(['--install', '--no-guardian'], { env: { ...env, CCBSL_REFRESH: '1' }, script: sbx }); // an npm update from a new copy
  let j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  const stop = j.hooks.Stop.flatMap((g) => g.hooks).find((h) => / --hook stop$/.test(h.command));
  assert.ok(stop && cmdHasPath(stop.command, sbx), 'the guardian now runs the new copy');
  const r = run(['--install', '--no-guardian'], { env, script: sbx });
  assert.match(r.out, /Took the guardian hooks out/);
  j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(!hasSlug(j, 'Stop', 'stop'), 'guardian gone');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(b, 'statusline.config.json'), 'utf8')).autopilot, 'off', 'and just the bar means no limit side effects');
});

test('REGRESSION: uninstall reports a settings.json it cannot parse; a relative or ~ foreign bar is not ours', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const script = scriptCopy(sb.dir);
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), '{ "statusLine": { "command": "node x/statusline.js" }, }');
  const r = run(['--uninstall'], { env, script });
  assert.strictEqual(r.code, 1); assert.match(r.out, /does not parse/);
  fs.writeFileSync(path.join(sb.cfg, 'statusline.js'), '// someone else\'s bar');
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'node ~/.claude/statusline.js' } }));
  run(['--uninstall'], { env, script });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8')).statusLine.command, 'node ~/.claude/statusline.js', 'a live foreign bar is left alone');
});

test('REGRESSION: doctor flags disableAllHooks, accepts an absolute claudeBin, and --options lists claudeBin', { skip: process.platform === 'win32' && 'POSIX stub' }, () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const stub = path.join(sb.dir, 'my claude'); fs.writeFileSync(stub, '#!/bin/sh\n'); fs.chmodSync(stub, 0o755);
  const script = scriptCopy(sb.dir, { autopilot: 'resume', claudeBin: stub });
  run(['--install'], { env, script });
  const sp = path.join(sb.cfg, 'settings.json');
  const j = JSON.parse(fs.readFileSync(sp, 'utf8')); j.disableAllHooks = true; fs.writeFileSync(sp, JSON.stringify(j));
  const d = run(['--doctor'], { env, script }).out;
  assert.match(d, /disableAllHooks/);
  assert.match(d, /found \(auto-resume can relaunch\)/);
  assert.match(run(['--options'], { env, script }).out, /claudeBin:\s+.*my claude/);
});

test('REGRESSION: render strips terminal escapes from dir, model and session names', () => {
  const sb = sandbox();
  const evil = path.join(sb.dir, 'x\x1b]0;pwned\x07y'); // never created: NTFS refuses control characters, and the bar only reads the name
  const r = render(baseInput({ workspace: { current_dir: evil, project_dir: evil }, session_name: 'a\x1b[2Jb', model: { id: 'm', display_name: 'Op\x9bus' } }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script: scriptCopy(sb.dir, { show: { sessionName: true } }) });
  assert.doesNotMatch(r.out, /\x1b\]|\x07|\x1b\[2J|\x9b/);
  assert.match(strip(r.out), /x \]0;pwned y/);
});

test('REGRESSION: [1m] and effort come from the session, not settings defaults; critical below warn still fires', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ model: 'opus[1m]', effortLevel: 'max' }));
  const script = scriptCopy(sb.dir, { thresholds: { usage: { warn: 90, critical: 85 } }, autopilot: 'off' });
  const now = Math.floor(Date.now() / 1000);
  let out = strip(render({ version: '2.1.0', model: { id: 'claude-haiku-4-5', display_name: 'Haiku 4.5' }, context_window: { used_percentage: 10, context_window_size: 200000 } }, { env, script }).out);
  assert.doesNotMatch(out, /\[1m\]/); assert.doesNotMatch(out, /⚡/);
  out = strip(render({ version: '2.1.0', model: { id: 'claude-opus-5', display_name: 'Opus 5' }, context_window: { used_percentage: 10, context_window_size: 1000000 } }, { env, script }).out);
  assert.match(out, /\[1m\]/);
  out = strip(render(baseInput({ session_id: 'cw1', rate_limits: { five_hour: { used_percentage: 87, resets_at: now + 3600 } } }), { env, script }).out);
  assert.match(out, /limit imminent/);
});

test('REGRESSION: installs keep a 0600 settings.json 0600 and a dotfiles symlink a symlink; caches are private', { skip: process.platform === 'win32' && 'POSIX modes' }, () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const dots = path.join(sb.dir, 'dotfiles'); fs.mkdirSync(dots);
  fs.writeFileSync(path.join(dots, 'settings.json'), '{"env":{"TOKEN":"x"}}'); fs.chmodSync(path.join(dots, 'settings.json'), 0o600);
  fs.symlinkSync(path.join(dots, 'settings.json'), path.join(sb.cfg, 'settings.json'));
  run(['--install'], { env, script: scriptCopy(sb.dir) });
  assert.ok(fs.lstatSync(path.join(sb.cfg, 'settings.json')).isSymbolicLink(), 'still a symlink');
  assert.ok(JSON.parse(fs.readFileSync(path.join(dots, 'settings.json'), 'utf8')).statusLine, 'the real file got the update');
  assert.strictEqual(fs.statSync(path.join(dots, 'settings.json')).mode & 0o777, 0o600);
  render(baseInput({ workspace: { current_dir: __dirname, project_dir: __dirname } }), { env });
  assert.strictEqual(fs.statSync(CACHE).mode & 0o777, 0o700, 'the tmp cache dir is private');
});

test('REGRESSION: claude-profile (bash + zsh) enforces its charset, reserves ccrig dirs, and survives set -u and a trailing slash', { skip: _posixShells.length === 0 && 'no POSIX shell (bash/zsh) on this host' }, () => {
  const sb = sandbox();
  fs.mkdirSync(path.join(sb.home, '.claude-work'));
  const shp = path.join(__dirname, 'claude-profiles.sh');
  for (const sh of _posixShells) {
    const r = spawnSync(sh, ['-c', 'set -u; . "$1"; claude-profile use; claude-profile new "a b"; claude-profile new work.; claude-profile remove rig-sessions; claude-profile current; true', 'x', shp],
      { encoding: 'utf8', env: { ...process.env, HOME: sb.home, CLAUDE_CONFIG_DIR: path.join(sb.home, '.claude-work') + '/' } });
    const out = r.stdout + r.stderr;
    assert.doesNotMatch(out, /unbound variable|parameter not set/, sh);
    assert.match(out, /usage: claude-profile use/);
    assert.strictEqual((out.match(/invalid profile name/g) || []).length, 3, sh + ': ' + out);
    assert.match(out, /^work\s/m, sh + ' names the profile despite the trailing slash');
    assert.ok(!fs.existsSync(path.join(sb.home, '.claude-a b')));
  }
});

// ===========================================================================
// the Claude Code mod host (hooks/ccrig.ts runs this file with CCRIG_HOST=mod)
// ===========================================================================
test('mod host: CCRIG_HOST=mod prints the segments as JSON, with their cell widths', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' };
  const r = render(baseInput({ session_id: 'mod-1' }), { env });
  const o = JSON.parse(r.out);
  assert.ok(Array.isArray(o.segments) && o.segments.length > 0);
  assert.strictEqual(o.widths.length, o.segments.length);
  assert.ok(o.widths.every((w) => Number.isInteger(w) && w > 0));
  assert.strictEqual(o.sep, 3);
  assert.ok(o.segments.some((s) => /Opus 4\.8/.test(strip(s))), 'the model segment is there');
  assert.ok(o.segments.some((s) => /ctx/.test(strip(s))), 'the context segment is there');
});

test('mod host: config lives in ~/.ccrig like npm, since /plugin replaces the plugin directory', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const r = run(['--mode', 'minimal'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' }, script });
  assert.strictEqual(r.code, 0, r.out);
  const saved = path.join(sb.home, '.ccrig', 'statusline.config.json');
  assert.strictEqual(JSON.parse(fs.readFileSync(saved, 'utf8')).mode, 'minimal');
  assert.ok(!fs.existsSync(path.join(sb.dir, 'statusline.config.json')), 'nothing written next to the script');
});

test('mod host: CCRIG_MOD_CONFIG reads and writes the config beside a wired standalone copy (#65)', () => {
  const sb = sandbox();
  const standalone = path.join(sb.dir, 'standalone');
  fs.mkdirSync(standalone);
  scriptCopy(standalone, { resetStyle: 'relative', style: 'classic' });
  const cfgFile = path.join(standalone, 'statusline.config.json');
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_MOD_CONFIG: cfgFile };
  const look = run(['--mod-look'], { env: { ...env, CCRIG_PURE: '1' } });
  assert.strictEqual(look.code, 0, look.out);
  const j = JSON.parse(look.out);
  assert.strictEqual(j.clock.style, 'relative', 'resetStyle from the standalone copy');
  assert.strictEqual(j.clock.week, false, 'style classic from the standalone copy');
  const r = run(['--mode', 'minimal'], { env });
  assert.strictEqual(r.code, 0, r.out);
  const saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.strictEqual(saved.mode, 'minimal');
  assert.strictEqual(saved.resetStyle, 'relative', 'the rest of the file is kept');
  assert.ok(!fs.existsSync(path.join(sb.home, '.ccrig', 'statusline.config.json')), 'nothing written to ~/.ccrig');
});

test('mod host: a wired symlink to a standalone copy reads and writes the config beside the real script (#65)', () => {
  const sb = sandbox();
  const real = path.join(sb.dir, 'real'), link = path.join(sb.dir, 'link');
  fs.mkdirSync(real); fs.mkdirSync(link);
  scriptCopy(real);
  try { fs.symlinkSync(path.join(real, 'statusline.js'), path.join(link, 'statusline.js')); } catch { return; } // no symlink right on this system
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_MOD_CONFIG: path.join(link, 'statusline.config.json') };
  const r = run(['--mode', 'minimal'], { env });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(real, 'statusline.config.json'), 'utf8')).mode, 'minimal');
  assert.ok(!fs.existsSync(path.join(link, 'statusline.config.json')), 'nothing written beside the link');
  assert.ok(!fs.existsSync(path.join(sb.home, '.ccrig', 'statusline.config.json')), 'nothing written to ~/.ccrig');
});

test('mod host: a wired symlink into an npm install keeps the config in ~/.ccrig (#65)', () => {
  const sb = sandbox();
  const pkg = path.join(sb.dir, 'nm', 'node_modules', 'ccrig'), bin = path.join(sb.dir, 'bin');
  fs.mkdirSync(pkg, { recursive: true }); fs.mkdirSync(bin);
  scriptCopy(pkg);
  try { fs.symlinkSync(path.join(pkg, 'statusline.js'), path.join(bin, 'statusline.js')); } catch { return; }
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_MOD_CONFIG: path.join(bin, 'statusline.config.json') };
  const r = run(['--mode', 'expanded'], { env });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.home, '.ccrig', 'statusline.config.json'), 'utf8')).mode, 'expanded');
  assert.ok(!fs.existsSync(path.join(bin, 'statusline.config.json')), 'nothing written beside the link');
  assert.ok(!fs.existsSync(path.join(pkg, 'statusline.config.json')), 'nothing written inside the npm package');
});

test('mod host: --mod-config names the file the run reads and writes, through a symlink too (#65)', () => {
  const sb = sandbox();
  const real = path.join(sb.dir, 'real'), link = path.join(sb.dir, 'link');
  const pkg = path.join(sb.dir, 'nm', 'node_modules', 'ccrig'), bin = path.join(sb.dir, 'bin');
  for (const d of [real, link, bin]) fs.mkdirSync(d);
  fs.mkdirSync(pkg, { recursive: true });
  scriptCopy(real); scriptCopy(pkg);
  try { fs.symlinkSync(path.join(real, 'statusline.js'), path.join(link, 'statusline.js')); fs.symlinkSync(path.join(pkg, 'statusline.js'), path.join(bin, 'statusline.js')); } catch { return; }
  const ask = (dir) => JSON.parse(run(['--mod-config'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_MOD_CONFIG: path.join(dir, 'statusline.config.json') } }).out).config;
  assert.strictEqual(fs.realpathSync(path.dirname(ask(link))), fs.realpathSync(real));
  assert.strictEqual(ask(bin), path.join(sb.home, '.ccrig', 'statusline.config.json'));
  // a script directly inside a node_modules folder is beside its config for the mod, as it is for the bar
  const nm = path.join(sb.dir, 'node_modules'); fs.mkdirSync(nm); scriptCopy(nm);
  const inNm = ask(nm); // compare names, not full paths: macOS temp folders sit behind a /var -> /private/var link
  assert.strictEqual(path.basename(inNm), 'statusline.config.json');
  assert.strictEqual(path.basename(path.dirname(inNm)), 'node_modules');
  assert.ok(!inNm.startsWith(path.join(sb.home, '.ccrig')), 'not moved to ~/.ccrig');
});

test('mod host: CCRIG_MOD_CONFIG counts only as an absolute path to a statusline.config.json, and only for the mod (#65)', () => {
  const sb = sandbox();
  const other = path.join(sb.dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'notes.json'), JSON.stringify({ resetStyle: 'relative' }));
  fs.writeFileSync(path.join(other, 'statusline.config.json'), JSON.stringify({ resetStyle: 'relative' }));
  for (const bad of [path.join(other, 'notes.json'), path.join('other', 'statusline.config.json'), '']) {
    const r = run(['--mod-look'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_PURE: '1', CCRIG_MOD_CONFIG: bad } });
    assert.strictEqual(r.code, 0, r.out);
    assert.notStrictEqual(JSON.parse(r.out).clock.style, 'relative', 'ignored: ' + JSON.stringify(bad));
  }
  // the wired status line runs without CCRIG_HOST and keeps the file beside it, whatever the variable says
  const script = scriptCopy(sb.dir, { mode: 'full' });
  const r = run(['--mode', 'minimal'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_MOD_CONFIG: path.join(other, 'statusline.config.json') }, script });
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8')).mode, 'minimal');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(other, 'statusline.config.json'), 'utf8')).mode, undefined);
});

test('mod host: CCRIG_PURE renders the warning but leaves tickets and checkpoints to the wired status line', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_PURE: '1' };
  const input = baseInput({ session_id: 'pure-1', rate_limits: { five_hour: { used_percentage: 97, resets_at: Math.floor(Date.now() / 1000) + 600 } } });
  const o = JSON.parse(render(input, { env }).out);
  assert.ok(o.segments.some((s) => /⚠ session/.test(strip(s))), 'the bar still warns');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets')), 'no ticket from a pure render');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'pure-1.checkpoint.json')), 'no checkpoint from a pure render');
  // without CCRIG_INTERACTIVE a mod-host render is still pure: a claude -p session must not checkpoint
  render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' } });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets')), 'no ticket from a headless mod render');
  // the interactive mod render is the live one, and saves the ticket
  render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod', CCRIG_INTERACTIVE: '1' } });
  assert.ok(fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'pure-1.md')), 'a live mod render saves the ticket');
});

test('mod host: the badge and --check-update point at /plugin, and --update refuses', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' };
  fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'), JSON.stringify({ latest: '99.0.0', checkedAt: Date.now(), lastSuccessAt: Date.now() }));
  const o = JSON.parse(render(baseInput(), { env }).out);
  assert.ok(o.segments.some((s) => /⬆ v99\.0\.0 \/plugin update/.test(strip(s))), 'the badge names /plugin update');
  assert.strictEqual(o.state.update.latest, '99.0.0');
  assert.strictEqual(o.state.update.hint, '/plugin update ccrig@ccrig');
  const inst = path.join(sb.dir, 'inst'); fs.mkdirSync(inst);
  const script = path.join(inst, 'statusline.js'); fs.copyFileSync(SCRIPT, script);
  const mirror = { ...env, ...releaseMirror(sb.dir, '9.9.9') };
  assert.match(run(['--check-update'], { env: mirror, script }).out, /To get it, run: {2}\/plugin update ccrig@ccrig/);
  const before = fs.readFileSync(script, 'utf8');
  const r = run(['--update'], { env: mirror, script });
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /\/plugin update ccrig@ccrig/);
  assert.strictEqual(fs.readFileSync(script, 'utf8'), before, 'the mod copy is never swapped');
});

test('mod host: init from a plugin-cache path refuses and leaves settings.json alone', () => {
  const sb = sandbox();
  const dir = path.join(sb.dir, 'plugins', 'cache', 'ccrig', 'ccrig', '1.8.0'); fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'statusline.js'); fs.copyFileSync(SCRIPT, script);
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), '{"theme":"dark"}');
  for (const flag of ['--install', '--install-guardian']) {
    const r = run([flag], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script });
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /npm install -g ccrig && ccrig init/);
  }
  assert.strictEqual(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'), '{"theme":"dark"}');
});

test('mod host: a render writes the marker, and --doctor, init and --uninstall read it', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  render(baseInput({ session_id: 'mark-1' }), { env: { ...env, CCRIG_HOST: 'mod', CCRIG_INTERACTIVE: '1' } });
  const markerFile = path.join(sb.home, '.ccrig', 'mod.json');
  const m = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
  assert.strictEqual(m.session_id, 'mark-1');
  assert.strictEqual(m.interactive, true);
  assert.ok(m.v && m.root && typeof m.at === 'number');
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), '{}');
  let out = run(['--doctor'], { env }).out;
  assert.match(out, /ok {4}mod ccrig v\S+ active/);
  assert.doesNotMatch(out, /FAIL {2}statusLine is not configured/);
  assert.match(out, /the mod draws the bar in the band/);
  // a stale marker: the FAIL comes back
  fs.writeFileSync(markerFile, JSON.stringify({ ...m, at: Date.now() - 10 * 86400 * 1000 }));
  out = run(['--doctor'], { env }).out;
  assert.match(out, /mod: last seen 10 days ago/);
  assert.match(out, /FAIL {2}statusLine is not configured/);
  // fresh again: init skips the markdown /ccrig suite and says the mod owns /ccrig
  fs.writeFileSync(markerFile, JSON.stringify({ ...m, at: Date.now() }));
  const r = run(['--install', '--this-profile', '--no-guardian'], { env, script: scriptCopy(sb.dir) });
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /The CCRig mod is active/);
  assert.ok(fs.existsSync(path.join(sb.cfg, 'commands', 'statusline-config.md')), 'the TTY config command is still written');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'commands', 'ccrig.md')), 'no markdown /ccrig beside the mod');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'commands', 'ccrig')), 'no markdown /ccrig:* beside the mod');
  assert.match(run(['--uninstall', '--this-profile'], { env, script: path.join(sb.dir, 'statusline.js') }).out, /\/plugin uninstall ccrig@ccrig/);
});

test('mod host: state carries the thresholds, the guardian settings and the forecast shape', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' };
  // under CCRIG_HOST=mod the config is read from ~/.ccrig, wherever the script lives
  fs.mkdirSync(path.join(sb.home, '.ccrig'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.ccrig', 'statusline.config.json'), JSON.stringify({ thresholds: { usage: { warn: 85, critical: 93 } }, autopilot: 'resume', keepWorking: true, sessionBoard: true, mode: 'minimal' }));
  const s = JSON.parse(render(baseInput({ session_id: 'st-1' }), { env }).out).state;
  assert.deepStrictEqual(s.thresholds, { green: 50, yellow: 80, warn: 85, critical: 93 });
  assert.strictEqual(s.mode, 'minimal');
  assert.strictEqual(s.autopilot, 'resume');
  assert.strictEqual(s.keepWorking, true);
  assert.strictEqual(s.sessionBoard, true);
  assert.strictEqual(s.forecast, null, 'no samples, no forecast');
  assert.deepStrictEqual(s.resume, { armed: false, window: '', resetsAt: null });
});

test('mod owns resume: the critical render checkpoints but arms no watcher, and mod-exit arms it', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  fs.mkdirSync(path.join(sb.home, '.ccrig'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.ccrig', 'statusline.config.json'), JSON.stringify({ autopilot: 'resume' }));
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const input = baseInput({ session_id: 'own-1', rate_limits: { five_hour: { used_percentage: 97, resets_at: reset } } });
  render(input, { env: { ...env, CCRIG_HOST: 'mod', CCRIG_INTERACTIVE: '1', CCRIG_MOD_OWNS_RESUME: '1' } });
  const gd = path.join(sb.cfg, 'guardian');
  assert.ok(fs.existsSync(path.join(gd, 'own-1.checkpoint.json')), 'checkpoint written');
  assert.ok(fs.existsSync(path.join(gd, 'own-1.notified')), 'the ping still fires');
  assert.ok(!fs.existsSync(path.join(gd, 'own-1.watch')), 'no watcher while the mod owns the resume');
  // the terminal closes before the reset: the detached watcher takes over
  run(['--hook', 'mod-exit'], { env: { ...env, CCRIG_HOST: 'mod' }, stdin: JSON.stringify({ session_id: 'own-1', cwd: '/tmp/proj', reason: 'prompt_input_exit' }) });
  assert.ok(fs.existsSync(path.join(gd, 'own-1.watch')), 'mod-exit arms the watcher');
});

test('mod-exit arms nothing without a pending limit checkpoint, or with autopilot notify', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' };
  fs.mkdirSync(path.join(sb.home, '.ccrig'), { recursive: true });
  const cfgFile = path.join(sb.home, '.ccrig', 'statusline.config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ autopilot: 'resume' }));
  run(['--hook', 'mod-exit'], { env, stdin: JSON.stringify({ session_id: 'none-1' }) });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'none-1.watch')));
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  fs.writeFileSync(path.join(gd, 'n-2.checkpoint.json'), JSON.stringify({ session_id: 'n-2', reason: 'session limit critical', window: 'session', resets_at: Math.floor(Date.now() / 1000) + 3600, cwd: '/tmp' }));
  fs.writeFileSync(cfgFile, JSON.stringify({ autopilot: 'notify' }));
  run(['--hook', 'mod-exit'], { env, stdin: JSON.stringify({ session_id: 'n-2' }) });
  assert.ok(!fs.existsSync(path.join(gd, 'n-2.watch')), 'notify never arms a watcher');
});

test('--hook mod-resume hands back the resume prompt only after the reset, once, and stands down otherwise', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' };
  fs.mkdirSync(path.join(sb.home, '.ccrig'), { recursive: true });
  const cfgFile = path.join(sb.home, '.ccrig', 'statusline.config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ autopilot: 'resume' }));
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  const tp = path.join(sb.dir, 't.jsonl');
  fs.writeFileSync(tp, JSON.stringify({ type: 'user', message: { role: 'user', content: 'fix the billing bug' } }) + '\n');
  const now = Math.floor(Date.now() / 1000);
  const old = new Date((now - 7200) * 1000); fs.utimesSync(tp, old, old);   // written before the reset
  const cpFile = path.join(gd, 'mr-1.checkpoint.json');
  const cp = (resetsAt) => fs.writeFileSync(cpFile, JSON.stringify({ session_id: 'mr-1', reason: 'session limit critical', window: 'session', resets_at: resetsAt, cwd: '/tmp/proj', transcript_path: tp, todos: [], last_request: 'fix the billing bug', git: {} }));
  const hook = () => run(['--hook', 'mod-resume'], { env, stdin: JSON.stringify({ session_id: 'mr-1', transcript_path: tp, cwd: '/tmp/proj' }) }).out;
  cp(now + 3600);
  assert.strictEqual(hook(), '', 'before the reset: nothing');
  assert.ok(fs.existsSync(cpFile), 'the checkpoint stays');
  cp(now - 600);
  const o = JSON.parse(hook());
  assert.match(o.prompt, /limit/i);
  assert.ok(!fs.existsSync(cpFile), 'consumed once');
  assert.strictEqual(hook(), '', 'a second call has nothing to resume');
  // a weekly window resumes only with autopilotWeekly; autopilot notify never resumes
  fs.writeFileSync(cpFile, JSON.stringify({ session_id: 'mr-1', reason: 'weekly limit critical', window: 'weekly', resets_at: now - 600, cwd: '/tmp/proj', transcript_path: tp, todos: [], git: {} }));
  assert.strictEqual(hook(), '', 'weekly without autopilotWeekly: nothing');
  cp(now - 600);
  fs.writeFileSync(cfgFile, JSON.stringify({ autopilot: 'notify' }));
  assert.strictEqual(hook(), '', 'autopilot notify: nothing');
  fs.writeFileSync(cfgFile, JSON.stringify({ autopilot: 'resume' }));
  // the session was already picked back up after the reset: stand down
  const fresh = new Date(); fs.utimesSync(tp, fresh, fresh);
  assert.strictEqual(hook(), '', 'resumed by hand: nothing');
});

// ===========================================================================
// Windows: hooks without Git Bash, and the Git Bash watchdog
// ===========================================================================
const ourHooks = (j) => Object.values(j.hooks || {}).flat().flatMap((g) => (g && g.hooks) || []).filter((h) => /statusline\.js/.test(h.command + ' ' + (h.args || []).join(' ')));

test('exec form: hooks start node directly with args, stay idempotent, and --uninstall removes them', () => {
  const { sb, script } = boardBox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOOK_FORM: 'exec' };
  assert.strictEqual(run(['--install', '--this-profile'], { env, script }).code, 0);
  const sp = path.join(sb.cfg, 'settings.json');
  let j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  const hooks = ourHooks(j);
  assert.strictEqual(hooks.length, 6, 'guardian + board hooks (the guardian Stop stamps the lamp)');
  for (const h of hooks) {
    assert.ok(Array.isArray(h.args) && h.args.length === 3, 'exec form');
    assert.ok(path.isAbsolute(h.command) && /node(\.exe)?$/i.test(h.command), 'node itself is the command');
    assert.ok(cmdHasPath(h.args[0], script) && h.args[1] === '--hook');
  }
  assert.deepStrictEqual(hooks.map((h) => h.args[2]).sort(), ['notification', 'pre-compact', 'session-end', 'session-start', 'stop', 'user-prompt']);
  // the status line itself has no exec form: still a command string
  assert.strictEqual(typeof j.statusLine.command, 'string');
  assert.ok(!('args' in j.statusLine));
  // a re-run replaces, never duplicates; doctor reads exec-form hooks as wired
  run(['--install', '--this-profile'], { env, script });
  j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.strictEqual(ourHooks(j).length, 6);
  assert.match(run(['--doctor'], { env, script }).out, /ok {4}guardian hooks wired/);
  // switching back to shell form replaces them too
  run(['--install', '--this-profile'], { env: { ...env, CCRIG_HOOK_FORM: 'shell' }, script });
  j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.strictEqual(ourHooks(j).length, 6);
  assert.ok(ourHooks(j).every((h) => !h.args), 'back to shell form');
  run(['--install', '--this-profile'], { env, script });
  assert.strictEqual(run(['--uninstall', '--this-profile'], { env, script }).code, 0);
  j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.strictEqual(ourHooks(j).length, 0, 'exec-form hooks are removed');
  assert.ok(!j.statusLine);
});

test('Windows: hooks go shell-free only when the status line has seen Claude Code 2.1.139 or newer', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOOK_FORM: '', PATH: path.dirname(NODE) };
  render(baseInput({ version: '2.1.100' }), { env });
  assert.strictEqual(fs.readFileSync(path.join(sb.cfg, '.ccrig-cc-version'), 'utf8').trim(), '2.1.100');
  run(['--install', '--this-profile'], { env });
  let j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(ourHooks(j).every((h) => !h.args), 'an older Claude Code gets shell form');
  render(baseInput({ version: '2.1.287' }), { env });
  run(['--install', '--this-profile'], { env });
  j = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(ourHooks(j).length === 3 && ourHooks(j).every((h) => Array.isArray(h.args)), '2.1.287 gets exec form (the board is off: guardian hooks only)');
});

test('Windows: an install wired the shell way moves to exec form once the bar sees Claude Code 2.1.139+', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const { sb, script } = boardBox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install', '--this-profile'], { env, script });     // the harness wires shell form
  const sp = path.join(sb.cfg, 'settings.json');
  assert.ok(ourHooks(JSON.parse(fs.readFileSync(sp, 'utf8'))).every((h) => !h.args));
  render(baseInput({ version: '2.1.287' }), { env: { ...env, CCRIG_HOOK_FORM: '' }, script });
  const j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.strictEqual(ourHooks(j).length, 6, 'same hooks, none added or dropped');
  assert.ok(ourHooks(j).every((h) => Array.isArray(h.args)), 'now exec form');
  // a bar-only install keeps only its board hooks
  const box2 = boardBox();
  const sb2 = box2.sb;
  const env2 = { CLAUDE_CONFIG_DIR: sb2.cfg, HOME: sb2.home };
  run(['--install', '--this-profile', '--no-guardian'], { env: env2, script: box2.script });
  render(baseInput({ version: '2.1.287' }), { env: { ...env2, CCRIG_HOOK_FORM: '' }, script: box2.script });
  const j2 = JSON.parse(fs.readFileSync(path.join(sb2.cfg, 'settings.json'), 'utf8'));
  assert.deepStrictEqual(ourHooks(j2).map((h) => h.args[2]).sort(), ['board-stop', 'notification', 'session-end', 'user-prompt']);
});

const HANG = JSON.stringify([NODE, '-e', 'setTimeout(() => {}, 60000)']);
const HEALTHY = JSON.stringify([NODE, '-e', 'process.exit(0)']);

test('Git Bash watchdog: a hung Git Bash pauses the bar, says so once, and the bar comes back when it works', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  assert.strictEqual(run(['--install', '--this-profile', '--no-guardian'], { env }).code, 0);
  const sp = path.join(sb.cfg, 'settings.json');
  const before = JSON.parse(fs.readFileSync(sp, 'utf8')).statusLine;
  const check = (argv) => run(['--hook', 'git-bash-check'], { env: { ...env, CCRIG_TEST_BASH_ARGV: argv, CCRIG_BASH_PROBE_MS: '1500' } });
  assert.strictEqual(check(HANG).code, 0);
  let j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.ok(!j.statusLine, 'the status line is out of settings.json while Git Bash hangs');
  const paused = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'ccrig-statusline-paused.json'), 'utf8'));
  assert.deepStrictEqual(paused.statusLine, before, 'the exact entry is kept');
  assert.match(paused.why, /did not start within 2s|did not start within 1s/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.cfg, '.ccrig-bash-check.json'), 'utf8')).action, 'paused');
  // the next Stop says it once, in the session; the hooks keep working meanwhile
  const stop = run(['--hook', 'board-stop'], { env, stdin: JSON.stringify({ session_id: 'gb-1', transcript_path: '' }) });
  assert.match(JSON.parse(stop.out).systemMessage, /CCRig paused its status line: Git Bash is not starting/);
  assert.strictEqual(run(['--hook', 'board-stop'], { env, stdin: JSON.stringify({ session_id: 'gb-1' }) }).out, '', 'only once');
  // the doctor explains it instead of calling the bar missing
  const doc = run(['--doctor'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HANG, CCRIG_BASH_PROBE_MS: '1500' } }).out;
  assert.match(doc, /FAIL {2}Git Bash did not start/);
  assert.match(doc, /statusLine paused by CCRig/);
  assert.doesNotMatch(doc, /FAIL {2}statusLine is not configured/);
  // Git Bash works again: the same entry comes back
  check(HEALTHY);
  j = JSON.parse(fs.readFileSync(sp, 'utf8'));
  assert.deepStrictEqual(j.statusLine, before, 'restored as it was');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'ccrig-statusline-paused.json')));
});

test('Git Bash watchdog: never touches a foreign status line, and an uninstall drops a pause for good', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const sp = path.join(sb.cfg, 'settings.json');
  fs.writeFileSync(sp, JSON.stringify({ statusLine: { type: 'command', command: 'my-own-bar.sh' } }));
  run(['--hook', 'git-bash-check'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HANG, CCRIG_BASH_PROBE_MS: '1500' } });
  assert.strictEqual(JSON.parse(fs.readFileSync(sp, 'utf8')).statusLine.command, 'my-own-bar.sh');
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'ccrig-statusline-paused.json')));
  // ours, paused, then uninstalled: a later healthy check must not bring it back
  fs.writeFileSync(sp, '{}');
  run(['--install', '--this-profile', '--no-guardian'], { env });
  run(['--hook', 'git-bash-check'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HANG, CCRIG_BASH_PROBE_MS: '1500' } });
  assert.ok(fs.existsSync(path.join(sb.cfg, 'ccrig-statusline-paused.json')));
  run(['--uninstall', '--this-profile'], { env });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'ccrig-statusline-paused.json')), 'uninstall drops the pause');
  run(['--hook', 'git-bash-check'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HEALTHY } });
  assert.ok(!JSON.parse(fs.readFileSync(sp, 'utf8')).statusLine, 'nothing comes back after an uninstall');
});

test('Git Bash watchdog: a prompt after the bar went quiet starts one check, silently', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install', '--this-profile', '--no-guardian'], { env });
  const marks = () => (fs.existsSync(CACHE) ? fs.readdirSync(CACHE).filter((f) => f.startsWith('watchdog-')) : []);
  const before = marks().length;
  // no render has marked the bar as drawn: the prompt hook starts a check (CCBSL_NO_ACT skips the spawn)
  const r = run(['--hook', 'user-prompt'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HEALTHY }, stdin: JSON.stringify({ session_id: 'wd-1' }) });
  assert.strictEqual(r.out, '', 'a UserPromptSubmit hook prints nothing: its stdout would become context');
  assert.strictEqual(marks().length, before + 1, 'one check started');
  // rate limited: the next prompt does not start another
  run(['--hook', 'user-prompt'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HEALTHY }, stdin: JSON.stringify({ session_id: 'wd-1' }) });
  assert.strictEqual(marks().length, before + 1);
});

test('Windows: a bar that is drawing starts no Git Bash check', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install', '--this-profile', '--no-guardian'], { env });
  render(baseInput(), { env });   // marks the bar as drawn
  const marks = () => (fs.existsSync(CACHE) ? fs.readdirSync(CACHE).filter((f) => f.startsWith('watchdog-')) : []);
  const before = marks().length;
  run(['--hook', 'user-prompt'], { env, stdin: JSON.stringify({ session_id: 'wd-2' }) });
  assert.strictEqual(marks().length, before, 'no check while the bar draws');
});

test('Windows: the check ends stuck Git Bash shells that were running CCRig', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  // a stand-in for a hung bash.exe: node under that name, with a CCRig status line on its command line
  const fake = path.join(sb.dir, 'ccrig-stuck', 'bash.exe');
  fs.mkdirSync(path.dirname(fake), { recursive: true });
  try { fs.linkSync(NODE, fake); } catch { fs.copyFileSync(NODE, fake); }
  const child = require('child_process').spawn(fake, ['-e', 'setTimeout(() => {}, 120000)', path.join(sb.dir, 'ccrig-stuck', 'statusline.js')], { stdio: 'ignore', windowsHide: true });
  const alive = () => { try { process.kill(child.pid, 0); return true; } catch { return false; } };
  try {
    const t0 = Date.now(); while (Date.now() - t0 < 1500) { /* let it start */ }
    assert.ok(alive());
    run(['--hook', 'git-bash-check'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HANG, CCRIG_BASH_PROBE_MS: '1500', CCRIG_STUCK_SECS: '0', CCRIG_TEST_SHELL_FILTER: path.join(sb.dir, 'ccrig-stuck') } });
    const t1 = Date.now(); while (alive() && Date.now() - t1 < 3000) { /* wait for the end */ }
    assert.ok(!alive(), 'the stuck shell was ended');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sb.cfg, '.ccrig-bash-check.json'), 'utf8')).ended, 1);
  } finally { try { child.kill(); } catch {} }
});

test('Windows: only shells running the exact status line command are ended, never a user\'s own ccrig shell', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--install', '--this-profile', '--no-guardian'], { env });
  const slCmd = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8')).statusLine.command;
  const fake = path.join(sb.dir, 'gitbin', 'bash.exe');
  fs.mkdirSync(path.dirname(fake), { recursive: true });
  try { fs.linkSync(NODE, fake); } catch { fs.copyFileSync(NODE, fake); }
  const hold = 'setTimeout(() => {}, 120000)';
  // what Claude Code starts for the bar: bash.exe -c "<the statusLine command>" (Windows escapes its inner quotes)
  const bar = require('child_process').spawn(fake, ['-e', hold, '--', '-c', slCmd], { stdio: 'ignore', windowsHide: true });
  // a terminal of the user's own that mentions ccrig and statusline.js, but is not the status line
  const mine = require('child_process').spawn(fake, ['-e', hold, '--', '-c', 'node ' + SCRIPT.replace(/\\/g, '/') + ' --board --watch'], { stdio: 'ignore', windowsHide: true });
  const alive = (c) => { try { process.kill(c.pid, 0); return true; } catch { return false; } };
  try {
    const t0 = Date.now(); while (Date.now() - t0 < 1500) { /* let them start */ }
    assert.ok(alive(bar) && alive(mine), 'both stand-ins are running before the check');
    run(['--hook', 'git-bash-check'], { env: { ...env, CCRIG_TEST_BASH_ARGV: HANG, CCRIG_BASH_PROBE_MS: '1500', CCRIG_STUCK_SECS: '0' } });
    const t1 = Date.now(); while (alive(bar) && Date.now() - t1 < 3000) { /* wait */ }
    assert.ok(!alive(bar), 'the stuck status line shell was ended');
    assert.ok(alive(mine), 'the user\'s own shell was left alone');
  } finally { for (const c of [bar, mine]) { try { c.kill(); } catch {} } }
});

// ===========================================================================
// refined style (the default since 1.9): rule line, meters, layout, number edge cases
// ===========================================================================
// A reset that isn't today reads as a weekday ("Fri 12:05a"), so a reset a few minutes out turns into a
// longer label whenever it crosses local midnight, and the layout and clock tests went red from 22:37 UTC
// on CI. Render in a fixed-offset zone where it is midday right now, so "minutes away" stays today.
const R_MIDDAY_TZ = () => {
  const off = ((12 - new Date().getUTCHours() + 36) % 24) - 12; // hours to add to UTC to reach 12:xx
  return off === 0 ? 'Etc/GMT' : 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off); // Etc/GMT signs are inverted
};
const R_ENV = (sb, extra = {}) => ({ CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: 'refined', TZ: R_MIDDAY_TZ(), ...extra });
const R_NOW = () => Math.floor(Date.now() / 1000);
const fullInput = (extra = {}) => baseInput({
  session_id: 'rf1', fast_mode: true, cost: { total_cost_usd: 3.5, total_lines_added: 10, total_lines_removed: 2 },
  session_name: 'A rather long session title that keeps going',
  workspace: { current_dir: '/tmp/a-long-project-name/packages/web/src', project_dir: '/tmp/a-long-project-name' },
  rate_limits: { five_hour: { used_percentage: 64, resets_at: R_NOW() + 5000 }, seven_day: { used_percentage: 21, resets_at: R_NOW() + 3 * 86400 } },
  ...extra,
});

test('refined: a rule line sets the bar apart, spanning the width', () => {
  const sb = sandbox();
  const lines = strip(render(fullInput(), { env: R_ENV(sb) }).out).split('\n');
  assert.match(lines[0], /^▾ ccrig ─+$/, 'first line is the rule, marked as a foldable section');
  assert.strictEqual(lines[0].length, 115, 'rule spans COLUMNS minus the 4 columns Claude Code keeps and reserveCols');
  assert.ok(lines.length >= 2 && !/─{4}/.test(lines[1]), 'segments follow the rule');
});

test('refined: the rule tints amber near a limit and red at critical; rule:false hides it', () => {
  const sb = sandbox();
  const at = (pct) => render(fullInput({ rate_limits: { five_hour: { used_percentage: pct, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb) }).out.split('\n')[0];
  assert.ok(at(30).includes('38;5;240m'), 'quiet rule when healthy');
  assert.ok(at(92).includes('38;5;178m'), 'amber rule at warn');
  assert.ok(at(97).includes('38;5;167m'), 'red rule at critical');
  const script = scriptCopy(sb.dir, { rule: false });
  const out = strip(render(fullInput(), { env: R_ENV(sb), script }).out);
  assert.ok(!/^▾ ccrig|^─{4,}$/m.test(out), 'no rule when rule:false');
});

test('refined: no line ever runs past the terminal, at any width', () => {
  const SL = require(SCRIPT);
  const sb = sandbox();
  for (const cols of [12, 18, 24, 30, 40, 50, 60, 80, 100, 120, 160]) {
    for (const mode of ['normal', 'expanded']) {
      const script = scriptCopy(sb.dir, { mode });
      const input = fullInput({ rate_limits: { five_hour: { used_percentage: 93, resets_at: R_NOW() + 900 }, seven_day: { used_percentage: 21, resets_at: R_NOW() + 3 * 86400 } } });
      const out = render(input, { env: R_ENV(sb), cols: String(cols), script }).out;
      for (const line of out.split('\n')) assert.ok(SL.dispWidth(line) <= cols - 1, `${mode} @${cols}: ${strip(line)}`);
    }
  }
});

test('refined: meters share one size, and the group stays on one line when it can', () => {
  const sb = sandbox();
  const narrow = strip(render(fullInput(), { env: R_ENV(sb), cols: '54' }).out); // 54 columns: 49 drawn, as 50 was before the 4 Claude Code keeps
  const meterLine = narrow.split('\n').find((l) => /ctx/.test(l));
  assert.ok(/5h/.test(meterLine) && /7d/.test(meterLine), 'the three meters share a line at 49 cells: ' + narrow);
  assert.ok(!/━/.test(meterLine), 'one size for all: no full meter beside a shrunken one');
  const wide = strip(render(fullInput(), { env: R_ENV(sb), cols: '120' }).out).split('\n');
  assert.ok(wide.some((l) => /ctx .*session .*weekly/.test(l)), 'ctx, session and weekly together at 120: ' + wide.join(' / '));
  assert.ok(!wide.some((l) => /^weekly/.test(l)), 'weekly never stranded alone');
});

test('refined: percentages never overstate, understate, or overflow', () => {
  const sb = sandbox();
  const pct = (p) => strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: p, resets_at: R_NOW() + 3600 } } }), { env: R_ENV(sb) }).out);
  assert.match(pct(99.6), /session \S+ 99%/, '99.6 is not 100% until it is full');
  assert.match(pct(0.3), /session \S+ <1%/, 'a sliver of use is not 0%');
  assert.match(pct(250), /session \S+ 100%/, 'clamped to 100');
  assert.ok(!/session/.test(pct('80')), 'non-numeric usage is dropped');
  const m = strip(render(baseInput({ context_window: { used_percentage: 3 } }), { env: R_ENV(sb) }).out);
  assert.match(m, /ctx [━╸]/, 'any use draws a sliver');
});

test('refined: a passed reset shows "reset", a millisecond epoch is read as seconds', () => {
  const sb = sandbox();
  const stale = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 100, resets_at: R_NOW() - 60 } } }), { env: R_ENV(sb) }).out);
  assert.match(stale, /session ↺ reset/);
  assert.ok(!/100%|near limit|▲/.test(stale), 'the refreshed window does not alarm: ' + stale);
  const ms = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 40, resets_at: (R_NOW() + 3600) * 1000 } } }), { env: R_ENV(sb) }).out);
  assert.match(ms, /session \S+ 40% ↺ \d{1,2}:\d\d[ap]/, 'ms epoch renders as a clock time: ' + ms);
});

test('refined: a reset later this week reads as a weekday', () => {
  const sb = sandbox();
  const out = strip(render(baseInput({ rate_limits: { seven_day: { used_percentage: 10, resets_at: R_NOW() + 3 * 86400 } } }), { env: R_ENV(sb) }).out);
  assert.match(out, /weekly \S+ 10% ↺ (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}:\d\d[ap]/);
});

test('a reset a week out is dated in the locale\'s day/month order (#52)', { skip: WIN && 'Node on Windows takes the locale from the system, not LANG' }, () => {
  const sb = sandbox();
  const at = R_NOW() + Math.round(6.5 * 86400);
  const d = new Date(at * 1000); // the bar runs in UTC below
  const input = baseInput({ rate_limits: { seven_day: { used_percentage: 40, resets_at: at } } });
  const gb = strip(render(input, { env: R_ENV(sb, { LANG: 'en_GB.UTF-8', TZ: 'UTC' }) }).out);
  assert.ok(gb.includes('↺ ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + ' '), 'en_GB: day/month: ' + gb);
  const sb2 = sandbox();
  const de = strip(render(input, { env: R_ENV(sb2, { LANG: 'de_DE.UTF-8', TZ: 'UTC' }) }).out);
  assert.ok(de.includes('↺ ' + d.getUTCDate() + '.' + (d.getUTCMonth() + 1) + '. '), 'de_DE: day.month.: ' + de);
  const sb3 = sandbox();
  const us = strip(render(input, { env: R_ENV(sb3, { TZ: 'UTC' }) }).out);
  assert.ok(us.includes('↺ ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' '), 'en_US: month/day: ' + us);
});

test('the mod host state carries the locale\'s date layout for the pane (#52)', { skip: WIN && 'Node on Windows takes the locale from the system, not LANG' }, () => {
  const sb = sandbox();
  const j = JSON.parse(render(fullInput(), { env: R_ENV(sb, { CCRIG_HOST: 'mod', CCRIG_PURE: '1', LANG: 'de_DE.UTF-8' }) }).out);
  assert.deepStrictEqual(j.state.date, { first: 'd', sep: '.', end: '.' });
  const sb2 = sandbox();
  const us = JSON.parse(render(fullInput(), { env: R_ENV(sb2, { CCRIG_HOST: 'mod', CCRIG_PURE: '1' }) }).out);
  assert.deepStrictEqual(us.state.date, { first: 'm', sep: '/', end: '' });
  // an empty LC_ALL with no other locale leaves ICU on its root locale (11-30); that is no locale, so month/day
  // (since #56 a LANG beside the empty LC_ALL names the locale, so LANG is empty here too)
  const sb3 = sandbox();
  const und = JSON.parse(render(fullInput(), { env: R_ENV(sb3, { CCRIG_HOST: 'mod', CCRIG_PURE: '1', LANG: '', LC_ALL: '' }) }).out);
  assert.deepStrictEqual(und.state.date, { first: 'm', sep: '/', end: '' });
});

test('the mod host state carries the bar\'s clock and weekday names for the pane (#58)', { skip: WIN && 'Node on Windows takes the locale from the system, not LANG' }, () => {
  const state = (env, config) => {
    const sb = sandbox();
    const script = config ? scriptCopy(sb.dir, config) : SCRIPT;
    return JSON.parse(render(fullInput(), { env: R_ENV(sb, { CCRIG_HOST: 'mod', CCRIG_PURE: '1', ...env }), script }).out).state;
  };
  // en_GB: a 24-hour clock, English weekday names
  const gb = state({ LANG: 'en_GB.UTF-8' });
  assert.strictEqual(gb.clock.style, 'clock24');
  assert.deepStrictEqual(gb.clock.days, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  // de_DE: German weekday names, as the bar writes them
  const de = state({ LANG: 'de_DE.UTF-8' });
  assert.strictEqual(de.clock.style, 'clock24');
  assert.strictEqual(de.clock.days.length, 7);
  assert.match(de.clock.days[2], /^Di\.?$/, 'German Tuesday: ' + de.clock.days[2]);
  // en_US: the 12-hour clock
  assert.strictEqual(state({ LANG: 'en_US.UTF-8' }).clock.style, 'clock');
  // resetStyle wins over the locale, as on the bar
  assert.strictEqual(state({ LANG: 'en_GB.UTF-8' }, { resetStyle: 'clock' }).clock.style, 'clock');
  assert.strictEqual(state({ LANG: 'en_US.UTF-8' }, { resetStyle: 'clock24' }).clock.style, 'clock24');
  assert.strictEqual(state({ LANG: 'en_GB.UTF-8' }, { resetStyle: 'relative' }).clock.style, 'relative');
  // refined names the weekday of a reset later this week, classic dates it: the pane follows (#60)
  assert.strictEqual(state({ LANG: 'en_GB.UTF-8' }).clock.week, true);
  assert.strictEqual(state({ LANG: 'en_GB.UTF-8', CCRIG_STYLE: 'classic' }).clock.week, false);
});

test('--mod-look prints only the clock and date layout, for a mod beside a wired status line (#60)', { skip: WIN && 'Node on Windows takes the locale from the system, not LANG' }, () => {
  const sb = sandbox();
  const before = fs.readdirSync(sb.cfg).sort();
  const r = run(['--mod-look'], { env: R_ENV(sb, { CCRIG_HOST: 'mod', CCRIG_PURE: '1', LANG: 'de_DE.UTF-8' }) });
  assert.strictEqual(r.code, 0, r.out);
  const j = JSON.parse(r.out);
  assert.deepStrictEqual(Object.keys(j).sort(), ['clock', 'date', 'v']);
  assert.deepStrictEqual(j.date, { first: 'd', sep: '.', end: '.' });
  assert.strictEqual(j.clock.style, 'clock24');
  assert.match(j.clock.days[2], /^Di\.?$/, 'German Tuesday: ' + j.clock.days[2]);
  assert.strictEqual(j.clock.week, true);
  // the same answer the render's state carries
  const sb2 = sandbox();
  const st = JSON.parse(render(fullInput(), { env: R_ENV(sb2, { CCRIG_HOST: 'mod', CCRIG_PURE: '1', LANG: 'de_DE.UTF-8' }) }).out).state;
  assert.deepStrictEqual({ date: st.date, clock: st.clock }, { date: j.date, clock: j.clock });
  // classic style dates a reset later this week; resetStyle wins over the locale
  const sb3 = sandbox();
  const classic = JSON.parse(run(['--mod-look'], { env: R_ENV(sb3, { LANG: 'en_US.UTF-8', CCRIG_STYLE: 'classic' }), script: scriptCopy(sb3.dir, { resetStyle: 'clock24' }) }).out);
  assert.deepStrictEqual(classic.clock, { style: 'clock24', days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], week: false });
  // a read only: no checkpoint, ticket, sample or mod marker in the Claude config folder
  assert.deepStrictEqual(fs.readdirSync(sb.cfg).sort(), before);
  // never beside another mode: the mode would silently not run
  for (const other of ['--doctor', '--install']) {
    const both = run(['--mod-look', other], { env: R_ENV(sandbox()) });
    assert.strictEqual(both.code, 1, other);
    assert.match(both.out, /pick one of/, other);
  }
});

test('LC_TIME alone sets the clock and the date order (#56)', { skip: WIN && 'Node on Windows takes the locale from the system, not LC_TIME' }, () => {
  const at = R_NOW() + Math.round(6.5 * 86400);
  const d = new Date(at * 1000); // the bar runs in UTC below
  const input = baseInput({ rate_limits: { seven_day: { used_percentage: 40, resets_at: at } } });
  const clock24 = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  // English messages, British dates and clock
  const gb = strip(render(input, { env: R_ENV(sandbox(), { LANG: 'en_US.UTF-8', LC_TIME: 'en_GB.UTF-8', TZ: 'UTC' }) }).out);
  assert.ok(gb.includes('↺ ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + ' ' + clock24), 'LC_TIME=en_GB: day/month, 24-hour: ' + gb);
  // C names no locale: LANG decides, as before
  const c = strip(render(input, { env: R_ENV(sandbox(), { LANG: 'en_US.UTF-8', LC_TIME: 'C', TZ: 'UTC' }) }).out);
  assert.ok(c.includes('↺ ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' '), 'LC_TIME=C: month/day: ' + c);
  assert.match(c, /↺ \d{1,2}\/\d{1,2} \d{1,2}:\d\d[ap]/, 'LC_TIME=C: 12-hour clock: ' + c);
  // LC_ALL wins over LC_TIME
  const all = strip(render(input, { env: R_ENV(sandbox(), { LC_ALL: 'en_US.UTF-8', LC_TIME: 'en_GB.UTF-8', TZ: 'UTC' }) }).out);
  assert.ok(all.includes('↺ ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' '), 'LC_ALL=en_US: month/day: ' + all);
  // a reset later this week takes LC_TIME's weekday names
  const wk = strip(render(baseInput({ rate_limits: { seven_day: { used_percentage: 10, resets_at: R_NOW() + 3 * 86400 } } }), { env: R_ENV(sandbox(), { LANG: 'en_US.UTF-8', LC_TIME: 'de_DE.UTF-8', TZ: 'UTC' }) }).out);
  assert.match(wk, /weekly \S+ 10% ↺ (So|Mo|Di|Mi|Do|Fr|Sa)\.? \d\d:\d\d/, 'LC_TIME=de_DE: German weekday, 24-hour: ' + wk);
  // German dates with English messages: ICU alone would read LC_MESSAGES
  const msg = strip(render(input, { env: R_ENV(sandbox(), { LANG: 'de_DE.UTF-8', LC_MESSAGES: 'en_US.UTF-8', TZ: 'UTC' }) }).out);
  assert.ok(msg.includes('↺ ' + d.getUTCDate() + '.' + (d.getUTCMonth() + 1) + '. '), 'LANG=de_DE, LC_MESSAGES=en_US: day.month.: ' + msg);
  // an empty LC_ALL counts as unset: LANG decides (ICU alone would take its root locale)
  const empty = strip(render(input, { env: R_ENV(sandbox(), { LANG: 'en_GB.UTF-8', LC_ALL: '', TZ: 'UTC' }) }).out);
  assert.ok(empty.includes('↺ ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + ' ' + clock24), 'LC_ALL empty, LANG=en_GB: ' + empty);
  // the pane gets the same layout through the mod state
  const j = JSON.parse(render(fullInput(), { env: R_ENV(sandbox(), { CCRIG_HOST: 'mod', CCRIG_PURE: '1', LANG: 'en_US.UTF-8', LC_TIME: 'de_DE.UTF-8' }) }).out);
  assert.deepStrictEqual(j.state.date, { first: 'd', sep: '.', end: '.' });
});

test('the locale cache key tells an empty LC_ALL from an unset one and includes LC_MESSAGES (#56)', { skip: WIN && 'Node on Windows takes the locale from the system, not LANG' }, () => {
  const sb = sandbox();
  const tmp = path.join(sb.dir, 'tmp'); fs.mkdirSync(tmp);
  const at = R_NOW() + Math.round(6.5 * 86400);
  const d = new Date(at * 1000);
  const input = baseInput({ rate_limits: { seven_day: { used_percentage: 40, resets_at: at } } });
  // no time variable names a locale, so Node's own default decides: ICU reads LC_MESSAGES, and an empty LC_ALL means its root locale
  const base = { LANG: undefined, TZ: 'UTC', TMPDIR: tmp, TEMP: tmp, TMP: tmp, LC_MESSAGES: 'en_GB.UTF-8' };
  const und = strip(render(input, { env: R_ENV(sb, { ...base, LC_ALL: '' }) }).out); // caches the root locale's month/day
  assert.ok(und.includes('↺ ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' '), 'LC_ALL empty: month/day: ' + und);
  const gb = strip(render(input, { env: R_ENV(sb, base) }).out);
  assert.ok(gb.includes('↺ ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + ' '), 'LC_ALL unset, LC_MESSAGES=en_GB: day/month, not the cached root locale: ' + gb);
  const us = strip(render(input, { env: R_ENV(sb, { ...base, LC_MESSAGES: 'en_US.UTF-8' }) }).out);
  assert.ok(us.includes('↺ ' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' '), 'LC_MESSAGES=en_US: month/day, not the cached en_GB: ' + us);
});

test('a locale cache from an older version (no date layout) is rebuilt, not used as month/day', { skip: WIN && 'Node on Windows takes the locale from the system, not LANG' }, () => {
  const sb = sandbox();
  const tmp = path.join(sb.dir, 'tmp'); fs.mkdirSync(tmp);
  const env = R_ENV(sb, { LANG: 'en_GB.UTF-8', TZ: 'UTC', TMPDIR: tmp, TEMP: tmp, TMP: tmp });
  const at = R_NOW() + Math.round(6.5 * 86400);
  const d = new Date(at * 1000);
  const input = baseInput({ rate_limits: { seven_day: { used_percentage: 40, resets_at: at } } });
  render(input, { env }); // writes the locale cache
  const own = fs.readdirSync(tmp).find((n) => n.startsWith('ccrig-'));
  const f = path.join(tmp, own || '-', 'ccsl-locale.json');
  assert.ok(fs.existsSync(f), 'the locale cache sits in the cache dir');
  const o = JSON.parse(fs.readFileSync(f, 'utf8'));
  delete o.date;
  fs.writeFileSync(f, JSON.stringify(o));
  const out = strip(render(input, { env }).out);
  assert.ok(out.includes('↺ ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + ' '), 'day/month after the rebuild: ' + out);
  assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')).date, 'the rebuilt cache carries the date layout');
});

test('refined: text labels, no emoji; the limit alert gets its own line at critical', () => {
  const sb = sandbox();
  const input = fullInput({ rate_limits: { five_hour: { used_percentage: 96, resets_at: R_NOW() + 900 } } });
  const out = strip(render(input, { env: R_ENV(sb), cols: '200' }).out);
  assert.ok(!/[\u{1F300}-\u{1FAFF}]|⚡|★/u.test(out), 'no emoji icons: ' + out);
  assert.match(out, /effort high/);
  assert.match(out, /Opus 4\.8 1M/);
  const lines = out.split('\n');
  assert.match(lines[lines.length - 1], /^▲ limit imminent/, 'alert on its own last line');
});

test('refined: at warn the meter says it all, with no alert line repeating it', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir); // its own config: earlier tests save autopilot off beside the shared script
  const out = strip(render(fullInput({ rate_limits: { five_hour: { used_percentage: 92, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), cols: '200', script }).out);
  const lines = out.split('\n');
  assert.ok(!/near limit/.test(out), 'no "near limit" line: ' + out);
  assert.match(lines[lines.length - 1], /▲ session \S+ 92% ↺ \S+ · saved/, 'the last line is the meter line, and it says the guardian saved: ' + out);
  const off = strip(render(fullInput({ rate_limits: { five_hour: { used_percentage: 92, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), cols: '200', script: scriptCopy(sb.dir, { autopilot: 'off' }) }).out);
  assert.ok(!/saved/.test(off), 'autopilot off saves nothing, so the meter does not claim it');
});

test('style: classic via config or CCRIG_STYLE restores the old look; a saved classic color yields to refined', () => {
  const sb = sandbox();
  const classic = strip(render(fullInput(), { env: R_ENV(sb, { CCRIG_STYLE: 'classic' }) }).out);
  assert.match(classic, /📂 /);
  assert.ok(!/^▾ ccrig|^─{4,}$/m.test(classic), 'classic has no rule line');
  const script = scriptCopy(sb.dir, { style: 'classic' });
  const viaCfg = strip(render(fullInput(), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: '' }, script }).out);
  assert.match(viaCfg, /📂 /);
  // the old example config shipped every classic color; under refined those are not a real choice
  const s2 = sandbox();
  const old = scriptCopy(s2.dir, { color: { folder: 75, model: 99 } });
  const raw = render(baseInput(), { env: R_ENV(s2), script: old }).out;
  assert.ok(raw.includes('38;5;74m'), 'classic-default folder color yields to the refined one');
  assert.ok(raw.includes('38;5;99m'), 'a real custom color is kept');
});

test('refined: the mod host still gets one plain string per segment', () => {
  const sb = sandbox();
  const r = render(fullInput(), { env: R_ENV(sb, { CCRIG_HOST: 'mod', CCRIG_PURE: '1' }) });
  const j = JSON.parse(r.out);
  assert.ok(j.segments.length > 3 && j.segments.every((s) => typeof s === 'string'));
  assert.strictEqual(j.segments.length, j.widths.length);
  // the bar laid out for the band width, like the status line (groups, compact forms), and no rule
  assert.strictEqual(j.width, 119);
  assert.ok(Array.isArray(j.lines) && j.lines.length >= 2 && j.lines.every((l) => typeof l === 'string'));
  assert.ok(j.lines.every((l) => require(SCRIPT).dispWidth(l) <= 119));
  assert.ok(!j.lines.some((l) => /▾ ccrig/.test(strip(l))), 'no rule in the band');
});

test('refined: the limit alert shrinks to fit a narrow terminal instead of being cut', () => {
  const sb = sandbox();
  const input = fullInput({ rate_limits: { five_hour: { used_percentage: 96, resets_at: R_NOW() + 900 } } });
  for (const cols of ['44', '40']) { // drawn at 39 and 35 cells
    const lines = strip(render(input, { env: R_ENV(sb), cols }).out).split('\n');
    assert.strictEqual(lines[lines.length - 1], '▲ limit imminent · claude --resume', `@${cols}: ` + lines.join(' / '));
  }
  const tiny = strip(render(input, { env: R_ENV(sb), cols: '24' }).out).split('\n');
  assert.strictEqual(tiny[tiny.length - 1], '▲ limit imminent', 'the head alone at 19 cells');
});

test('refined: rule:false puts a fold glyph on the first line, tinted by the nearest limit', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { rule: false });
  const at = (pct) => render(fullInput({ rate_limits: { five_hour: { used_percentage: pct, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), script }).out.split('\n')[0];
  assert.match(strip(at(30)), /^▾ a-long-project-name/, 'the glyph leads the first bar line');
  assert.ok(at(30).startsWith('\x1b[38;5;245m▾'), 'dim when healthy');
  assert.ok(at(92).startsWith('\x1b[38;5;178m▾'), 'amber at warn');
  assert.ok(at(97).startsWith('\x1b[38;5;167m▾'), 'red at critical');
  const SL = require(SCRIPT);
  for (const cols of [16, 24, 40, 80]) {
    for (const line of render(fullInput(), { env: R_ENV(sb), cols: String(cols), script }).out.split('\n')) assert.ok(SL.dispWidth(line) <= cols - 1, `@${cols}: ${strip(line)}`);
  }
  // the default keeps its rule line, unchanged
  assert.match(strip(render(fullInput(), { env: R_ENV(sb) }).out).split('\n')[0], /^▾ ccrig ─+$/);
});

test('refined: NO_COLOR draws no color at all, in either style', () => {
  const sb = sandbox();
  const input = fullInput({ rate_limits: { five_hour: { used_percentage: 92, resets_at: R_NOW() + 900 } } });
  for (const style of ['refined', 'classic']) {
    const out = render(input, { env: R_ENV(sb, { NO_COLOR: '1', CCRIG_STYLE: style }) }).out;
    assert.ok(!out.includes('\x1b[38'), style + ' printed a color: ' + JSON.stringify(out.slice(0, 120)));
    assert.match(strip(out), /92%/);
  }
  assert.ok(render(input, { env: R_ENV(sb) }).out.includes('\x1b[38;5;'), 'colors are back without it');
});

test('refined: billing shows api (not as a warning), and sub only with "always"', () => {
  const sb = sandbox();
  const sub = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 5, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb) }).out);
  assert.ok(!/\bsub\b/.test(sub), 'a subscriber is not told so on every render: ' + sub);
  const raw = render(baseInput(), { env: R_ENV(sb, { ANTHROPIC_API_KEY: 'sk-x' }) }).out;
  assert.match(strip(raw), /billing api/);
  assert.ok(!raw.includes('38;5;178m'), 'api is plain text, not amber');
  const always = strip(render(baseInput({ rate_limits: { five_hour: { used_percentage: 5, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), script: scriptCopy(sb.dir, { show: { billing: 'always' } }) }).out);
  assert.match(always, /billing sub/);
});

test('refined: minimal keeps the plan budget as numbers, on one line', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { mode: 'minimal' });
  const lines = strip(render(fullInput(), { env: R_ENV(sb), script }).out).split('\n');
  assert.match(lines[0], /^▾ ccrig ─+$/);
  assert.strictEqual(lines.length, 2, 'the rule and one line: ' + lines.join(' / '));
  assert.match(lines[1], /5h 64%/); assert.match(lines[1], /7d 21%/); assert.match(lines[1], /ctx 42%/);
  assert.ok(!/━|effort|fast/.test(lines[1]), 'no bars, no effort or flags: ' + lines[1]);
  const crit = strip(render(fullInput({ rate_limits: { five_hour: { used_percentage: 99, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), script }).out);
  assert.match(crit, /▲ limit imminent: /, 'the critical alert keeps its full form in minimal');
});

test('refined: quieter labels: caveman lowercase, the update badge and no-think dim', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, '.caveman-active'), 'ultra');
  fs.writeFileSync(path.join(sb.cfg, '.ccbsl-update.json'), JSON.stringify({ latest: '99.0.0', checkedAt: Date.now(), lastSuccessAt: Date.now() }));
  const raw = render(baseInput({ thinking: { enabled: false } }), { env: R_ENV(sb) }).out;
  const out = strip(raw);
  assert.match(out, /caveman:ultra/); assert.ok(!/CAVEMAN/.test(out));
  assert.ok(raw.includes('\x1b[38;5;178m↑\x1b[0m'), 'one colored arrow');
  assert.ok(!raw.includes('\x1b[1m\x1b[38;5;178m↑'), 'the update badge is not bold');
  assert.ok(raw.includes('\x1b[38;5;245mno-think'), 'no-think is dim');
  const classic = strip(render(baseInput(), { env: R_ENV(sb, { CCRIG_STYLE: 'classic' }) }).out);
  assert.match(classic, /\[CAVEMAN:ULTRA\]/, 'classic keeps its badge');
});

test('refined: below 100 columns the meters start compact, so a narrower terminal never shows longer labels', () => {
  const sb = sandbox();
  const at = (cols) => strip(render(fullInput(), { env: R_ENV(sb), cols: String(cols) }).out);
  for (const cols of [99, 80, 70, 60]) assert.ok(!/\bsession\b|\bweekly\b/.test(at(cols)), `@${cols}: ` + at(cols));
  assert.match(at(160), /session \S+ 64%/, 'a wide terminal keeps the full labels');
});

// ===========================================================================
// collapse / expand the CCRig section
// ===========================================================================
test('collapse: ccrig collapse folds the section to one line; expand and toggle open it again', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir);
  const env = R_ENV(sb);
  const lines = () => strip(render(fullInput(), { env, script }).out).split('\n');
  assert.ok(lines().length >= 3, 'open by default');
  assert.strictEqual(run(['collapse'], { env, script }).code, 0);
  const folded = lines();
  assert.strictEqual(folded.length, 1, 'one line when collapsed: ' + folded.join(' / '));
  assert.match(folded[0], /^▸ ccrig  a-long-project-name\/packages\/web\/src · Opus 4\.8 · ctx 42% · 5h 64% · 7d 21% ─+$/);
  run(['expand'], { env, script });
  assert.match(lines()[0], /^▾ ccrig ─+$/, 'expand restores the full section');
  run(['--toggle'], { env, script });
  assert.strictEqual(lines().length, 1, 'toggle folds it');
  run(['--toggle'], { env, script });
  assert.ok(lines().length >= 3, 'toggle again opens it');
  const saved = JSON.parse(fs.readFileSync(path.join(sb.dir, 'statusline.config.json'), 'utf8'));
  assert.ok(!('collapsed' in saved), 'an expanded section saves nothing (it is the default)');
});

test('collapse: the folded line fits any width, keeps the warning glyph, and never hides a critical alert', () => {
  const SL = require(SCRIPT);
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { collapsed: true });
  for (const cols of [16, 24, 40, 80, 160]) {
    const out = render(fullInput(), { env: R_ENV(sb), cols: String(cols), script }).out;
    assert.strictEqual(out.split('\n').length, 1, `one line @${cols}`);
    assert.ok(SL.dispWidth(out) <= cols - 1, `fits @${cols}: ${strip(out)}`);
  }
  const narrow = strip(render(fullInput(), { env: R_ENV(sb), cols: '30', script }).out);
  assert.match(narrow, /5h 64% · 7d 21%/, 'the usage numbers are the last to go: ' + narrow);
  const warn = strip(render(fullInput({ rate_limits: { five_hour: { used_percentage: 92, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), script }).out);
  assert.match(warn, /▲ 5h 92%/);
  assert.strictEqual(warn.split('\n').length, 1, 'warn stays folded');
  const crit = strip(render(fullInput({ rate_limits: { five_hour: { used_percentage: 99, resets_at: R_NOW() + 900 } } }), { env: R_ENV(sb), script }).out).split('\n');
  assert.strictEqual(crit.length, 2, 'critical adds the alert line');
  assert.match(crit[1], /^▲ limit imminent/);
  const classic = strip(render(fullInput(), { env: R_ENV(sb, { CCRIG_STYLE: 'classic' }), script }).out);
  assert.match(classic, /^▸  .*5h 64%/, 'classic folds too');
});

test('collapse: the mod gets the folded line as its one segment; /ccrig:toggle is installed', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { collapsed: true });
  const j = JSON.parse(render(fullInput(), { env: R_ENV(sb, { CCRIG_HOST: 'mod', CCRIG_PURE: '1' }), script }).out);
  assert.strictEqual(j.segments.length, 1);
  assert.match(strip(j.segments[0]), /^▸ ccrig  .*ctx 42%/);
  assert.ok(!/─{3}/.test(strip(j.segments[0])), 'no rule fill: the mod lays out its own band');
  const s2 = sandbox(); // a fresh home: the mod render above left its marker, which (rightly) skips markdown commands
  const env = { CLAUDE_CONFIG_DIR: s2.cfg, HOME: s2.home };
  run(['--install', '--this-profile', '--no-guardian'], { env });
  const doc = fs.readFileSync(path.join(s2.cfg, 'commands', 'ccrig', 'toggle.md'), 'utf8');
  assert.match(doc, /--toggle/);
  run(['--uninstall', '--this-profile'], { env });
  assert.ok(!fs.existsSync(path.join(s2.cfg, 'commands', 'ccrig', 'toggle.md')), 'uninstall removes it');
});

// ===========================================================================
// performance budget: the render runs every few seconds per session, so its file system and process
// work is counted, not eyeballed. A preload wraps fs.*Sync and child_process.* in the child and writes
// the tally to a file at exit.
// ===========================================================================
const COUNTER = path.join(ROOT, 'count-preload.js');
fs.writeFileSync(COUNTER, `
const fs = require('fs'), cp = require('child_process');
const out = { total: 0, fn: {}, path: {}, bytes: {}, spawns: 0 };
const fds = {};
let depth = 0; // Node 18 builds readFileSync out of the public openSync/readSync/closeSync: count only the call the code made
const key = (a) => (typeof a === 'string' || Buffer.isBuffer(a)) ? String(a).replace(/\\\\/g, '/') : (typeof a === 'number' ? (fds[a] || 'fd' + a) : '?');
for (const n of ['readFileSync', 'writeFileSync', 'statSync', 'lstatSync', 'fstatSync', 'existsSync', 'readdirSync', 'openSync', 'readSync', 'closeSync', 'writeSync', 'mkdirSync', 'unlinkSync', 'renameSync', 'chmodSync', 'realpathSync', 'copyFileSync', 'accessSync', 'appendFileSync']) {
  const orig = fs[n];
  fs[n] = function (...a) {
    if (depth > 0) return orig.apply(this, a);
    depth++; try { return counted.apply(this, a); } finally { depth--; }
  };
  const counted = function (...a) {
    out.total++; out.fn[n] = (out.fn[n] || 0) + 1;
    const k = n + ' ' + key(a[0]); out.path[k] = (out.path[k] || 0) + 1;
    const r = orig.apply(this, a);
    if (n === 'openSync') fds[r] = key(a[0]);
    if (n === 'readSync') out.bytes[key(a[0])] = (out.bytes[key(a[0])] || 0) + r;
    return r;
  };
}
for (const n of ['execSync', 'execFileSync', 'spawnSync', 'spawn', 'exec', 'execFile', 'fork']) {
  const orig = cp[n];
  cp[n] = function (...a) { out.spawns++; return orig.apply(this, a); };
}
process.on('exit', () => { try { require('fs').writeFileSync.call(null, process.env.CCRIG_TEST_COUNT_OUT, JSON.stringify(out)); } catch {} });
`);
function countedRender(input, env, script) {
  const outFile = path.join(ROOT, 'count-' + (++n) + '.json');
  const r = run([], { stdin: JSON.stringify(input), env: { ...env, CCRIG_TEST_COUNT_OUT: outFile }, script, pre: ['-r', COUNTER] });
  return { r, c: JSON.parse(fs.readFileSync(outFile, 'utf8')) };
}
const hits = (c, re) => Object.entries(c.path).filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v, 0);

test('perf: a warm render stays inside its budget (no spawn, one transcript stat, one sample read, no settings.json)', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(x:*)'] } }));
  const tp = transcript(sb.dir, [userEntry('go'), { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'p1', name: 'Task', input: { description: 'scan' } }] } }]);
  const now = Math.floor(Date.now() / 1000);
  const input = baseInput({ session_id: 'perf-1', transcript_path: tp, version: '2.1.300',
    rate_limits: { five_hour: { used_percentage: 40, resets_at: now + 7200 }, seven_day: { used_percentage: 20, resets_at: now + 4 * 86400 } } });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: 'refined' };
  render(input, { env }); render(input, { env });   // warm every cache (git, agents, samples, profiles)
  const { r, c } = countedRender(input, env);
  assert.strictEqual(r.code, 0);
  assert.match(strip(r.out), /1 agent/, 'the render still did its work: ' + strip(r.out));
  assert.strictEqual(c.spawns, 0, 'a warm render starts no process');
  const tpKey = new RegExp('^\\w+ ' + tp.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  assert.ok(hits(c, tpKey) <= 1, 'one stat of the transcript, nothing else: ' + JSON.stringify(c.path));
  assert.ok(hits(c, /^readFileSync .*ccbsl-usage-/) <= 1, 'the burn-rate samples are read once: ' + JSON.stringify(c.path));
  assert.strictEqual(hits(c, /settings\.json$/), 0, 'settings.json is not read on a healthy render: ' + JSON.stringify(c.path));
  assert.ok(c.total <= 22, 'warm render file system calls: ' + c.total + ' ' + JSON.stringify(c.fn));
});

test('perf: during a turn the render reads only what was appended to the transcript', () => {
  const sb = sandbox();
  const big = Array.from({ length: 400 }, (_, i) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old' + i, content: 'x'.repeat(1500) }] } }));
  const tp = transcript(sb.dir, [userEntry('go'), ...big, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'q1', name: 'Agent', input: { description: 'build' } }] } }]);
  const input = baseInput({ session_id: 'perf-2', transcript_path: tp });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: 'refined' };
  render(input, { env });
  fs.appendFileSync(tp, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q0', content: 'ok' }] } }) + '\n');
  const { r, c } = countedRender(input, env);
  assert.match(strip(r.out), /1 agent/);
  const read = Object.entries(c.bytes).filter(([k]) => k === tp.replace(/\\/g, '/')).reduce((s, [, v]) => s + v, 0);
  assert.ok(read < 4096, 'read ' + read + ' bytes of a ' + fs.statSync(tp).size + '-byte transcript');
  fs.appendFileSync(tp, JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'done' }] } }) + '\n');
  assert.ok(!/agent/.test(strip(render(input, { env }).out)), 'the appended result closes the agent');
});

test('perf: a warn-band checkpoint reads HEAD from .git and dirty from the git cache, starting no git', { skip: !HAS_GIT && 'git is not installed' }, () => {
  const sb = sandbox();
  const repo = path.join(sb.dir, 'repo'); fs.mkdirSync(repo);
  const g = (args, cwd = repo) => spawnSync('git', args, { cwd, encoding: 'utf8', env: gitTestEnv() });
  g(['init', '-q']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x');
  g(['add', '.']); g(['commit', '-qm', 'one']);
  g(['pack-refs', '--all']);                                  // the branch now lives only in packed-refs
  fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked');  // and the tree is dirty
  const head = g(['rev-parse', 'HEAD']).stdout.trim();
  const now = Math.floor(Date.now() / 1000);
  const warn = (sid, dir) => baseInput({ session_id: sid, workspace: { current_dir: dir, project_dir: dir }, rate_limits: { five_hour: { used_percentage: 92, resets_at: now + 3600 } } });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const script = scriptCopy(sb.dir); // its own config: earlier tests save autopilot off beside the shared script
  const cpOf = (sid) => path.join(sb.cfg, 'guardian', sid + '.checkpoint.json');
  render(warn('gitck-1', repo), { env, script });                     // probes git once, writes the first checkpoint
  fs.unlinkSync(cpOf('gitck-1'));                             // so the next render writes a fresh one
  const { c } = countedRender(warn('gitck-1', repo), env, script);
  assert.strictEqual(c.spawns, 0, 'no git process: the segment cache is fresh and HEAD comes from .git');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cpOf('gitck-1'), 'utf8')).git, { head, dirty: true });
  // a worktree: .git is a file naming its gitdir, and the branch ref lives in the common dir
  const wt = path.join(sb.dir, 'wt');
  g(['worktree', 'add', '-q', '-b', 'side', wt]);
  render(warn('gitck-2', wt), { env, script });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cpOf('gitck-2'), 'utf8')).git, { head: g(['rev-parse', 'HEAD'], wt).stdout.trim(), dirty: false });
  // outside any repository there is no fingerprint, and still no git process
  const plain = path.join(sb.dir, 'plain'); fs.mkdirSync(plain);
  render(warn('gitck-3', plain), { env, script });
  fs.unlinkSync(cpOf('gitck-3'));
  const r3 = countedRender(warn('gitck-3', plain), env, script);
  assert.strictEqual(JSON.parse(fs.readFileSync(cpOf('gitck-3'), 'utf8')).git, null);
  assert.strictEqual(r3.c.spawns, 0);
});

// ===========================================================================
// 1.10 correctness: names outside the repo, shell-aware resume lines, ambiguous width, board vocabulary
// ===========================================================================
test('REGRESSION: ccrig --name leaves the repository clean and still labels the board', { skip: !HAS_GIT && 'git is not installed' }, () => {
  const { sb, script, env } = boardBox();
  const repo = path.join(sb.dir, 'named'); fs.mkdirSync(repo);
  const g = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: gitTestEnv() });
  g(['init', '-q']); fs.writeFileSync(path.join(repo, 'a.txt'), 'x'); g(['add', '.']);
  g(['commit', '-qm', 'one']);
  const r = spawnSync(NODE, [script, '--name', 'billing'], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env, USERPROFILE: sb.home, CCBSL_NO_ACT: '1' } });
  assert.strictEqual(r.status, 0, r.stdout);
  assert.strictEqual(g(['status', '--porcelain']).stdout, '', 'the repo stays clean (the bar showed ●1 for its own file)');
  render(baseInput({ session_id: 'nm1', workspace: { current_dir: path.join(repo), project_dir: repo } }), { env, script });
  assert.match(strip(run(['--board'], { env, script }).out), /billing/, 'the board shows the saved label');
  // the saved name outranks a project file an older version wrote
  fs.mkdirSync(path.join(repo, '.claude')); fs.writeFileSync(path.join(repo, '.claude', 'ccrig-name'), 'old label\n');
  render(baseInput({ session_id: 'nm1', workspace: { current_dir: repo, project_dir: repo } }), { env, script });
  assert.match(strip(run(['--board'], { env, script }).out), /billing/);
});

test('REGRESSION: --sessions writes resume lines for the shell you are in (Git Bash on Windows gets &&)', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const proj = path.join(sb.cfg, 'projects', '-tmp-gb'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'gb-1.jsonl'), JSON.stringify({ cwd: '/tmp/gb', type: 'user', message: { role: 'user', content: 'hi' } }) + '\n');
  const bash = run(['--sessions'], { env: { ...env, MSYSTEM: 'MINGW64' } }).out;
  assert.match(bash, /cd '\/tmp\/gb' && CLAUDE_CONFIG_DIR='.+' claude --resume gb-1/, 'POSIX form: ' + bash);
  assert.ok(!bash.includes('$env:'), 'no PowerShell syntax in a bash shell');
});

test('REGRESSION: a resume ticket on Windows carries both the PowerShell and the Git Bash command', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  run([], { stdin: JSON.stringify(baseInput({ session_id: 'tk-2', workspace: { current_dir: 'C:/p/app', project_dir: 'C:/p/app' }, rate_limits: { five_hour: { used_percentage: 99, resets_at: now + 3600 } } })), env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  const ticket = fs.readFileSync(path.join(sb.cfg, 'resume-tickets', 'tk-2.md'), 'utf8');
  assert.match(ticket, /PowerShell: +cd 'C:\/p\/app'; \$env:CLAUDE_CONFIG_DIR=/);
  assert.match(ticket, /Git Bash: +cd 'C:\/p\/app' && CLAUDE_CONFIG_DIR=/);
});

test('ambiguous width: in a terminal that draws box glyphs two cells wide, no line runs past the edge', () => {
  const SL = require(SCRIPT);
  const sb = sandbox();
  const input = fullInput({ rate_limits: { five_hour: { used_percentage: 64, resets_at: R_NOW() + 5000 }, seven_day: { used_percentage: 21, resets_at: R_NOW() + 3 * 86400 } } });
  try {
    SL._setAmbiguous('wide');
    for (const cols of [40, 80, 120]) {
      // classic never cuts a segment wider than the terminal (unchanged), so it is checked where its segments fit
      for (const extra of cols >= 80 ? [{}, { CCRIG_STYLE: 'classic' }] : [{}]) {
        const out = render(input, { env: R_ENV(sb, { CCRIG_AMBIGUOUS: 'wide', ...extra }), cols: String(cols) }).out;
        for (const line of out.split('\n')) assert.ok(SL.dispWidth(line) <= cols - 1, (extra.CCRIG_STYLE || 'refined') + ' @' + cols + ' is ' + SL.dispWidth(line) + ': ' + strip(line));
      }
    }
    const folded = render(input, { env: R_ENV(sb, { CCRIG_AMBIGUOUS: 'wide' }), cols: '80', script: scriptCopy(sb.dir, { collapsed: true }) }).out;
    assert.ok(SL.dispWidth(folded) <= 79, 'the folded line too: ' + strip(folded));
  } finally { SL._setAmbiguous('narrow'); }
  assert.match(run(['--doctor'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, LANG: 'ja_JP.UTF-8' } }).out, /box-drawing glyphs counted 2 cells wide/);
});

test('--board reads usage the way the bar does (5h / 7d)', () => {
  const { sb, script, env } = boardBox();
  seedBoard(sb, 'u1', { session: 96, weekly: 71 });
  const out = strip(run(['--board'], { env, script }).out);
  assert.match(out, /5h 96% · 7d 71%/);
  assert.ok(!/s96% w71%/.test(out));
});

test('--sessions labels a session from its first request when its tail is only tool results, and prefers a summary', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const proj = path.join(sb.cfg, 'projects', '-w-long'); fs.mkdirSync(proj, { recursive: true });
  const results = Array.from({ length: 600 }, (_, i) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + i, content: 'x'.repeat(1000) }] } }));
  fs.writeFileSync(path.join(proj, 'long-1.jsonl'), [JSON.stringify({ type: 'user', cwd: '/w/long', message: { role: 'user', content: 'migrate the billing tables' } }), ...results].join('\n') + '\n');
  fs.writeFileSync(path.join(proj, 'sum-1.jsonl'), [JSON.stringify({ type: 'summary', summary: 'Fix the login redirect', leafUuid: 'x' }), JSON.stringify({ type: 'user', cwd: '/w/sum', message: { role: 'user', content: 'look at auth' } })].join('\n') + '\n');
  const out = run(['--sessions'], { env }).out;
  assert.match(out, /migrate the billing tables/, 'the first request labels a long session: ' + out);
  assert.ok(!/no first request found/.test(out));
  assert.match(out, /Fix the login redirect/, "Claude Code's own summary wins");
});

// ===========================================================================
// StopFailure: a turn that died on a usage limit the bar never saw coming
// ===========================================================================
const SF_NOW = () => Math.floor(Date.now() / 1000);
// the shape Claude Code sends (hooks reference, "StopFailure input"): error, error_details, last_assistant_message
const sfInput = (sid, extra = {}) => ({ hook_event_name: 'StopFailure', session_id: sid, transcript_path: '', cwd: '/tmp/proj',
  error: 'rate_limit', error_details: '429 Too Many Requests', last_assistant_message: "You've hit your session limit · resets in 1h", ...extra });

test('REGRESSION: StopFailure reads the error kind from `error`, the field Claude Code sends', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  render(baseInput({ session_id: 'sf7', rate_limits: { five_hour: { used_percentage: 95, resets_at: SF_NOW() + 3000 } } }), { env, script });
  // the docs' sample, word for word apart from the ids
  const docs = { session_id: 'sf7', transcript_path: '', cwd: '/tmp/proj', hook_event_name: 'StopFailure', error: 'rate_limit',
    error_details: '429 Too Many Requests', last_assistant_message: 'API Error: Rate limit reached' };
  assert.strictEqual(run(['--hook', 'stop-failure'], { stdin: JSON.stringify(docs), env, script }).code, 0);
  assert.ok(fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'sf7.md')), 'resume ticket written');
  assert.ok(fs.existsSync(path.join(sb.cfg, 'guardian', 'sf7.watch')), 'auto-resume armed at the reset the last render saw');
    // a plain 429 with the bar nowhere near full is not a usage limit
  const far = sandbox(); const farEnv = { CLAUDE_CONFIG_DIR: far.cfg, HOME: far.home };
  render(baseInput({ session_id: 'sf8', rate_limits: { five_hour: { used_percentage: 20, resets_at: SF_NOW() + 3000 } } }), { env: farEnv, script: scriptCopy(far.dir, { autopilot: 'resume' }) });
  run(['--hook', 'stop-failure'], { stdin: JSON.stringify({ ...docs, session_id: 'sf8' }), env: farEnv, script: scriptCopy(far.dir, { autopilot: 'resume' }) });
  assert.ok(!fs.existsSync(path.join(far.cfg, 'resume-tickets', 'sf8.md')), 'the docs sample at 20% is not a usage limit');
  // the limit message Claude Code shows is the error text: its reset is read from there
  const SL = require(SCRIPT);
  const now = Math.floor(Date.UTC(2026, 9, 2, 19, 31) / 1000);
  const lim = SL.limitFromFailure({ session_id: 'nope-2', error: 'rate_limit', last_assistant_message: "You've hit your weekly limit · resets in 2h 5m" }, now);
  assert.deepStrictEqual(lim, { which: 'weekly', reset: now + 2 * 3600 + 300 });
});

test('StopFailure: wired with the guardian only on a Claude Code that has it (2.1.78+), and removed on uninstall', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_CC_VERSION: '2.1.287' };
  run(['--install', '--this-profile'], { env });
  const s = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(Array.isArray(s.hooks.StopFailure) && s.hooks.StopFailure.length === 1, 'one StopFailure group');
  assert.strictEqual(s.hooks.StopFailure[0].matcher, 'rate_limit');
  assert.ok(hasSlug(s, 'StopFailure', 'stop-failure'));
  run(['--uninstall', '--this-profile'], { env });
  const u = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(!(u.hooks && u.hooks.StopFailure && u.hooks.StopFailure.length), 'uninstall strips it');

  const old = sandbox();
  run(['--install', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: old.cfg, HOME: old.home, CCRIG_CC_VERSION: '2.1.50' } });
  const o = JSON.parse(fs.readFileSync(path.join(old.cfg, 'settings.json'), 'utf8'));
  assert.ok(!(o.hooks && o.hooks.StopFailure), 'an older Claude Code never gets an event it does not know');
  assert.ok(hasSlug(o, 'Stop', 'stop'), 'the rest of the guardian is still wired');
});

test('StopFailure: off Windows the install asks `claude --version` directly (no binary read) and wires it', { skip: process.platform === 'win32' && 'POSIX stub' }, () => {
  const sb = sandbox();
  const bin = path.join(sb.dir, 'bin'); fs.mkdirSync(bin, { recursive: true });
  // a native build is not text: the old lookup read this whole file hunting for a .js path and gave up
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "2.1.327 (Claude Code)"\n', { mode: 0o755 });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_CC_VERSION: '', PATH: bin + path.delimiter + process.env.PATH };
  run(['--install', '--this-profile'], { env });
  const s = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(hasSlug(s, 'StopFailure', 'stop-failure'), 'StopFailure wired from the CLI version');
});

test('a render records the Claude Code version on every platform, so install can use it', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_CC_VERSION: '' };
  render(baseInput({ version: '2.1.329' }), { env });
  assert.strictEqual(fs.readFileSync(path.join(sb.cfg, '.ccrig-cc-version'), 'utf8').trim(), '2.1.329');
});

test('StopFailure: a session that drew the bar is checkpointed and armed at the reset Claude Code reports', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  // a live render records a usage sample: the session is interactive, and its last reading was far from the wall
  render(baseInput({ session_id: 'sf1', rate_limits: { five_hour: { used_percentage: 40, resets_at: SF_NOW() + 3000 } } }), { env, script });
  const r = run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput('sf1', { reset_after_seconds: 3600 })), env, script });
  assert.strictEqual(r.code, 0);
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'sf1.checkpoint.json'), 'utf8'));
  assert.match(cp.reason, /limit/);
  assert.strictEqual(cp.window, 'session');
  assert.ok(Math.abs(cp.resets_at - (SF_NOW() + 3600)) <= 5, 'reset from reset_after_seconds');
  assert.ok(fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'sf1.md')), 'resume ticket written');
  assert.ok(fs.existsSync(path.join(sb.cfg, 'guardian', 'sf1.watch')), 'auto-resume armed (the watcher itself is held back by CCBSL_NO_ACT)');
});

test('StopFailure: without reset_after_seconds, the reset comes from the message, then from the last render', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const seen = SF_NOW() + 2 * 3600;
  render(baseInput({ session_id: 'sf3', rate_limits: { five_hour: { used_percentage: 70, resets_at: seen } } }), { env, script });
  run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput('sf3', { last_assistant_message: "You've hit your session limit" })), env, script });
  const cp = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'sf3.checkpoint.json'), 'utf8'));
  assert.strictEqual(cp.resets_at, seen, 'fell back to the reset the last render saw');
  const SL = require(SCRIPT);
  const now = Math.floor(Date.UTC(2026, 9, 2, 19, 31) / 1000); // 12:31pm in Los Angeles
  assert.strictEqual(SL.parseResetText("You've hit your session limit · resets 12:30pm (America/Los_Angeles)", now), Math.floor(Date.UTC(2026, 9, 3, 19, 30) / 1000), 'a time just passed means tomorrow');
  assert.strictEqual(SL.parseResetText('resets 1pm (America/Los_Angeles)', now), Math.floor(Date.UTC(2026, 9, 2, 20, 0) / 1000));
  assert.strictEqual(SL.parseResetText('resets Oct 9, 3pm (America/New_York)', now), Math.floor(Date.UTC(2026, 9, 9, 19, 0) / 1000));
  assert.strictEqual(SL.parseResetText('resets in 2h 5m', now), now + 2 * 3600 + 300);
  assert.strictEqual(SL.parseResetText('Rate limit exceeded', now), null);
  assert.strictEqual(SL.limitFromFailure({ session_id: 'nope-1', error_message: 'weekly limit reached' }, now).which, 'weekly');
});

test('REGRESSION: error "rate_limit" that is not a plan usage limit arms nothing', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  const texts = [
    'Server is temporarily limiting requests (not your usage limit)',
    'Opus is experiencing high load, please use /model to switch to Sonnet',
    'Usage credits required for 1M context',
    'spend limit reached · resets Dec 1',
  ];
  texts.forEach((t, i) => {
    const sid = 'nl' + i;
    render(baseInput({ session_id: sid, rate_limits: { five_hour: { used_percentage: 20, resets_at: SF_NOW() + 14400 } } }), { env, script });
    run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput(sid, { last_assistant_message: t })), env, script });
    assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets', sid + '.md')), 'no ticket: ' + t);
    assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', sid + '.watch')), 'no armed resume: ' + t);
    assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', sid + '.checkpoint.json')), 'no checkpoint: ' + t);
  });
});

test('StopFailure: a session that never drew the bar (claude -p, SDK) gets the ticket but no relaunch; other errors and autopilot off do nothing', () => {
  const sb = sandbox();
  const script = scriptCopy(sb.dir, { autopilot: 'resume' });
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput('sf2', { reset_after_seconds: 3600 })), env, script });
  assert.ok(fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'sf2.md')), 'ticket');
  assert.match(JSON.parse(fs.readFileSync(path.join(sb.cfg, 'guardian', 'sf2.checkpoint.json'), 'utf8')).reason, /limit hit/);
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'sf2.watch')), 'never an unattended relaunch');
  // the guardian's own relaunch hitting the wall again stands down too
  render(baseInput({ session_id: 'sf4', rate_limits: { five_hour: { used_percentage: 40, resets_at: SF_NOW() + 3000 } } }), { env, script });
  run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput('sf4', { reset_after_seconds: 3600 })), env: { ...env, CCBSL_UNATTENDED: '1' }, script });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'guardian', 'sf4.watch')), 'no relaunch loop');
  run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput('sf5', { error: 'server_error' })), env, script });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'sf5.md')), 'server_error is not a usage limit');
  const off = scriptCopy(sandbox().dir, { autopilot: 'off' });
  run(['--hook', 'stop-failure'], { stdin: JSON.stringify(sfInput('sf6', { reset_after_seconds: 60 })), env, script: off });
  assert.ok(!fs.existsSync(path.join(sb.cfg, 'resume-tickets', 'sf6.md')), 'autopilot off: nothing');
});

// ===========================================================================
// onboarding + fonts
// ===========================================================================
test('glyphs ascii: the refined bar is pure ASCII and keeps its width', () => {
  const sb = sandbox();
  const now = Math.floor(Date.now() / 1000);
  const input = baseInput({ session_id: 'gl1', rate_limits: { five_hour: { used_percentage: 92, resets_at: now + 900 }, seven_day: { used_percentage: 30, resets_at: now + 3 * 86400 } } });
  const uni = render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: 'refined' } }).out;
  const asc = render(input, { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: 'refined', CCRIG_GLYPHS: 'ascii' } }).out;
  assert.match(strip(asc), /^[\x20-\x7e\n]*$/, 'only printable ASCII: ' + strip(asc));
  const SL = require(SCRIPT);
  assert.deepStrictEqual(strip(asc).split('\n').map((l) => l.length), strip(uni).split('\n').map((l) => SL.dispWidth(l)), 'same layout, glyph for glyph');
  assert.match(strip(asc), /^v ccrig -+$/m);
  assert.match(strip(asc), /! (session|5h) =+-* 92%/);
});

test('first run: a plan bar with no usage yet says when it appears; an API key or a used session does not', () => {
  const sb = sandbox();
  const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_STYLE: 'refined' };
  const fresh = strip(render({ model: { display_name: 'Opus 5.5' }, workspace: { current_dir: '/tmp/p' } }, { env }).out);
  assert.match(fresh, /plan usage appears after the first reply/);
  const api = strip(render({ model: { display_name: 'Opus 5.5' }, workspace: { current_dir: '/tmp/p' } }, { env: { ...env, ANTHROPIC_API_KEY: 'x' } }).out);
  assert.ok(!/first reply/.test(api), 'an API key never gets plan usage');
  const tp = path.join(sb.dir, 'big.jsonl');
  fs.writeFileSync(tp, 'x'.repeat(10000));
  const used = strip(render({ model: { display_name: 'Opus 5.5' }, workspace: { current_dir: '/tmp/p' }, transcript_path: tp }, { env }).out);
  assert.ok(!/first reply/.test(used), 'a session with history is past its first reply');
  const classic = strip(render({ model: { display_name: 'Opus 5.5' }, workspace: { current_dir: '/tmp/p' } }, { env: { ...env, CCRIG_STYLE: 'classic' } }).out);
  assert.ok(!/first reply/.test(classic), 'classic unchanged');
});

// Behind a Claude apps gateway with a spend limit, Claude Code sends rate_limits.spend_limit (2.1.251+):
// used_percentage and resets_at always, used_usd / limit_usd / period only some of the time (2.1.284+).
const spendInput = (spend, extra = {}) => ({ model: { display_name: 'Opus 5.5' }, workspace: { current_dir: '/tmp/p' }, session_id: 'sp1', rate_limits: { spend_limit: spend, ...extra } });
test('REGRESSION: a spend limit alone draws a spend meter, not "usage after 1st reply"', () => {
  const sb = sandbox();
  const now = R_NOW();
  const raw = render(spendInput({ used_percentage: 96, resets_at: now + 9 * 86400, used_usd: 480, limit_usd: 500, period: 'monthly' }), { env: R_ENV(sb), cols: '200' }).out;
  const out = strip(raw);
  assert.ok(!/first reply/.test(out), 'a spend window is usage: ' + out);
  assert.match(out, /▲ spend ━+╸?─* 96% ↺ \S+ \S+ · \$480 \/ \$500/, 'meter, reset and dollars: ' + out);
  assert.ok(raw.split('\n')[0].includes('38;5;167m'), 'the rule turns red at critical');
});

test('spend limit: drawn beside the 5-hour and weekly windows', () => {
  const sb = sandbox();
  const now = R_NOW();
  const out = strip(render(spendInput({ used_percentage: 40, resets_at: now + 20 * 86400 }, {
    five_hour: { used_percentage: 30, resets_at: now + 3600 }, seven_day: { used_percentage: 20, resets_at: now + 3 * 86400 },
  }), { env: R_ENV(sb), cols: '220' }).out);
  assert.match(out, /session ━+╸?─* 30%/);
  assert.match(out, /weekly ━+╸?─* 20%/);
  assert.match(out, /spend ━+╸?─* 40%/);
  assert.ok(!/▲ spend/.test(out), 'no warning at 40%');
});

test('spend limit: no dollar fields yet shows the percentage only; over 100% says so', () => {
  const sb = sandbox();
  const now = R_NOW();
  const pctOnly = strip(render(spendInput({ used_percentage: 62.8, resets_at: now + 9 * 86400 }), { env: R_ENV(sb), cols: '200' }).out);
  assert.match(pctOnly, /spend ━+╸?─* 63%/);
  assert.ok(!/\$/.test(pctOnly), 'no dollars until the gateway sends them: ' + pctOnly);
  const halfDollar = strip(render(spendInput({ used_percentage: 62.8, resets_at: now + 9 * 86400, used_usd: 314.12 }), { env: R_ENV(sb), cols: '200' }).out);
  assert.ok(!/\$/.test(halfDollar), 'a spend without its limit is not shown: ' + halfDollar);
  const over = strip(render(spendInput({ used_percentage: 112, resets_at: now + 9 * 86400, used_usd: 560, limit_usd: 500 }), { env: R_ENV(sb), cols: '200' }).out);
  assert.match(over, /▲ spend ━{10} 112%/, 'over the limit shows the real number on a full meter: ' + over);
  assert.match(over, /\$560 \/ \$500/);
  const cents = strip(render(spendInput({ used_percentage: 5, resets_at: now + 9 * 86400, used_usd: 2.5, limit_usd: 50 }), { env: R_ENV(sb), cols: '200' }).out);
  assert.match(cents, /\$2\.50 \/ \$50/, 'small amounts keep their cents: ' + cents);
});

test('spend limit: a passed reset reads "reset" and never warns; classic and collapsed show it too', () => {
  const sb = sandbox();
  const now = R_NOW();
  const old = strip(render(spendInput({ used_percentage: 99, resets_at: now - 60 }), { env: R_ENV(sb), cols: '200' }).out);
  assert.match(old, /spend ↺ reset/);
  assert.ok(!/▲/.test(old), 'a refreshed window never alarms: ' + old);
  const classic = strip(render(spendInput({ used_percentage: 96, resets_at: now + 9 * 86400, used_usd: 480, limit_usd: 500 }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, cols: '200' }).out);
  assert.match(classic, /⚠ spend █+░* 96%/, 'classic: ' + classic);
  const script = scriptCopy(sb.dir, { collapsed: true });
  const folded = strip(render(spendInput({ used_percentage: 63, resets_at: now + 9 * 86400 }), { env: R_ENV(sb), script, cols: '200' }).out);
  assert.match(folded, /spend 63%/, 'collapsed: ' + folded);
  const minimal = strip(render(spendInput({ used_percentage: 63, resets_at: now + 9 * 86400 }), { env: R_ENV(sb), script: scriptCopy(sb.dir, { mode: 'minimal' }), cols: '200' }).out);
  assert.match(minimal, /spend 63%/, 'minimal keeps the plan budget: ' + minimal);
  const hidden = strip(render(spendInput({ used_percentage: 63, resets_at: now + 9 * 86400 }), { env: R_ENV(sb), script: scriptCopy(sb.dir, { show: { spend: false } }), cols: '200' }).out);
  assert.ok(!/spend/.test(hidden), '"spend": false hides it: ' + hidden);
});

// ===========================================================================
// Claude Code's own continue at a usage limit (Notification quota_auto_resume_*, 2.1.234+)
// ===========================================================================
// the hooks reference's Notification sample, with the type swapped
const qrInput = (sid, type) => ({ session_id: sid, transcript_path: '', cwd: '/tmp/proj', hook_event_name: 'Notification',
  message: 'Claude Code needs your attention', notification_type: type });
const qrArm = (sb, sid, extra = {}) => {
  const gd = path.join(sb.cfg, 'guardian'); fs.mkdirSync(gd, { recursive: true });
  const cp = { session_id: sid, cwd: sb.dir, reason: 'session limit hit', window: 'session', resets_at: Math.floor(Date.now() / 1000) + 3600, ...extra };
  fs.writeFileSync(path.join(gd, sid + '.checkpoint.json'), JSON.stringify(cp));
  return gd;
};

test('quota_auto_resume stale and fired mark an armed session so its watcher stands down; checkpoint stays', () => {
  for (const type of ['quota_auto_resume_stale', 'quota_auto_resume_fired']) {
    const sb = sandbox(); const sid = 'qr-' + type.slice(-5);
    const gd = qrArm(sb, sid);
    const r = hookRun('quota-resume', qrInput(sid, type), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
    assert.strictEqual(r.code, 0);
    assert.ok(fs.existsSync(path.join(gd, sid + '.standdown')), type + ' leaves the stand-down marker');
    assert.ok(fs.existsSync(path.join(gd, sid + '.checkpoint.json')), 'the checkpoint stays');
  }
});

test('quota_auto_resume_disabled, other types and sessions with nothing armed leave everything alone', () => {
  const sb = sandbox(); const sid = 'qr-keep-1';
  const gd = qrArm(sb, sid); const env = { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home };
  for (const t of ['quota_auto_resume_disabled', 'permission_prompt', 'idle_prompt', '']) hookRun('quota-resume', qrInput(sid, t), { env });
  assert.ok(!fs.existsSync(path.join(gd, sid + '.standdown')), 'still armed');
  hookRun('quota-resume', qrInput('qr-none-1', 'quota_auto_resume_stale'), { env });
  assert.ok(!fs.existsSync(path.join(gd, 'qr-none-1.standdown')), 'no checkpoint, nothing to stand down');
  assert.strictEqual(hookRun('quota-resume', { session_id: '../x', notification_type: 'quota_auto_resume_stale' }, { env }).code, 0);
});

test('a watcher stands down when the notification arrives while it waits; a late wake waits a grace period first', async () => {
  const { spawn } = require('child_process');
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const go = async (sid, notifyAt) => {
    const sb = sandbox();
    const marker = path.join(sb.dir, 'RELAUNCH.txt');
    const stub = path.join(sb.dir, 'claude-stub.sh');
    fs.writeFileSync(stub, '#!/bin/sh\nprintf "%s\\n" "$@" > "' + marker + '"\n'); fs.chmodSync(stub, 0o755);
    const script = scriptCopy(sb.dir, { autopilot: 'resume', autopilotBuffer: 0, updateCheck: false, claudeBin: stub });
    // the reset passed 10 minutes ago (the machine slept): the watcher wakes late
    const gd = qrArm(sb, sid, { resets_at: Math.floor(Date.now() / 1000) - 600 });
    const env = { ...process.env, CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, USERPROFILE: sb.home, CCBSL_NO_ACT: '', CCBSL_NO_NOTIFY: '1',
      CCBSL_WATCH_INTERVAL_MS: '100', CCBSL_QUOTA_GRACE_MS: '1500' };
    const child = spawn(NODE, [script, '--watch', sid], { env, stdio: 'ignore' });
    const exited = new Promise((res) => child.on('exit', res));
    if (notifyAt) { await sleep(notifyAt); hookRun('quota-resume', qrInput(sid, 'quota_auto_resume_stale'), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home }, script }); }
    await exited; await sleep(300);
    return { log: fs.readFileSync(path.join(gd, 'logs', sid + '.log'), 'utf8'), relaunched: fs.existsSync(marker), gd };
  };
  const stood = await go('qr-grace-1', 600);
  assert.match(stood.log, /waiting 2s for Claude Code/);
  assert.match(stood.log, /Claude Code says the open session continues itself \(quota_auto_resume_stale\); standing down/);
  assert.ok(!stood.relaunched, 'no second run of the task');
  assert.ok(fs.existsSync(path.join(stood.gd, 'qr-grace-1.checkpoint.json')), 'the checkpoint stays');
  const fired = await go('qr-grace-2', 0);
  assert.match(fired.log, /reset reached; relaunching/, 'no notification: it still resumes after the grace period');
  if (process.platform !== 'win32') assert.ok(fired.relaunched, 'the stub claude ran'); // a .sh stub cannot run on Windows
});

test('quota-resume hook is wired with the guardian from Claude Code 2.1.234, not before, and uninstall removes it', () => {
  const sb = sandbox();
  run(['--install', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_CC_VERSION: '2.1.287' } });
  const s = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  const g = s.hooks.Notification.find((x) => (x.hooks || []).some((h) => /--hook quota-resume$/.test(h.command || '')));
  assert.ok(g, 'quota-resume wired');
  assert.strictEqual(g.matcher, 'quota_auto_resume_stale|quota_auto_resume_fired');
  run(['--uninstall', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home } });
  const u = JSON.parse(fs.readFileSync(path.join(sb.cfg, 'settings.json'), 'utf8'));
  assert.ok(!hasSlug(u, 'Notification', 'quota-resume'), 'uninstall strips it');
  const old = sandbox();
  run(['--install', '--this-profile'], { env: { CLAUDE_CONFIG_DIR: old.cfg, HOME: old.home, CCRIG_CC_VERSION: '2.1.233' } });
  const o = JSON.parse(fs.readFileSync(path.join(old.cfg, 'settings.json'), 'utf8'));
  assert.ok(!hasSlug(o, 'Notification', 'quota-resume'), 'an older Claude Code never gets it');
  assert.ok(hasSlug(o, 'Stop', 'stop'), 'the rest of the guardian is wired');
});

// Claude Code cuts any status line wider than COLUMNS - 4 with an ellipsis (plus twice statusLine.padding)
const cellsOf = (s) => [...strip(s)].length; // the fixture draws only one-cell glyphs
for (const style of ['refined', 'classic']) {
  test(`REGRESSION: the ${style} bar keeps 4 columns free so Claude Code never cuts its last cells`, () => {
    const sb = sandbox();
    for (const cols of ['60', '68', '80', '120', '142']) {
      const out = render(fullInput(), { env: R_ENV(sb, { CCRIG_STYLE: style }), cols }).out;
      for (const line of out.split('\n')) assert.ok(cellsOf(line) <= Number(cols) - 4, `${style} @${cols}: ${cellsOf(line)} cells in "${strip(line)}"`);
    }
  });
}

// the classic look lays out every segment at its widest, so the limit alert ran past COLUMNS - 4 and
// Claude Code cut `claude --resume` with its own ellipsis
for (const [name, pct, want] of [['critical', 97, /claude --resume/], ['near the limit', 93, /claude --continue/]]) {
  test(`REGRESSION: the classic ${name} alert fits COLUMNS - 4 and keeps its command`, () => {
    const sb = sandbox();
    const input = fullInput({ rate_limits: { five_hour: { used_percentage: 88, resets_at: R_NOW() + 5000 }, seven_day: { used_percentage: pct, resets_at: R_NOW() + 3 * 86400 } } });
    for (const cols of ['40', '60', '68', '72']) {
      const out = render(input, { env: R_ENV(sb, { CCRIG_STYLE: 'classic' }), cols }).out;
      for (const line of out.split('\n')) assert.ok(cellsOf(line) <= Number(cols) - 4, `classic @${cols}: ${cellsOf(line)} cells in "${strip(line)}"`);
      if (Number(cols) >= 60) assert.match(strip(out), want, `@${cols}: the alert still names its command`);
    }
  });
}
test('classic at 120 columns keeps its full-width output', () => {
  const sb = sandbox();
  const input = fullInput({ rate_limits: { five_hour: { used_percentage: 88, resets_at: R_NOW() + 5000 }, seven_day: { used_percentage: 97, resets_at: R_NOW() + 3 * 86400 } } });
  const out = strip(render(input, { env: R_ENV(sb, { CCRIG_STYLE: 'classic' }), cols: '120' }).out);
  assert.match(out, /limit imminent: resume ticket saved, pick up with claude --resume/);
});

test('REGRESSION: statusLine.padding narrows the bar by twice that much more', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'x', padding: 2 } }));
  const out = render(fullInput(), { env: R_ENV(sb), cols: '120' }).out;
  for (const line of out.split('\n')) assert.ok(cellsOf(line) <= 112, `${cellsOf(line)} cells`);
  assert.ok(out.split('\n').some((l) => cellsOf(l) > 100), 'the rule still spans what is left');
  const sb2 = sandbox();
  fs.writeFileSync(path.join(sb2.cfg, 'settings.json'), JSON.stringify({ statusLine: { padding: 'wide' } }));
  const out2 = render(fullInput(), { env: R_ENV(sb2), cols: '120' }).out;
  assert.strictEqual(cellsOf(out2.split('\n')[0]), 115, 'a padding that is not a number counts as none');
});

test('the mod band keeps its own width: only the status line host keeps the 4 columns', () => {
  const sb = sandbox();
  const r = JSON.parse(render(baseInput({ session_id: 'mod-w' }), { env: { CLAUDE_CONFIG_DIR: sb.cfg, HOME: sb.home, CCRIG_HOST: 'mod' }, cols: '120' }).out);
  assert.strictEqual(r.width, 119);
});

test('the padding note shares the locale cache without breaking it, and a rebuilt cache keeps it', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.cfg, 'settings.json'), JSON.stringify({ statusLine: { padding: 1 } }));
  const tmp = path.join(sb.dir, 'tmp'); fs.mkdirSync(tmp);
  const env = R_ENV(sb, { TMPDIR: tmp, TEMP: tmp, TMP: tmp });
  render(fullInput(), { env }); render(fullInput(), { env });
  const own = fs.readdirSync(tmp).find((n) => n.startsWith('ccrig-'));
  const file = path.join(tmp, own || '-', 'ccsl-locale.json');
  assert.ok(fs.existsSync(file), 'the locale cache exists');
  const o = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(o.pad, 1);
  assert.strictEqual(o.days.length, 7, 'the locale answer is still there');
  fs.writeFileSync(file, JSON.stringify({ ...o, at: 1 })); // a day-old locale answer is rebuilt
  render(fullInput(), { env });
  const o2 = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(o2.at > 1 && o2.pad === 1 && o2.padAt === o.padAt, 'rebuilt, padding note kept as it was');
});
