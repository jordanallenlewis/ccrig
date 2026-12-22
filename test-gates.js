#!/usr/bin/env node
/*
 * Quality gates for ccrig. Zero dependencies (node:test, Node 18+). Run by `npm test`
 * alongside test.js / test-unit.js (the file list is pinned in package.json). One file, one
 * shared rule source, covering the three authored output surfaces:
 *   - docs + CLI literals: a plain-voice scan (no em-dash, no AI-tell vocabulary)
 *   - config SSOT: the example config must match the DEFAULTS object, and every CONFIG.<key>
 *     the code reads must exist in DEFAULTS
 *   - flags: README and --help must document the same set of flags
 * The scanners read the EXPORTED DEFAULTS / helpText (the code SSOT), so a gate cannot drift
 * from what the code actually does.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const SL = require('./statusline.js');
const R = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const DOCS = ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md'];

// the ONE shared rule source (extend here; both the docs scan and the literal scan consume it)
const BANNED = [
  { re: /—/, name: 'em-dash' },
  { re: /\b(delv(?:e|es|ing)|seamless(?:ly)?|robust(?:ly|ness)?|comprehensive(?:ly)?|empowers?|empowering|leverag(?:e|es|ed|ing)|streamlin(?:e|ed|ing)|effortless(?:ly)?|cutting[- ]edge|game[- ]?chang\w*|blazing(?:ly)?|supercharged?)\b/i, name: 'AI-tell' },
];

function scanLines(label, text) {
  const hits = [];
  text.split('\n').forEach((line, i) => { for (const b of BANNED) if (b.re.test(line)) hits.push(`${label}:${i + 1} ${b.name}: ${line.trim().slice(0, 80)}`); });
  return hits;
}

// ---- GATE-01: docs voice + CLI-literal voice --------------------------------
test('GATE: docs have no em-dash or AI-tell vocabulary', () => {
  const hits = DOCS.flatMap((f) => scanLines(f, R(f)));
  assert.strictEqual(hits.length, 0, 'banned tells in docs:\n' + hits.join('\n'));
});

test('GATE: statusline.js string literals (comments excluded) have no banned tells', () => {
  // strip block + line comments first (the source comments intentionally use em-dashes), then scan
  // only string literals. The [^:] guard before // keeps :// in URLs inside literals from being cut.
  const src = R('statusline.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const lits = src.match(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g) || [];
  const hits = [];
  for (const lit of lits) for (const b of BANNED) if (b.re.test(lit)) hits.push(`${b.name}: ${lit.slice(0, 80)}`);
  assert.strictEqual(hits.length, 0, 'banned tells in CLI literals:\n' + hits.join('\n'));
});

// ---- GATE-02: example config matches DEFAULTS (the SSOT) ---------------------
function flatten(o, p, out) {
  for (const k of Object.keys(o)) {
    if (k.startsWith('_')) continue;                 // _comment / _guardian etc are doc-only
    const key = p ? p + '.' + k : k;
    const v = o[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return out;
}
test('GATE: statusline.config.example.json matches DEFAULTS', () => {
  const ALLOW_DIFFERENT = new Set(['profileLabels']); // example documents sample labels in _profileLabels; ships {}
  const def = flatten(SL.DEFAULTS, '', {});
  const ex = flatten(JSON.parse(R('statusline.config.example.json')), '', {});
  const defKeys = new Set(Object.keys(def)), exKeys = new Set(Object.keys(ex));
  const missing = [...defKeys].filter((k) => !exKeys.has(k));
  const extra = [...exKeys].filter((k) => !defKeys.has(k));
  assert.strictEqual(missing.length, 0, 'example is MISSING keys from DEFAULTS: ' + missing.join(', '));
  assert.strictEqual(extra.length, 0, 'example has keys NOT in DEFAULTS: ' + extra.join(', '));
  const valueDrift = [...defKeys].filter((k) => !ALLOW_DIFFERENT.has(k.split('.')[0]) && def[k] !== ex[k]);
  assert.strictEqual(valueDrift.length, 0, 'example values drift from DEFAULTS: ' + valueDrift.map((k) => `${k} (${ex[k]} != ${def[k]})`).join(', '));
  assert.deepStrictEqual(JSON.parse(R('statusline.config.example.json')).order, SL.DEFAULT_ORDER, 'example order must equal DEFAULT_ORDER');
});

// ---- GATE-03: every CONFIG.<key> the code reads exists in DEFAULTS -----------
test('GATE: every CONFIG.<key> read exists in DEFAULTS', () => {
  const keys = new Set([...R('statusline.js').matchAll(/CONFIG\.([A-Za-z_]\w*)/g)].map((m) => m[1]));
  const orphans = [...keys].filter((k) => !(k in SL.DEFAULTS));
  assert.strictEqual(orphans.length, 0, 'CONFIG keys read but absent from DEFAULTS: ' + orphans.join(', '));
});

// ---- GATE-04: README <-> --help flag parity ---------------------------------
test('GATE: README and --help document the same flags', () => {
  // internal/never-user-typed ccrig flags + external tool flags (claude/node) documented in prose
  const ALLOWLIST = new Set(['--hook', '--watch', '--continue', '--resume', '--check']);
  const helpFlags = new Set((SL.helpText().match(/--[a-z][a-z-]+/g) || []));
  const readmeFlags = new Set((R('README.md').match(/--[a-z][a-z-]+/g) || []));
  const missingFromReadme = [...helpFlags].filter((f) => !ALLOWLIST.has(f) && !readmeFlags.has(f));
  const missingFromHelp = [...readmeFlags].filter((f) => !ALLOWLIST.has(f) && !helpFlags.has(f));
  assert.strictEqual(missingFromReadme.length, 0, 'flags in --help but not in README: ' + missingFromReadme.join(', '));
  assert.strictEqual(missingFromHelp.length, 0, 'flags in README but not in --help: ' + missingFromHelp.join(', '));
});

// ---- gate for SHELL-01: the shellcheck directive cannot be dropped ----------
test('GATE: claude-profiles.sh keeps its shellcheck shell directive', () => {
  assert.match(R('claude-profiles.sh').split('\n')[0], /^# shellcheck shell=bash/);
});

// ---- gate: the PowerShell profile switcher stays at parity with the bash one ----------
// The project is native on macOS/Windows/Linux, so the .ps1 must define claude-profile with
// every verb the .sh has, and stay console-safe on Windows (ASCII only: no emoji).
test('GATE: claude-profiles.ps1 mirrors claude-profiles.sh (all verbs, ASCII-only, shipped)', () => {
  const ps = R('claude-profiles.ps1');
  assert.match(ps, /function claude-profile/, 'defines the claude-profile function');
  for (const verb of ['list', 'use', 'run', 'new', 'current', 'remove', 'help']) {
    assert.ok(ps.includes(verb), 'ps1 handles the "' + verb + '" verb (parity with the .sh)');
  }
  assert.match(ps, /\$env:CLAUDE_CONFIG_DIR/, 'switches by setting CLAUDE_CONFIG_DIR');
  assert.match(ps, /refusing to remove the default profile/, 'keeps the default-profile safeguard');
  // eslint-disable-next-line no-control-regex
  assert.ok(!/[^\x00-\x7F]/.test(ps), 'ASCII-only so it renders on Windows PowerShell 5.1 consoles');
  const pkg = JSON.parse(R('package.json'));
  assert.ok(pkg.files.includes('claude-profiles.ps1'), 'npm ships the .ps1');
});

// ---- gate: package.json stays consistent with the code (SSOT) + zero-dependency ----
test('GATE: package.json version matches VERSION, bin points at the script, no dependencies', () => {
  const pkg = JSON.parse(R('package.json'));
  assert.strictEqual(pkg.version, SL.VERSION, 'package.json version must equal statusline.js VERSION (npm publish would drift otherwise)');
  assert.strictEqual(pkg.bin && pkg.bin.ccrig, 'statusline.js', 'the ccrig bin must point at statusline.js');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('statusline.js'), 'files must ship statusline.js');
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, 'must stay zero-dependency (C1)');
});

// ---- gate: the Claude Code mod ships the same release as npm ----
// /plugin pins an installed mod to plugin.json's version, so a release that bumps package.json but not
// plugin.json would never reach mod users. The marketplace must list the repo root as the plugin, since
// the mod runs the statusline.js next to it.
test('GATE: the mod manifest versions with the package and the marketplace points at the repo root', () => {
  const pkg = JSON.parse(R('package.json'));
  const plugin = JSON.parse(R('.claude-plugin/plugin.json'));
  const market = JSON.parse(R('.claude-plugin/marketplace.json'));
  assert.strictEqual(plugin.version, pkg.version, '.claude-plugin/plugin.json version must equal package.json version');
  assert.strictEqual(plugin.name, 'ccrig');
  // the marketplace installs the tagged release, never whatever is on main, so the tag must be this version
  const entry = market.plugins.find((p) => p.name === plugin.name);
  assert.ok(entry && entry.source && typeof entry.source === 'object', 'marketplace.json must list ccrig with a github source');
  assert.strictEqual(entry.source.source, 'github');
  assert.strictEqual(entry.source.repo, 'jordanallenlewis/ccrig');
  assert.strictEqual(entry.source.ref, 'v' + pkg.version, 'marketplace.json ref must be the release tag v' + pkg.version);
  assert.deepStrictEqual(JSON.parse(R('hooks/hooks.json')).modules, ['./ccrig.ts']);
  const voice = scanLines('.claude-plugin/plugin.json', R('.claude-plugin/plugin.json'))
    .concat(scanLines('.claude-plugin/marketplace.json', R('.claude-plugin/marketplace.json')));
  assert.strictEqual(voice.length, 0, 'banned tells in the mod manifests:\n' + voice.join('\n'));
});

// ---- gate: the mod's board lamps fire on the same notifications as the wired hook ----
test('GATE: the mod\'s Notification matcher equals NOTIFY_MATCHER', () => {
  const m = /notification_type:\s*\[([^\]]*)\]/.exec(R('hooks/ccrig.ts'));
  assert.ok(m, 'hooks/ccrig.ts must hook classic.Notification with a notification_type list');
  const mod = m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
  assert.deepStrictEqual(mod, SL.NOTIFY_MATCHER.split('|').sort());
});

// ---- gate: the mod's trust surface is the documented one ----
// `claude plugin validate` shows users every mods API call before they install. A new call must be
// added here AND to SECURITY.md in the same change, so the documented surface never drifts.
const MOD_CALLS = [
  '$.clock.after', '$.clock.every', '$.clock.now', '$.command.register', '$.env.get', '$.fs.exists', '$.fs.read',
  '$.plugin.root', '$.process.run', '$.prompt.submit', '$.session.cwd', '$.session.id', '$.session.model',
  '$.session.root', '$.session.usage', '$.session.version', '$.settings.read', '$.ui.close', '$.ui.copy',
  '$.ui.invalidate', '$.ui.log', '$.ui.open', '$.ui.resolve', '$.ui.toast',
];
test('GATE: the mod calls exactly the mods API methods SECURITY.md lists', () => {
  const found = [...new Set(R('hooks/ccrig.ts').match(/\$\.[a-z]+\.[a-zA-Z]+/g) || [])].sort();
  assert.deepStrictEqual(found, [...MOD_CALLS].sort(), 'the mod\'s mods API calls changed: update MOD_CALLS and SECURITY.md');
  const sec = R('SECURITY.md');
  const missing = MOD_CALLS.filter((c) => !sec.includes('`' + c + '`'));
  assert.deepStrictEqual(missing, [], 'SECURITY.md must list every mods API call the mod makes');
});

// ---- gate: the mod's fallback line uses the status line's palette ----
// hooks/lib.ts draws the line the Desktop app (or a machine without Node) sees; its COLOR must match the
// refined DEFAULTS.color in statusline.js, or the two installs look like two products.
test('GATE: hooks/lib.ts COLOR matches statusline.js DEFAULTS.color', () => {
  const lib = fs.readFileSync(path.join(__dirname, 'hooks', 'lib.ts'), 'utf8');
  const m = /export const COLOR = \{([^}]*)\}/.exec(lib);
  assert.ok(m, 'COLOR not found in hooks/lib.ts');
  const { DEFAULTS } = require('./statusline.js');
  for (const pair of m[1].split(',')) {
    const [k, v] = pair.split(':').map((x) => x.trim());
    if (!k) continue;
    assert.strictEqual(Number(v), DEFAULTS.color[k], 'COLOR.' + k + ' in hooks/lib.ts is ' + v + ', statusline.js has ' + DEFAULTS.color[k]);
  }
});

// ---- gate: every CHANGELOG version links to its compare view ----
// GitHub renders `## [1.11.0]` as a link only when a `[1.11.0]: <url>` line exists, and `[Unreleased]`
// must compare from the newest release or it lists shipped changes as unreleased. The link lines once
// stopped at 1.6.1 for five releases; this keeps them complete and in order.
const REPO_URL = 'https://github.com/jordanallenlewis/ccrig';
// published to npm without a git tag, so there is no compare view to link: no link line, and the next
// version compares from the nearest tagged one below it
const UNTAGGED = ['1.2.0', '1.1.2', '1.1.1'];
test('GATE: CHANGELOG.md links every version heading, and [Unreleased] compares from the newest release', () => {
  const log = R('CHANGELOG.md');
  const versions = [...log.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]);
  const links = Object.fromEntries([...log.matchAll(/^\[([^\]\n]+)\]: (\S+)$/gm)].map((m) => [m[1], m[2]]));
  assert.ok(versions.length > 0, 'no version headings found in CHANGELOG.md');
  assert.strictEqual(versions[0], JSON.parse(R('package.json')).version, 'the newest CHANGELOG heading must be the package version');
  assert.strictEqual(links.Unreleased, `${REPO_URL}/compare/v${versions[0]}...HEAD`, '[Unreleased] must compare from v' + versions[0]);
  const tagged = versions.filter((v) => !UNTAGGED.includes(v));
  for (const v of UNTAGGED) assert.strictEqual(links[v], undefined, v + ' has no tag, so CHANGELOG.md must not link it');
  tagged.forEach((v, i) => {
    const want = i + 1 < tagged.length ? `${REPO_URL}/compare/v${tagged[i + 1]}...v${v}` : `${REPO_URL}/releases/tag/v${v}`;
    assert.strictEqual(links[v], want, 'CHANGELOG.md needs the line [' + v + ']: ' + want);
  });
});

// ---- gate: a release rolls the CHANGELOG links forward ----
// .github/release.js turns [Unreleased] into the dated section; it must also move the [Unreleased] link to
// the new tag and add the new version's compare line, or the gate above fails on the release commit.
test('GATE: the release step rewrites the CHANGELOG heading and its link lines', () => {
  const { rollChangelog } = require('./.github/release.js');
  const before = [
    '# Changelog', '', '## [Unreleased]', '', '- New thing.', '', '## [1.2.0] - 2026-01-02', '', '- Old thing.', '',
    `[Unreleased]: ${REPO_URL}/compare/v1.2.0...HEAD`,
    `[1.2.0]: ${REPO_URL}/compare/v1.1.0...v1.2.0`, '',
  ].join('\n');
  const after = rollChangelog(before, '1.2.0', '1.3.0', '2026-02-03');
  assert.strictEqual(after, [
    '# Changelog', '', '## [Unreleased]', '', '## [1.3.0] - 2026-02-03', '', '- New thing.', '', '## [1.2.0] - 2026-01-02', '', '- Old thing.', '',
    `[Unreleased]: ${REPO_URL}/compare/v1.3.0...HEAD`,
    `[1.3.0]: ${REPO_URL}/compare/v1.2.0...v1.3.0`,
    `[1.2.0]: ${REPO_URL}/compare/v1.1.0...v1.2.0`, '',
  ].join('\n'));
  // no [Unreleased] link line to move: refuse rather than release with the links left behind
  assert.strictEqual(rollChangelog(before.replace(/^\[Unreleased\]: .*\n/m, ''), '1.2.0', '1.3.0', '2026-02-03'), null);
});
