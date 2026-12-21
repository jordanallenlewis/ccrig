#!/usr/bin/env node
/*
 * CCRig: a command center for your terminal
 * ---------------------------------------------------------------------------
 * CREDIT: kickstarted by Hannah Stulberg's guide
 *   "Claude Code for Everything: Your Status Line Is Empty (Let's Fix That)"
 *   https://hannahstulberg.substack.com/p/claude-code-for-everything-your-status-line-is-empty
 * Reused: the status-line-as-command-center idea; the color-coded context bar
 * (green<50 / yellow<70 / red); the folder/model/git/usage segments; and the
 * portable "write it as a Node script" approach. A comment on that article (by
 * AstroHan) noted the plan-usage numbers are already in stdin: the basis for
 * this version dropping the API call.
 *
 * Enhanced here: every value comes from Claude Code's OWN stdin JSON
 * (rate_limits, context_window, effort, fast_mode, thinking), so the RENDER is
 * zero-network (no token, no keychain, no 429s, always fresh). The only network
 * call anywhere is an optional once-a-day update check (updateCheck, off with one
 * flag), plus, only if you opt in with "fableLimit": true, a background read of
 * Fable's weekly limit from Anthropic's usage endpoint; the guardian is fully local. Plus: wrapping
 * that tracks live terminal resize; effort + inference-mode flags;
 * unpushed/unpulled commits; date-aware reset times; an active-profile badge;
 * one script for many Claude profiles; and an interactive config editor.
 * Also: a bold ⚠ near-limit warning + resume hint once session/weekly usage
 * crosses `thresholds.usage.warn` (default 90%). Claude Code already
 * persists the full transcript, so the hint just names the command
 * (`claude --continue`) instead of leaving you to remember it mid-crunch.
 * ---------------------------------------------------------------------------
 * SETUP (macOS / Linux / Windows): save this file anywhere, then run
 *   node statusline.js --install
 * It wires your Claude Code settings.json (with a backup) and prints next steps.
 * Restart Claude Code once; edits apply live afterward. `--uninstall` undoes it.
 *
 * CUSTOMIZE: in a Claude Code session run `/statusline-config` (installed by
 * --install) to see every option and change settings conversationally. Or run
 * `node statusline.js --config` for an interactive terminal editor, or hand-edit
 * `statusline.config.json` next to this file, or ~/.ccrig/statusline.config.json for an npm
 * install (see statusline.config.example.json).
 * `--options` prints the current settings. Config is a separate file, so updating
 * this script never wipes it.
 *
 * THE GUARDIAN (on by default, wired by --install; --no-guardian for bar only): the
 * first status line that acts on your limits instead of only showing them. (1) Auto-pause
 * + auto-resume: from ~warn usage it checkpoints the exact work state (todos, last request,
 * git HEAD/dirty) and keeps it CONTINUOUSLY FRESH through the danger band, and in autopilot
 * "resume" (add --auto) a detached sleep-safe watcher relaunches `claude --resume <id> -p`
 * at the reset with a prompt that continues the next step and repeats nothing. The default
 * autopilot is "notify" (checkpoint + desktop ping, nothing unattended). (2) Keep-working:
 * a Stop hook that refuses to pause while todos remain (loop-guarded, yields to real
 * questions; off by default). (3) Time-to-limit forecast in the bar. (4) Cross-profile
 * failover via a shared usage ledger. (5) Compaction-proof checkpoints (PreCompact). All
 * zero-network and reversible; set "autopilot": "off" for no side effects at all.
 * ---------------------------------------------------------------------------
 * CLI (manual only: Claude Code calls this with JSON on stdin and no args):
 *   node statusline.js --install            wire the bar + guardian (backs up settings; --no-guardian = bar only)
 *   node statusline.js --install-guardian   (re)wire the guardian + keep-working (add --auto for hands-free resume)
 *   node statusline.js --uninstall          remove the status line (and any guardian hooks)
 *   node statusline.js --uninstall-guardian remove only the guardian hooks
 *   node statusline.js --doctor             diagnose a broken or missing status line + guardian
 *   node statusline.js --mode <m>           display density: minimal | normal | expanded
 *   node statusline.js --autopilot <m>      limit behaviour: off | notify | resume
 *   node statusline.js --keep-working <b>   keep working while todos remain: on | off
 *   node statusline.js --config             interactive segment/preview editor
 *   node statusline.js --demo [--cols N]    render sample data (great for screenshots)
 *   node statusline.js --selftest           sanity-check rendering on edge inputs
 *   node statusline.js --version | --help
 */

'use strict';
// fs, os and path only: child_process and tty pull in net and stream (about 3ms of a ~50ms render), so they
// are required where a spawn or a terminal check actually happens, never at the top.
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = '1.11.0';

// where updates come from. The npm registry's `latest` decides whether a newer RELEASE exists (a tag push
// publishes it only after CI passes on all three OSes), and a standalone copy downloads that release's
// statusline.js from its git tag, never the moving main branch, so an npm user is never told about a
// version npm cannot install yet. CCBSL_UPDATE_BASE points every fetch at one local dir or mirror instead
// (tests, air-gapped setups) and skips the registry.
const UPDATE_BASE = process.env.CCBSL_UPDATE_BASE || '';
const RELEASE_REGISTRY_URL = process.env.CCBSL_REGISTRY_URL || 'https://registry.npmjs.org/ccrig/latest';
const RELEASE_RAW_BASE = process.env.CCBSL_RELEASE_BASE || 'https://raw.githubusercontent.com/jordanallenlewis/ccrig';
// Supply-chain: paste an Ed25519 PUBLIC key (PEM) here (or set "updatePubkey" in config)
// to REQUIRE that every downloaded update carries a matching statusline.js.sig signature.
// Empty = updates rest on HTTPS/TLS + validation + manual apply (see SECURITY.md). To enable:
//   openssl genpkey -algorithm ed25519 -out key.pem && openssl pkey -in key.pem -pubout
//   sign each release:  openssl pkeyutl -sign -inkey key.pem -rawin -in statusline.js | base64 > statusline.js.sig
const UPDATE_PUBKEY = '';

// ===========================================================================
// DEFAULTS: generic, safe for anyone. Override in statusline.config.json
// (next to this file); your overrides deep-merge over these and survive updates.
// ===========================================================================
const DEFAULT_ORDER = ['profile', 'update', 'folder', 'model', 'downgrade', 'effort', 'flags', 'context', 'cache', 'git', 'agents', 'caveman', 'billing', 'session', 'weekly', 'fable', 'spend', 'forecast', 'resumeHint', 'cost', 'sessionName'];
// what survives in minimal mode; the safety/attention segments stay on purpose
const MINIMAL_KEEP = ['profile', 'update', 'folder', 'model', 'downgrade', 'context', 'git', 'agents', 'forecast', 'resumeHint'];
const MODES = ['minimal', 'normal', 'expanded'];
const DEFAULTS = {
  // minimal: the quiet essentials | normal: your `show` flags | expanded: everything with content
  // switch anytime: node statusline.js --mode <minimal|normal|expanded>  (applies live)
  mode: 'normal',
  order: DEFAULT_ORDER,
  show: {
    profile: 'auto',    // 👤 active Claude profile. 'auto' = only when >1 profile exists; true = always; false = never
    update: true,       // ⬆ shown only when a newer version is available (see updateCheck)
    folder: true,       // 📂 current project (repo-relative)
    model: true,        // ★ model name + [1m] on a 1M-context model
    downgrade: true,    // ⬇ loud alert if the model silently drops tier (Opus → Sonnet) mid-session
    effort: true,       // ⚡ reasoning effort (low…max)
    flags: true,        // fast (when on) / no-think (when thinking is off)
    context: true,      // ctx: color-coded context-window bar
    agents: true,       // 🤖 count of subagents/Task running right now (workflow + subagent support)
    cache: true,        // ⏸ shown only when the prompt cache has gone cold and the next reply re-caches a lot (Claude Code 2.1.251+)
    git: true,          // 🌿 branch ●uncommitted ↑unpushed ↓unpulled
    caveman: true,      // [CAVEMAN] badge if the caveman plugin is active
    billing: true,      // api when a key bills per token; refined shows sub only with "always" (classic: sub or api)
    session: true,      // 5-hour plan-usage bar + reset time
    weekly: true,       // 7-day plan-usage bar + reset time
    fable: true,        // Fable's own weekly bar; drawn only with "fableLimit": true (see below)
    spend: true,        // spend-limit bar + reset (and $ used / $ limit) behind a Claude apps gateway with a spend limit
    forecast: true,     // ⏳ predictive time-to-limit + pace verdict (Feature 3), shown only when it has something to say
    resumeHint: true,   // ⚠ shown only past thresholds.usage.warn: how to pick back up after reset
    cost: false,        // session $ + lines +added/-removed
    sessionName: false, // the session's title
  },
  thresholds: {
    context: { green: 50, yellow: 70 }, // % filled → color
    usage: { green: 50, yellow: 80, warn: 90, critical: 95 }, // warn: ⚠ + checkpoint + resume ticket; critical: ping + autopilot
  },
  resetStyle: 'auto',   // 'auto' (the locale's clock) | 'clock' (10:40a) | 'clock24' (14:40) | 'relative' (2h14m)
  // East Asian Ambiguous glyphs (─ ━ │ ▲ ●): 'auto' counts them 2 cells wide under a ja/zh/ko locale | 'narrow' | 'wide'
  ambiguousWidth: 'auto',
  // 'unicode' (━ ─ │ ▲ ↺ ●) | 'ascii' (= - | ! @ *) for a font without them: legacy Windows conhost with
  // Consolas, Lucida Console or Courier New draws boxes for some. CCRIG_GLYPHS sets it for one terminal.
  glyphs: 'unicode',
  resumeTickets: true,  // at critical usage, save resume-tickets/<session>.md with the exact pick-up command
  // ---- Guardian: keep working through soft stops, and survive the hard limit wall ----
  // Feature 2 (Relentless mode): a Stop hook keeps the session working while todos remain.
  //   false | true | { maxContinues: 25, maxStuck: 3 }.  Needs `--install-guardian` to wire the hook.
  keepWorking: false,
  // Feature 1 (Limit Autopilot): what to do when a window crosses `thresholds.usage.critical`.
  //   'off'    do nothing beyond the resume ticket (checkpoint/notify/continuous-refresh all disabled)
  //   'notify' desktop notification + a rich, continuously-refreshed checkpoint (the shipped default)
  //   'resume' also relaunch `claude --resume <id>` automatically when the window resets (add --auto)
  // Default 'notify': the guardian is on out of the box (checkpoint + ticket + desktop ping), but it
  // never launches a background process unattended. Set 'off' for a bar-only, side-effect-free install.
  autopilot: 'notify',
  // Continuous-refresh: while a window is in the danger band (>= warn), re-write the checkpoint on the
  // render loop (~every 10s) so an auto-resume reflects the LATEST completed step, not a stale snapshot
  // from when the limit was first crossed. Off -> the checkpoint is written once and coarsely refreshed.
  continuousCheckpoint: true,
  autopilotBuffer: 45,       // seconds to wait past resets_at before an auto-resume relaunch
  autopilotWeekly: false,    // also auto-relaunch for the 7-day window (days-long waits are less reliable; off by default)
  autopilotFailover: false,  // Feature 4: prefer a profile that still has headroom over waiting for the reset
  // Opt-in: let the UNATTENDED auto-resume relaunch bypass permission prompts. The relaunch is
  // headless (`claude --resume -p`) and cannot answer a prompt, so without this a permission gate
  // stalls the pickup. Off by default because it is a real "skip permission checks" escalation;
  // the relaunch prompt still tells the model to favour reversible actions and stop before anything
  // destructive/irreversible. Only affects the guardian's own relaunch, never your interactive session.
  autopilotBypassPermissions: false,
  claudeBin: 'claude',       // how to invoke Claude Code from the watcher (absolute path if not on PATH)
  // Feature 3 (time-to-limit forecast): predictive burn-rate ETA + pace verdict in the bar.
  forecast: true,
  // Feature 4 (cross-profile hint): OFF by default — it writes to a shared ~/.claude-usage-ledger
  // outside your config dir, and cross-account use is a per-user judgement. Opt in with "ledger": true.
  ledger: false,
  cacheColdTokens: 100000,   // the cache segment shows once the next reply would re-cache at least this many tokens
  downgradeAlert: true,      // ⬇ warn when Claude Code moves the session to a lower model by itself (exact on 2.1.251+; before that, a tier drop at 50%+ usage)
  // Opt-in: Fable's own weekly limit. Claude Code hands the status line only the 5-hour and all-models
  // weekly windows, so with this on a detached background check (at most once a minute, never during a
  // render) reads your Claude sign-in token and asks Anthropic's usage endpoint, the one /usage reads,
  // for the Fable row, then caches it for the bar. OFF by default: it is CCRig's only authenticated call.
  fableLimit: false,
  // Cross-session attention board (`--board`): each live render publishes this session's
  // state to a shared dir so `--board` can show every session across your worktrees/profiles.
  // OFF by default (it writes cwd/model/usage outside the config dir, like the ledger).
  sessionBoard: false,
  // How long a finished (green) session stays green on the board before it goes grey.
  boardDecayMinutes: 30,
  // Desktop ping when a session watched by `--board --watch` starts waiting on a human.
  boardNotify: true,
  // Re-inject a rules file after Claude Code compacts context (SessionStart source=compact),
  // in case compaction drops your project rules. false | true (=CLAUDE.md) | "path/to/file".
  reinjectOnCompact: false,
  // Update notifications: a once-a-day background check pings the public GitHub repo for a
  // newer version and shows an ⬆ badge. The RENDER stays zero-network (it only reads a local
  // cache the background check wrote). A single unauthenticated GET; set false to disable.
  updateCheck: true,
  // Opt-in: when the daily check finds a newer release, install it in the background. An npm install
  // runs `npm install -g ccrig@<version>` into its own prefix (only if you can write there: never sudo);
  // a standalone copy takes the validated, backed-up --update swap; a git clone is left to you.
  autoUpdate: false,
  // Supply-chain: paste an Ed25519 PUBLIC key (PEM) here to REQUIRE that every downloaded --update
  // carries a matching statusline.js.sig signature (see the header for the openssl commands). Empty =
  // TLS-only (the default): the download is still validated + backed up, just not signature-checked.
  updatePubkey: '',
  gitCacheMs: 10000,    // cache git state this long so big repos don't re-shell on every render (0 = off)
  reserveCols: 1,       // safety margin subtracted from terminal width
  // Map a Claude config-dir name to a profile label. Unlisted dirs derive their
  // label from the name (e.g. .claude-work -> "work"). Leave {} for pure auto.
  profileLabels: {},
  // 'refined' (default): a rule line above the bar, text labels, thin meters, color only where it
  // means something. 'classic': the pre-1.9 look (emoji icons, block bars, one hue per segment).
  style: 'refined',
  // refined only: draw a full-width rule above the bar so it reads apart from the transcript.
  // It turns amber, then red, as a usage window nears its limit. false = no rule.
  rule: true,
  // fold the whole CCRig section down to one summary line (ccrig collapse | expand | toggle, /ccrig:toggle)
  collapsed: false,
  // 256-color codes: https://www.ditig.com/256-colors-cheat-sheet
  // Mid-luminance hues, so the bar stays legible on dark AND light terminals. Plain values use the
  // terminal's own foreground. Omitted keys fall back to the active style's palette.
  color: {
    dim: 245, folder: 74, model: 140, effort: 173, flag: 73, caveman: 172,
    green: 71, yellow: 178, red: 167, sky: 74, update: 178, agents: 140,
    profileDefault: 74, profilePersonal: 168, // profile badge hues
    rule: 240, sep: 240, track: 243,          // refined chrome: the rule, the │ between segments, a meter's empty track
  },
};
// the pre-1.9 palette, used when style is 'classic'
const CLASSIC_COLOR = {
  dim: 245, folder: 75, model: 111, effort: 179, flag: 45, caveman: 172,
  green: 78, yellow: 214, red: 203, sky: 75, update: 220, agents: 141,
  profileDefault: 39, profilePersonal: 213,
  rule: 240, sep: 245, track: 245,
};
const STYLES = ['refined', 'classic'];

// ---- config loading: deep-merge statusline.config.json over DEFAULTS ----
// npm replaces the whole package directory on every update, so a config saved next to an npm-installed
// script was wiped by `npm install -g ccrig@latest`. An npm install keeps its config in ~/.ccrig instead;
// a standalone or git copy keeps it next to the script, where --update never touches it.
// The Claude Code mod (hooks/ccrig.ts) runs this file out of the plugin cache, which /plugin also replaces
// on every update, so it sets CCRIG_HOST=mod and shares the npm location: one config for both installs.
// Beside a wired standalone or git copy, which keeps its config next to that copy, the mod names that file in
// CCRIG_MOD_CONFIG, so its toasts, band and /ccrig follow the settings the wired bar follows.
const LEGACY_CONFIG_PATH = path.join(__dirname, 'statusline.config.json');
const MOD_HOST = process.env.CCRIG_HOST === 'mod';
const MOD_CONFIG_PATH = MOD_HOST ? modConfigPath(process.env.CCRIG_MOD_CONFIG) : '';
const CONFIG_PATH = MOD_CONFIG_PATH || ((MOD_HOST || /[\\/]node_modules[\\/]/.test(__dirname)) ? path.join(homeDirSafe(), '.ccrig', 'statusline.config.json') : LEGACY_CONFIG_PATH);
// only an absolute path to a file named statusline.config.json counts
// A wired bar runs from its script's real path (symlinks resolved), so its config sits beside the real
// script, or in ~/.ccrig when that is an npm install. The mod names the path as written in settings.json:
// follow the statusline.js beside it to the same answer. No script there: keep the path as given.
function modConfigPath(p) {
  p = String(p || '');
  if (!path.isAbsolute(p) || path.basename(p) !== 'statusline.config.json') return '';
  p = path.normalize(p);
  let real;
  try { real = fs.realpathSync(path.join(path.dirname(p), 'statusline.js')); } catch { return p; }
  if (/[\\/]node_modules[\\/]/.test(path.dirname(real))) return ''; // the same test the bar makes on its own directory
  return path.join(path.dirname(real), 'statusline.config.json');
}
function homeDirSafe() { try { return os.homedir(); } catch { return process.env.HOME || process.env.USERPROFILE || os.tmpdir(); } }
// a JSON file saved by a Windows editor (or PowerShell 5.1 Set-Content -Encoding UTF8) can start with a
// UTF-8 BOM, which JSON.parse rejects
function parseJsonText(s) { return JSON.parse(String(s).replace(/^\uFEFF/, '')); }
function readConfigFile() {
  try { return parseJsonText(fs.readFileSync(CONFIG_PATH, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT' || CONFIG_PATH === LEGACY_CONFIG_PATH || CONFIG_PATH === MOD_CONFIG_PATH) throw e; }
  // first run of an npm install that still has a config beside the script: adopt it and move it out
  const legacy = parseJsonText(fs.readFileSync(LEGACY_CONFIG_PATH, 'utf8'));
  try { fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true }); fs.copyFileSync(LEGACY_CONFIG_PATH, CONFIG_PATH); } catch {}
  return legacy;
}
function clone(x) { return (x && typeof x === 'object') ? JSON.parse(JSON.stringify(x)) : x; }
function deepMerge(base, over) {
  const out = clone(base);
  if (over && typeof over === 'object' && !Array.isArray(over)) {
    for (const k of Object.keys(over)) {
      out[k] = (out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) && over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]))
        ? deepMerge(out[k], over[k]) : clone(over[k]);
    }
  }
  return out;
}
function loadConfig() {
  let merged, user = null;
  try { user = readConfigFile(); merged = deepMerge(DEFAULTS, user); }
  catch { merged = clone(DEFAULTS); }
  // a hand-edited config can null out a whole section; restore anything critical
  for (const k of ['show', 'thresholds', 'color', 'profileLabels']) {
    if (!merged[k] || typeof merged[k] !== 'object' || Array.isArray(merged[k])) merged[k] = clone(DEFAULTS[k]);
  }
  for (const k of ['context', 'usage']) {
    if (!merged.thresholds[k] || typeof merged.thresholds[k] !== 'object' || Array.isArray(merged.thresholds[k])) merged.thresholds[k] = clone(DEFAULTS.thresholds[k]);
    for (const key of Object.keys(DEFAULTS.thresholds[k])) { // non-numeric values break bar colors silently
      if (typeof merged.thresholds[k][key] !== 'number') merged.thresholds[k][key] = DEFAULTS.thresholds[k][key];
    }
  }
  if (!STYLES.includes(merged.style)) merged.style = 'refined';
  if (merged.glyphs !== 'ascii' && merged.glyphs !== 'unicode') merged.glyphs = 'unicode';
  if (process.env.CCRIG_GLYPHS === 'ascii' || process.env.CCRIG_GLYPHS === 'unicode') merged.glyphs = process.env.CCRIG_GLYPHS;
  // CCRIG_STYLE picks the look for one terminal or one run without touching the shared config
  if (STYLES.includes(process.env.CCRIG_STYLE)) merged.style = process.env.CCRIG_STYLE;
  // A key the user never set takes the ACTIVE style's palette. A saved value that only repeats the
  // classic default (the old example config shipped the whole block) is not a real choice either,
  // so under 'refined' it yields to the refined palette instead of pinning the old colors.
  const userColor = (user && user.color && typeof user.color === 'object' && !Array.isArray(user.color)) ? user.color : {};
  const palette = merged.style === 'classic' ? CLASSIC_COLOR : DEFAULTS.color;
  for (const k of Object.keys(DEFAULTS.color)) {
    const u = userColor[k];
    const chosen = Number.isInteger(u) && u >= 0 && u <= 255 && !(merged.style === 'refined' && u === CLASSIC_COLOR[k]);
    merged.color[k] = chosen ? u : palette[k];
  }
  // numeric keys flow straight into width math / cache TTLs; a hand-edited non-numeric or
  // negative value must not disable wrapping (NaN width) or inflate the terminal width.
  const rc = Number(merged.reserveCols);
  merged.reserveCols = (Number.isFinite(rc) && rc >= 0) ? Math.floor(rc) : DEFAULTS.reserveCols;
  const gc = Number(merged.gitCacheMs);
  merged.gitCacheMs = (Number.isFinite(gc) && gc >= 0) ? Math.floor(gc) : DEFAULTS.gitCacheMs;
  const bd = Number(merged.boardDecayMinutes); // 0 or negative would make every finished session instantly grey
  merged.boardDecayMinutes = (Number.isFinite(bd) && bd > 0) ? Math.floor(bd) : DEFAULTS.boardDecayMinutes;
  if (!Array.isArray(merged.order) || !merged.order.length) merged.order = clone(DEFAULT_ORDER);
  else {
    // MIGRATION: a saved/example `order` from an older version is missing segments added
    // since (update, downgrade, agents, ...). Union them in next to their default neighbour,
    // so new segments (incl. the downgrade safety alert) surface instead of silently vanishing.
    // Visibility is still governed by each segment's `show` flag; this only fixes `order`.
    for (let i = 0; i < DEFAULT_ORDER.length; i++) {
      const name = DEFAULT_ORDER[i];
      if (merged.order.includes(name)) continue;
      let at = merged.order.length;
      for (let j = i - 1; j >= 0; j--) { const idx = merged.order.indexOf(DEFAULT_ORDER[j]); if (idx !== -1) { at = idx + 1; break; } }
      merged.order.splice(at, 0, name);
    }
  }
  if (!MODES.includes(merged.mode)) merged.mode = 'normal';
  return merged;
}
let CONFIG = loadConfig();

// ===========================================================================
// low-level helpers
// ===========================================================================
// os.homedir() can throw (arbitrary-UID containers with no passwd entry); never die for it
const HOME = homeDirSafe();
const CFG = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const K = CONFIG.color;
// NO_COLOR (https://no-color.org): no color at all. Bold stays, it is not a color, and the refined look
// still reads without color: heavy ━ against a thin ─ track, and the ▲ on a window near its limit.
const NOCOLOR = !!process.env.NO_COLOR;
const c = (n, s) => (NOCOLOR ? String(s) : `\x1b[38;5;${n}m${s}\x1b[0m`);
const cBold = (n, s) => (NOCOLOR ? `\x1b[1m${s}\x1b[0m` : `\x1b[1m\x1b[38;5;${n}m${s}\x1b[0m`);
// the refined look (default) vs the pre-1.9 'classic' one; read live so --config can preview both
function isRefined() { return CONFIG.style !== 'classic'; }
// switch the look live (the --config preview): colors still on the old palette move to the new one
function setStyle(style) {
  const from = CONFIG.style === 'classic' ? CLASSIC_COLOR : DEFAULTS.color, to = style === 'classic' ? CLASSIC_COLOR : DEFAULTS.color;
  for (const k of Object.keys(to)) if (K[k] === from[k]) K[k] = to[k];
  CONFIG.style = style;
}
function sepStr() { return isRefined() ? c(K.sep, ' │ ') : c(K.dim, ' │ '); }
const SEP = sepStr(); // for its width (the mod reads it); layout asks sepStr() so a style change applies
const lbl = (s) => c(K.dim, s);
const warnGlyph = () => (isRefined() ? '▲' : '⚠');
// stdin numbers are untrusted: a percentage outside 0..100 (or NaN, or a string) must not draw a 250% bar
function normPct(v) { return (typeof v === 'number' && Number.isFinite(v)) ? Math.max(0, Math.min(100, v)) : null; }
// a reset time in milliseconds (a future Claude Code, or a hand-built input) would read as year 50000
function normEpoch(v) { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null; return v > 1e12 ? Math.floor(v / 1000) : v; }
// the number beside a meter: never "100%" before the window is truly full, never "0%" once anything is used
function pctText(p) { const r = Math.round(p); return (r >= 100 && p < 100) ? '99%' : (r === 0 && p > 0) ? '<1%' : r + '%'; }
function levelColor(pct, t, redAt) { const red = redAt == null ? t.yellow : redAt; return pct <= t.green ? K.green : pct < red ? K.yellow : K.red; }
// a thin meter at half-cell resolution: heavy ━ for the filled part, a thin ─ track for the rest
function meter(pct, width, col) {
  const units = width * 2;
  let n = Math.round((pct / 100) * units);
  if (pct > 0 && n < 1) n = 1;                 // anything used shows a sliver
  if (pct < 100 && n >= units) n = units - 1;  // only a true 100% fills the meter
  const full = n >> 1, half = n & 1, rest = width - full - half;
  const fill = '━'.repeat(full) + (half ? '╸' : '');
  return (fill ? c(col, fill) : '') + (rest ? c(K.track, '─'.repeat(rest)) : '');
}
// cut an ANSI-colored string to `w` cells, ending in '…', without splitting an escape or a wide glyph
function truncAnsi(s, w) {
  if (dispWidth(s) <= w) return s;
  if (w <= 0) return '';
  const esc = /\x1b\[[0-9;]*m/y;
  let out = '', used = 0, i = 0;
  while (i < s.length) {
    esc.lastIndex = i;
    const m = esc.exec(s);
    if (m) { out += m[0]; i += m[0].length; continue; }
    const cp = s.codePointAt(i), ch = String.fromCodePoint(cp), cw = glyphWidth(cp);
    if (used + cw > w - glyphWidth(0x2026)) break; // room for the '…' (2 cells when ambiguous glyphs are wide)
    out += ch; used += cw; i += ch.length;
  }
  return out + '\x1b[0m…';
}

// Print the render (or a hook's answer) in one synchronous write. To a pipe, socket or file it goes straight
// through fs.writeSync, which skips building process.stdout (that loads net and stream) and is finished before
// any process.exit. A terminal keeps process.stdout, which writes Unicode correctly to a Windows console.
function writeOut(s) {
  const buf = Buffer.from(String(s), 'utf8');
  let off = 0;
  try {
    if (!fs.fstatSync(1).isCharacterDevice()) {
      while (off < buf.length) { const n = fs.writeSync(1, buf, off); if (!(n > 0)) break; off += n; }
      if (off >= buf.length) return;
    }
  } catch (e) { if (e && e.code === 'EPIPE') return; } // the reader is gone: nothing left to tell
  process.stdout.write(off ? buf.subarray(off) : buf);
}
function readFileSafe(f) { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }
function settingsVal(key) {
  try { return parseJsonText(readFileSafe(path.join(CFG, 'settings.json')))[key]; } catch { return undefined; }
}

// terminal cell width of ONE codepoint: 0 (VS16/ZWJ), 2 (wide/fullwidth/emoji-presentation), else 1.
// Flat integer comparisons only (this is on the hot path, C3): no regex, no per-call allocation.
// Emoji_Presentation code points below U+1F000 (Unicode East Asian Width W)
const EMOJI_WIDE_BMP = new Set([0x231A, 0x231B, 0x23E9, 0x23EA, 0x23EB, 0x23EC, 0x23F0, 0x25FD, 0x25FE, 0x2614, 0x2615,
  0x2648, 0x2649, 0x264A, 0x264B, 0x264C, 0x264D, 0x264E, 0x264F, 0x2650, 0x2651, 0x2652, 0x2653, 0x267F, 0x2693, 0x26AA,
  0x26AB, 0x26BD, 0x26BE, 0x26C4, 0x26C5, 0x26CE, 0x26D4, 0x26EA, 0x26F2, 0x26F3, 0x26F5, 0x26FA, 0x26FD, 0x2705, 0x270A,
  0x270B, 0x2728, 0x274C, 0x274E, 0x2753, 0x2754, 0x2755, 0x2757, 0x2795, 0x2796, 0x2797, 0x27B0, 0x27BF, 0x2B1B, 0x2B1C,
  0x2B50, 0x2B55]);
function glyphWidth(cp) {
  if (cp === 0xFE0F || cp === 0x200D) return 0;                 // variation selector / ZWJ
  if (cp >= 0x1F000) return 2;                                  // astral emoji & symbols
  if (cp === 0x26A1 || cp === 0x2600 || cp === 0x26A0 || cp === 0x23F3) return 2; // ⚡ ☀ ⚠ ⏳ (⬆/⬇ stay 1)
  if (EMOJI_WIDE_BMP.has(cp)) return 2;                          // BMP emoji terminals draw 2 cells wide (✅ ❌ ⭐ ☕ ...)
  // East Asian Wide / Fullwidth ranges that actually occur in folder/branch/session names.
  // 0xFF00-0xFF60 is fullwidth (wide); halfwidth kana 0xFF61-0xFF9F stays 1 (deliberately excluded).
  if ((cp >= 0x1100 && cp <= 0x115F) || (cp >= 0x2E80 && cp <= 0x303E) ||
      (cp >= 0x3041 && cp <= 0x33FF) || (cp >= 0x3400 && cp <= 0x4DBF) ||
      (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0xAC00 && cp <= 0xD7A3) ||
      (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE30 && cp <= 0xFE4F) ||
      (cp >= 0xFF00 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6)) return 2;
  if (AMBIG_WIDE && AMBIGUOUS.has(cp)) return 2;
  return 1;
}
// East Asian Ambiguous glyphs CCRig draws (─ ━ ╸ │ ▾ ▸ ▲ ● ○ ↺ ↑ ↓ · … █ ░): one cell in most terminals,
// two in one set to "ambiguous = wide", which is common in Japanese, Chinese and Korean setups. Counting
// them right keeps every line inside the terminal there.
const AMBIGUOUS = new Set([0x2500, 0x2501, 0x2502, 0x2578, 0x25BE, 0x25B8, 0x25B2, 0x25CF, 0x25CB, 0x21BA, 0x2191, 0x2193, 0x00B7, 0x2026, 0x2588, 0x2591]);
// CCRIG_AMBIGUOUS (one terminal) > "ambiguousWidth" > auto: wide under a ja, zh or ko locale
function ambiguousMode(setting, env) {
  env = env || process.env;
  const o = String(env.CCRIG_AMBIGUOUS || '').toLowerCase();
  if (o === 'wide' || o === 'narrow') return o;
  if (setting === 'wide' || setting === 'narrow') return setting;
  return /^(ja|zh|ko)([_.@-]|$)/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '') ? 'wide' : 'narrow';
}
let AMBIG_WIDE = CONFIG.glyphs !== 'ascii' && ambiguousMode(CONFIG.ambiguousWidth) === 'wide';
// glyphs: "ascii": every refined glyph swapped for a one-cell ASCII stand-in, after layout (widths are
// identical, so nothing reflows). Meters read ====---- and warnings !, which survive any font.
const ASCII_GLYPHS = { '━': '=', '╸': '-', '─': '-', '│': '|', '▾': 'v', '▸': '>', '▲': '!', '●': '*', '○': 'o', '↺': '@', '↑': '^', '↓': 'v', '·': '-', '…': '~' };
function glyphsOut(s) { return CONFIG.glyphs === 'ascii' && isRefined() ? s.replace(/[━╸─│▾▸▲●○↺↑↓·…]/g, (ch) => ASCII_GLYPHS[ch]) : s; }
// `n` cells of a one-glyph fill (a rule), whatever width the glyph takes in this terminal
function fillCells(ch, n) { return n > 0 ? ch.repeat(Math.floor(n / glyphWidth(ch.codePointAt(0)))) : ''; }
// display width: strip ANSI, then sum per-codepoint cell widths
function dispWidth(s) {
  s = s.replace(/\x1b\[[0-9;]*m/g, '');
  let w = 0;
  for (const ch of s) w += glyphWidth(ch.codePointAt(0));
  return w;
}

// greedily pack segments into lines no wider than the terminal (dynamic wrap)
function wrapSegments(segs, width) {
  const sepW = dispWidth(SEP);
  const lines = [];
  let cur = [], curW = 0;
  for (const s of segs) {
    const sw = dispWidth(s);
    const add = cur.length ? sepW + sw : sw;
    if (cur.length && curW + add > width) { lines.push(cur.join(SEP)); cur = [s]; curW = sw; }
    else { cur.push(s); curW += add; }
  }
  if (cur.length) lines.push(cur.join(SEP));
  return lines.join('\n');
}

// refined layout. Segments come in groups (who/where, meters, the limit alert); a group stays on one
// line when it can, so "weekly" is never stranded on a line of its own. Each segment carries its
// narrower variants (full -> compact -> tiny), used only when the full form would not fit, and the
// last resort is a clean '…' cut: no line ever runs past the terminal edge.
const SEG_GROUP = { context: 'meter', session: 'meter', weekly: 'meter', fable: 'meter', spend: 'meter', forecast: 'meter', resumeHint: 'alert' };
function groupOf(name) { return SEG_GROUP[name] || 'id'; }
// `indent`: cells the first line gives up (the fold glyph when there is no rule line above the bar)
function layoutItems(items, width, indent) {
  const SEP = sepStr(), sepW = dispWidth(SEP);
  const groups = [];
  for (const g of ['id', 'meter', 'alert']) {
    const members = items.filter((it) => groupOf(it.name) === g);
    if (members.length) groups.push({ g, members });
  }
  const pick = (it, level) => it.v[Math.min(level, it.v.length - 1)];
  const rowWidth = (strs) => strs.reduce((n, s, i) => n + dispWidth(s) + (i ? sepW : 0), 0);
  const lines = [];
  let cur = [], curW = 0;
  const lim = () => (lines.length ? width : width - (indent || 0));
  const flush = () => { if (cur.length) lines.push(cur.join(SEP)); cur = []; curW = 0; };
  // how many lines a run of segments takes when packed greedily
  const lineCount = (strs) => { let n = 1, w = 0; strs.forEach((s, i) => { const sw = dispWidth(s); if (i && w + sepW + sw > width) { n++; w = sw; } else w += (i ? sepW : 0) + sw; }); return n; };
  for (const { g, members } of groups) {
    const maxLevel = Math.max(...members.map((it) => it.v.length - 1));
    // one size for the whole group (no full meter beside a shrunken one). Each step down in size
    // must buy back more than half a line, so a wide terminal keeps its bars and a narrow one gets
    // the compact forms. A segment wider than the terminal even at its smallest is cut. Below 100
    // columns the meters start at their compact form, so a narrower terminal never gets longer labels.
    let strs = null, best = Infinity, bestCost = Infinity;
    for (let lv = (g === 'meter' && width < 100 ? Math.min(1, maxLevel) : 0); lv <= maxLevel; lv++) {
      const cand = members.map((it) => pick(it, lv));
      if (cand.some((s) => dispWidth(s) > width)) continue;
      const n = lineCount(cand), cost = n + 0.6 * lv;
      if (cost < bestCost) { bestCost = cost; best = n; strs = cand; }
    }
    if (!strs) strs = members.map((it) => it.v.find((v) => dispWidth(v) <= width) || truncAnsi(it.v[it.v.length - 1], width));
    const together = best === 1;
    const gw = rowWidth(strs);
    // the alert always gets its own line; another group joins the current line only if it fits whole
    if (g === 'alert' || (cur.length && (!together || curW + sepW + gw > lim()))) flush();
    for (const s of strs) {
      const sw = dispWidth(s);
      if (cur.length && curW + sepW + sw > lim()) flush();
      curW += (cur.length ? sepW : 0) + sw; cur.push(s);
    }
    if (g === 'alert') flush();
  }
  flush();
  // a lone segment that fit the full width can still be wider than the indented first line
  if (indent && lines.length && dispWidth(lines[0]) > width - indent) lines[0] = truncAnsi(lines[0], width - indent);
  return lines;
}
// the color for how close a limit is: the rule line, and the fold glyph that stands in for it
function levelTint(level, quiet) { return level === 'critical' ? K.red : level === 'warn' ? K.yellow : quiet; }
// with "rule": false the section still shows it can fold: ▾ as the first cell of the first line
function foldMark(level) { return c(levelTint(level, K.dim), '▾') + ' '; }
// the rule that sets the bar apart from the transcript above it, tinted by how close a limit is
function ruleLine(width, level) {
  const col = levelTint(level, K.rule);
  const label = '▾ ccrig ';
  if (width < dispWidth(label) + 4) return c(col, fillCells('─', Math.max(1, width)) || '─');
  return c(K.dim, label) + c(col, fillCells('─', width - dispWidth(label)));
}

// color-coded block bar. `redAt` (default t.yellow) is the % at which the fill turns red;
// usageSeg passes the warn threshold so the bar escalates WITH the ⚠ label, not a tier early.
function bar(pct, width, t, redAt) {
  pct = Math.max(0, Math.min(100, pct));
  // reserve the final block for a TRUE 100%, so a limit bar does not read "full" at ~94% (Math.round did)
  const filled = pct >= 100 ? width : Math.min(width - 1, Math.floor((pct / 100) * width));
  const red = redAt == null ? t.yellow : redAt;
  const col = pct <= t.green ? K.green : pct < red ? K.yellow : K.red;
  return c(col, '█'.repeat(filled)) + c(K.dim, '░'.repeat(width - filled));
}

// live terminal width: COLUMNS (Claude Code re-passes it on every resize) first;
// ioctl / stdout fallbacks for when this runs outside Claude Code.
function ttyWidth() {
  let fd = null, ws = null;
  try {
    fd = fs.openSync('/dev/tty', 'r+');
    ws = new (require('tty').WriteStream)(fd);
    if (ws.columns > 0) return ws.columns;
  } catch { /* no controlling tty */ }
  finally { if (ws) { try { ws.destroy(); } catch {} } else if (fd != null) { try { fs.closeSync(fd); } catch {} } }
  return null;
}
function getWidth() {
  const e = parseInt(process.env.COLUMNS, 10);
  if (e > 0) return e;
  const t = ttyWidth();
  if (t) return t;
  if (process.stdout && process.stdout.columns) return process.stdout.columns;
  return 100;
}

// truncate a folder to fit `max` terminal CELLS, keeping the tail (the most specific dir),
// never slicing a surrogate pair; prefixes '…' when trimmed. Cell-aware via glyphWidth.
function truncFolder(f, max) {
  if (max < 2) return f;
  const chars = [...f];
  let w = 0; for (const ch of chars) w += glyphWidth(ch.codePointAt(0));
  if (w <= max) return f;
  const budget = max - 1;                         // room for the leading '…'
  let acc = 0; const kept = [];
  for (let i = chars.length - 1; i >= 0; i--) {
    const cw = glyphWidth(chars[i].codePointAt(0));
    if (acc + cw > budget) break;
    acc += cw; kept.unshift(chars[i]);
  }
  return '…' + kept.join('');
}

// Claude Code cuts any status line wider than COLUMNS - 4 with an ellipsis (it keeps two columns of spacing on each
// side), and `statusLine.padding` adds that many columns on each side again. The status line host keeps all of it
// free; the mod draws its own band and keeps only reserveCols.
// The padding is read from settings.json at most once a minute. It rides in the locale cache file the render reads
// anyway, so a healthy render opens neither settings.json nor one more file.
let HOST_PAD = null;
function statusLinePadding() {
  if (HOST_PAD != null) return HOST_PAD;
  const now = Date.now(), o = readLocaleCache();
  if (o && o.padKey === CFG && Number.isInteger(o.pad) && o.pad >= 0 && o.padAt <= now && now - o.padAt < 60000) return (HOST_PAD = o.pad);
  const sl = settingsVal('statusLine');
  const n = isPlainObject(sl) ? Number(sl.padding) : 0;
  const pad = Number.isFinite(n) && n > 0 ? Math.min(20, Math.floor(n)) : 0;
  // keep the rest of the file as it is (a missing or foreign file is left for localeInfo to write)
  if (o && Array.isArray(o.days)) {
    const next = { ...o, pad, padAt: now, padKey: CFG };
    try { fs.writeFileSync(localeCacheFile(), JSON.stringify(next), { mode: 0o600 }); LOCALE_RAW = next; } catch {}
  }
  return (HOST_PAD = pad);
}
function hostMargin() { return MOD_HOST ? 0 : 4 + 2 * statusLinePadding(); }
function drawWidth() { return Math.max(1, getWidth() - hostMargin() - CONFIG.reserveCols); }

function nowSec() { return Math.floor(Date.now() / 1000); }
// a window is still counting against you only while its reset is in the future;
// a reset in the past means the window already refreshed (fresh numbers arrive on
// your next message), so we stop showing a stale time and a stale warning.
function windowActive(reset) { return reset == null || reset > nowSec(); }

// how a reset reads: 'relative' (2h14m), 'clock24' (14:40) or 'clock' (2:40p). 'auto' (the default) follows the
// locale: 14:40 where clocks run to 24, 2:40p where they do not. The mod gets the answer in its state (modState).
function resetClockStyle() {
  if (CONFIG.resetStyle === 'relative') return 'relative';
  return CONFIG.resetStyle === 'clock24' || (CONFIG.resetStyle === 'auto' && localeInfo().h24) ? 'clock24' : 'clock';
}
// reset time: absolute clock (dated when not today) or relative countdown
function fmtReset(epochSec) {
  if (epochSec <= nowSec()) return 'now'; // reset time has passed; quota refreshes on the next message
  if (CONFIG.resetStyle === 'relative') {
    let s = epochSec - Math.floor(Date.now() / 1000);
    if (s <= 0) return 'now';
    const d = Math.floor(s / 86400); s -= d * 86400;
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60);
    if (d > 0) return h ? `${d}d${h}h` : `${d}d`;
    if (h > 0) return m ? `${h}h${m}m` : `${h}h`;
    return `${m}m`;
  }
  const d = new Date(epochSec * 1000), now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const week = isRefined() && !sameDay && epochSec - nowSec() < 6 * 86400;
  const h24 = resetClockStyle() === 'clock24';
  let clock;
  if (h24) clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  else {
    let h = d.getHours(); const m = d.getMinutes();
    const ap = h >= 12 ? 'p' : 'a'; h = h % 12 || 12;
    clock = `${h}:${String(m).padStart(2, '0')}${ap}`;
  }
  if (sameDay) return clock;
  // refined: a reset inside the coming week reads as its weekday ("Mon 8:55a", "Di 14:40"), which is how people think about it
  if (week) return localeInfo().days[d.getDay()] + ' ' + clock;
  return fmtDayMonth(d, localeInfo().date) + ' ' + clock;
}
// A date as day and month in the locale's own order and marks: 11/30 in en-US, 30/11 in en-GB, 30.11. in de-DE.
// Only the order and the marks come from the locale; the digits are always ASCII and the calendar Gregorian, so
// the bar reads the same numbers everywhere. Anything that is not a sound layout falls back to month/day.
const DATE_MD = { first: 'm', sep: '/', end: '' };
function validDateParts(p) {
  return !!p && (p.first === 'm' || p.first === 'd') && typeof p.sep === 'string' && typeof p.end === 'string' &&
    /^[^\d\p{Cc}\p{Cf}]{1,3}$/u.test(p.sep) && /^[^\d\p{Cc}\p{Cf}]{0,2}$/u.test(p.end);
}
function fmtDayMonth(d, parts) {
  const p = validDateParts(parts) ? parts : DATE_MD;
  const m = d.getMonth() + 1, day = d.getDate();
  return (p.first === 'd' ? day + p.sep + m : m + p.sep + day) + p.end;
}
// pure: the locale's short numeric day/month layout (for tests; the render reads it once a day through localeInfo)
function localeDateParts(locale) {
  try {
    const f = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' });
    // an empty LC_ALL leaves ICU on its root locale, which writes 11-30: no locale means month/day
    if (f.resolvedOptions().locale === 'und') return { ...DATE_MD };
    const parts = f.formatToParts(new Date(2026, 10, 30, 12));
    const o = { first: '', sep: '', end: '' };
    let seen = 0;
    for (const x of parts) {
      if (x.type === 'month' || x.type === 'day') { if (!seen) o.first = x.type === 'month' ? 'm' : 'd'; seen++; }
      else if (x.type !== 'literal') return { ...DATE_MD };
      else if (seen === 1) o.sep += x.value;
      else if (seen === 2) o.end += x.value;
    }
    // bidi and other invisible marks (ar: U+200F before the slash) go; a trailing space has nothing to separate
    const clean = (v) => v.replace(/[\p{Cc}\p{Cf}]/gu, '');
    o.sep = clean(o.sep); o.end = clean(o.end).trimEnd();
    return seen === 2 && validDateParts(o) ? o : { ...DATE_MD };
  } catch { return { ...DATE_MD }; }
}
// pure: the locale dates and clocks follow. Node's ICU picks its default from LC_ALL, then LC_MESSAGES, then LANG,
// takes an empty LC_ALL as set (the root locale, 11-30), and never reads LC_TIME. The C library, which is what
// people set these for, decides time formats by the first non-empty one of LC_ALL, LC_TIME and LANG. So that
// variable is turned into a BCP 47 tag (en_GB.UTF-8 -> en-GB, sr_RS@latin -> sr-Latn-RS) and handed to Intl:
// LC_TIME=en_GB keeps English messages with British dates, LANG=de_DE with LC_MESSAGES=en_US keeps German dates.
// C, POSIX, anything that is not a locale name, and a locale ICU does not have give undefined (Node's default).
// Windows takes the locale from the system, so the variables are not read there.
const LOCALE_SCRIPT = { latin: 'Latn', cyrillic: 'Cyrl', devanagari: 'Deva' };
function timeLocale(env, platform) {
  if (platform === 'win32') return undefined;
  const v = env.LC_ALL || env.LC_TIME || env.LANG;
  if (typeof v !== 'string' || v.length > 40) return undefined;
  const m = /^([A-Za-z]{2,3})(?:_([A-Za-z]{2}|\d{3}))?(?:\.[\w-]+)?(?:@(\w+))?$/.exec(v);
  if (!m) return undefined; // C, POSIX, C.UTF-8 and junk
  const script = m[3] && LOCALE_SCRIPT[m[3].toLowerCase()];
  const tag = m[1].toLowerCase() + (script ? '-' + script : '') + (m[2] ? '-' + m[2].toUpperCase() : '');
  try { return Intl.DateTimeFormat.supportedLocalesOf(tag).length ? tag : undefined; } catch { return undefined; }
}
// The locale's clock (24-hour or not), its short weekday names and its day/month layout. The first Intl call in a process costs
// about 11ms (it loads the locale data), too much for every render, so the answer is kept in the cache dir
// for a day, keyed by every variable ICU or timeLocale reads (Windows takes the locale from the system, so the day is the key).
let LOCALE_INFO = null;
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let LOCALE_RAW; // the cache file as read once per process (undefined = not read yet, null = unreadable)
function localeCacheFile() { return path.join(cacheDir(), 'ccsl-locale.json'); }
function readLocaleCache() {
  if (LOCALE_RAW === undefined) { try { LOCALE_RAW = JSON.parse(fs.readFileSync(localeCacheFile(), 'utf8')); } catch { LOCALE_RAW = null; } }
  return LOCALE_RAW;
}
function localeInfo() {
  if (LOCALE_INFO) return LOCALE_INFO;
  // an empty variable is not an unset one to ICU (LC_ALL= gives the root locale), so the key tells them apart
  const key = ['LC_ALL', 'LC_TIME', 'LC_MESSAGES', 'LANG', 'LANGUAGE'].map((k) => (process.env[k] === undefined ? '-' : '=' + process.env[k])).join('|');
  const f = localeCacheFile(), now = Date.now();
  try {
    const o = readLocaleCache();
    if (o && o.key === key && o.at <= now && now - o.at < 86400000 && Array.isArray(o.days) && o.days.length === 7 && o.days.every((x) => typeof x === 'string' && x) && validDateParts(o.date)) return (LOCALE_INFO = o);
  } catch {}
  // a cache written before the date layout existed is rebuilt, never read as month/day
  const o = { key, at: now, h24: false, days: WEEKDAYS_EN.slice(), date: { ...DATE_MD } };
  const prev = readLocaleCache(); // the padding note rides along into a rebuilt file
  if (prev && prev.padKey === CFG && Number.isInteger(prev.pad)) { o.pad = prev.pad; o.padAt = prev.padAt; o.padKey = CFG; }
  else if (HOST_PAD != null) { o.pad = HOST_PAD; o.padAt = now; o.padKey = CFG; }
  try {
    const loc = timeLocale(process.env, process.platform);
    const hc = new Intl.DateTimeFormat(loc, { hour: 'numeric' }).resolvedOptions().hourCycle;
    o.h24 = hc === 'h23' || hc === 'h24';
    const wd = new Intl.DateTimeFormat(loc, { weekday: 'short' });
    o.days = o.days.map((en, i) => cleanLabel(wd.format(new Date(2026, 9, 4 + i, 12)), 12) || en); // 2026-10-04 is a Sunday
    o.date = localeDateParts(loc);
  } catch {}
  try { fs.writeFileSync(f, JSON.stringify(o), { mode: 0o600 }); } catch {}
  return (LOCALE_INFO = o);
}
// pure: does this locale write a 24-hour clock? (for tests and --doctor; the render reads localeInfo)
function localeHour24(locale) {
  try { const hc = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle; return hc === 'h23' || hc === 'h24'; } catch { return false; }
}
function warnAtOf(t) { return t.warn != null ? t.warn : 90; }
const usageSeg = (label, pct, reset, extra) => {
  const t = CONFIG.thresholds.usage;
  const near = pct >= warnAtOf(t) && windowActive(reset); // a passed reset means the window refreshed: no warning
  const lbl = near ? cBold(K.red, '⚠ ' + label) : c(K.dim, label);
  const val = near ? cBold(K.red, Math.round(pct) + '%') : c(K.dim, Math.round(pct) + '%');
  return `${lbl} ${bar(pct, 8, t, warnAtOf(t))} ${val}` + (reset ? c(K.dim, ' ↺' + fmtReset(reset)) : '') + (extra ? c(K.dim, ' ' + extra) : '');
};
// refined usage meter, widest first: "session ━━━━╸───── 42% ↺ 3:10p" ... "5h 42%". `saved`: this is the
// window the guardian is checkpointing near its limit, which the meter says (" · saved") instead of a
// separate alert line that would only repeat it. `extra`: a note for the widest form only ("$480 / $500").
function usageVariants(label, pct, reset, saved, extra) {
  const t = CONFIG.thresholds.usage, warnAt = warnAtOf(t);
  const short = label === 'session' ? '5h' : label === 'weekly' ? '7d' : label;
  // the reset already passed: the window refreshed, and the stale number would only alarm
  if (reset != null && !windowActive(reset)) return [lbl(label + ' ↺ reset'), lbl(short + ' ↺ reset'), lbl(short + ' ↺')];
  const near = pct >= warnAt;
  const L = (s) => (near ? cBold(K.red, warnGlyph() + ' ' + s) : lbl(s));
  const P = near ? cBold(K.red, pctText(pct)) : pctText(pct);
  const R = reset ? lbl(' ↺ ' + fmtReset(reset)) : '';
  const S = near && saved ? lbl(' · saved') : '';
  const col = levelColor(pct, t, warnAt);
  const m = Math.min(100, pct); // a spend limit can run past 100%: the meter is full, the number says how far
  const X = extra ? lbl(' · ' + extra) : '';
  return [`${L(label)} ${meter(m, 10, col)} ${P}${R}${S}${X}`, `${L(short)} ${meter(m, 6, col)} ${P}${R}${S}`, `${L(short)} ${P}${R}`, `${L(short)} ${P}`];
}
// Behind a Claude apps gateway with a spend limit, Claude Code sends rate_limits.spend_limit: used_percentage
// (0 to 100, above 100 once over) and resets_at with every reply, and used_usd / limit_usd / period about every
// five minutes, so those may be missing. pure: { pct, reset, usd } with nulls for what is absent; pct is NOT
// clamped at 100, so an overspend reads as one.
function spendWindow(o) {
  const none = { pct: null, reset: null, usd: '' };
  if (!o || typeof o !== 'object' || typeof o.used_percentage !== 'number' || !Number.isFinite(o.used_percentage)) return none;
  // rounded down, to the cent under $1,000, so $499.70 of $500 never reads as $500 / $500
  const money = (v) => (v >= 1000 ? '$' + Math.floor(v) : Number.isInteger(v) ? '$' + v : '$' + (Math.floor(v * 100) / 100).toFixed(2));
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const usd = ok(o.used_usd) && ok(o.limit_usd) ? money(o.used_usd) + ' / ' + money(o.limit_usd) : '';
  return { pct: Math.min(9999, Math.max(0, o.used_percentage)), reset: normEpoch(o.resets_at), usd }; // 9999: a readable ceiling
}
// At >= thresholds.usage.critical (default 95%), drop a resume ticket: a tiny file
// with the exact command to reopen THIS session after the limit resets. Claude Code
// already saves the transcript continuously, so nothing is at risk; the ticket is
// findability. Days later, after a weekly reset, `claude --continue` may resume the
// wrong (a newer) session. The ticket names the precise one.
function writeResumeTicket(input, pct, windowName, resetEpoch, escalate) {
  const sid = input.session_id;
  if (!sid || !/^[A-Za-z0-9-]+$/.test(sid)) return false;
  try {
    const dir = path.join(CFG, 'resume-tickets');
    const file = path.join(dir, sid + '.md');
    // Written once per session (at the warn band). `escalate` (the critical render) rewrites it
    // ONLY when the recorded usage is lower than now, so the ticket climbs warn% -> critical% for
    // accuracy but a steady critical render does not rewrite every tick (stays "written once per level").
    if (fs.existsSync(file)) {
      if (!escalate) return true;
      try { const m = fs.readFileSync(file, 'utf8').match(/usage (\d+)%/); if (m && Math.round(pct) <= parseInt(m[1], 10)) return true; } catch {}
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const cwd = (input.workspace && input.workspace.current_dir) || input.cwd || process.cwd();
    const name = input.session_name || '(unnamed session)';
    const when = resetEpoch ? fmtReset(resetEpoch) : 'the next window';
    fs.writeFileSync(file, [
      '# Claude Code resume ticket',
      '',
      'Saved by the status line at ' + new Date().toISOString() + ' (' + windowName + ' usage ' + Math.round(pct) + '%, resets ' + when + ').',
      'Claude Code saves the transcript continuously, so nothing was lost. This ticket is the pointer back.',
      '',
      'Session: "' + name + '"',
      'Profile: ' + profileLabel(CFG) + '  (' + CFG + ')',
      'Project: ' + cwd,
      '',
      'Pick up exactly where you left off (this pins the profile the session ran under, so it',
      'resumes on the right account even from a shell set to a different profile):',
      '',
      // a ticket is read from whichever shell you open: on Windows give both forms
      ...(process.platform === 'win32'
        ? ['    PowerShell:  ' + resumeCmdLine(CFG, cwd, sid, 'powershell'), '    Git Bash:    ' + resumeCmdLine(CFG, cwd, sid, 'posix')]
        : ['    ' + resumeCmdLine(CFG, cwd, sid, 'posix')]),
      '',
      'Or, from that project directory with this profile active, run `claude --continue`.',
      '',
    ].join('\n'), { mode: 0o600 });
    for (const f of fs.readdirSync(dir)) { // keep the drawer tidy: 14-day retention
      try { const p = path.join(dir, f); if (Date.now() - fs.statSync(p).mtimeMs > 14 * 86400 * 1000) fs.unlinkSync(p); } catch {}
    }
    return true;
  } catch { return false; }
}

// ===========================================================================
// GUARDIAN: keep a session working through soft stops, and survive the hard
// rate-limit wall with a checkpoint + auto-resume. Everything below reads the
// same stdin/transcript Claude Code already produces: still zero-network.
// ===========================================================================

// --- config getters that tolerate a hand-edited config (scalar or object) ---
function cfgAutopilot() { const m = CONFIG.autopilot; return (m === 'off' || m === 'notify' || m === 'resume') ? m : 'notify'; }
function cfgKeepWorking() {
  const k = CONFIG.keepWorking;
  if (k === true) return { maxContinues: 25, maxStuck: 3 };
  if (k && typeof k === 'object' && !Array.isArray(k)) {
    return { maxContinues: (k.maxContinues > 0 ? k.maxContinues : 25), maxStuck: (k.maxStuck > 0 ? k.maxStuck : 3) };
  }
  return null; // disabled
}
function claudeBin() { return (typeof CONFIG.claudeBin === 'string' && CONFIG.claudeBin) || 'claude'; }
// real pluralization for user-facing counts ("1 watcher" / "3 watchers"), never "watcher(s)".
function plural(n, singular, pluralForm) { return n === 1 ? singular : (pluralForm || singular + 's'); }
// process-spawning side effects (desktop notify, the watcher) are gated so the
// test suite and CI never launch anything; file side effects (checkpoints) are not.
function actAllowed() { return !process.env.CCBSL_NO_ACT; }
const SID_RE = /^[A-Za-z0-9-]+$/;
// --status / --disarm walk every profile by pointing this at each one in turn
let GUARD_CFG = CFG;
function guardDir() { return path.join(GUARD_CFG, 'guardian'); }

// read the last `bytes` of a transcript as parsed JSONL lines (newest work is at the tail)
function readTranscriptTail(tp, bytes) {
  if (!tp) return [];
  try {
    const fd = fs.openSync(tp, 'r');
    const size = fs.fstatSync(fd).size;
    const span = Math.min(size, bytes || 524288);
    const buf = Buffer.alloc(span);
    fs.readSync(fd, buf, 0, span, size - span);
    fs.closeSync(fd);
    return buf.toString('utf8').split('\n').filter(Boolean);
  } catch { return []; }
}
function scanTodos(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o && o.isSidechain) continue;   // defense-in-depth: never treat a subagent turn as the main agent's
    const content = o && o.message && o.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b && b.type === 'tool_use' && b.name === 'TodoWrite' && b.input && Array.isArray(b.input.todos)) return b.input.todos;
    }
  }
  return null;
}
// the most recent TodoWrite state: [{content,status,activeForm}] or null. `fullScan` (used
// by the Stop hook, off the hot path) re-reads the whole file if a big tool_result pushed
// the last TodoWrite out of the tail window — so keep-working doesn't wrongly see "no todos".
// Newer Claude Code tracks work with TaskCreate / TaskUpdate instead of TodoWrite. Rebuild the same
// [{content,status,activeForm}] list from them, in transcript order: a task's id is the "Task #N" its
// create returned (else its creation order), and a deleted task drops out. null = no Task tools used.
function scanTasks(lines) {
  const tasks = new Map(), created = new Map();
  let n = 0, seen = false;
  for (const line of lines) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain) continue;
    const content = o.message && o.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b) continue;
      if (b.type === 'tool_use' && b.name === 'TaskCreate' && b.input) {
        seen = true;
        const id = String(++n);
        created.set(b.id, id);
        tasks.set(id, { content: String(b.input.subject || b.input.description || ''), status: 'pending', activeForm: String(b.input.activeForm || '') });
      } else if (b.type === 'tool_result' && created.has(b.tool_use_id)) {
        const m = /Task #(\d+)/.exec(typeof b.content === 'string' ? b.content : JSON.stringify(b.content || ''));
        const guess = created.get(b.tool_use_id); created.delete(b.tool_use_id);
        if (m && m[1] !== guess && tasks.has(guess) && !tasks.has(m[1])) { tasks.set(m[1], tasks.get(guess)); tasks.delete(guess); }
      } else if (b.type === 'tool_use' && b.name === 'TaskUpdate' && b.input && b.input.taskId != null) {
        seen = true;
        const id = String(b.input.taskId), t = tasks.get(id);
        if (!t) continue;
        if (b.input.status === 'deleted') tasks.delete(id);
        else { if (typeof b.input.status === 'string') t.status = b.input.status; if (b.input.subject) t.content = String(b.input.subject); }
      }
    }
  }
  return seen ? [...tasks.values()] : null;
}
function latestTodos(tp, fullScan) {
  let lines = readTranscriptTail(tp, 524288);
  if (fullScan && tp) { try { if (fs.statSync(tp).size > 524288) lines = fs.readFileSync(tp, 'utf8').split('\n').filter(Boolean); } catch {} }
  const todos = scanTodos(lines);
  return todos !== null ? todos : scanTasks(lines);
}
// the most recent human request text (skips tool_result-only user turns)
// user-role entries Claude Code writes itself: task notifications, slash-command wrappers and their
// output, reminders, interrupt markers. None of them is the human's request.
const SYNTHETIC_USER_RE = /^\s*(<(task-notification|command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|bash-input|bash-stdout|bash-stderr|user-memory-input)\b|\[Request interrupted)/;
// the text of one transcript entry when it is something the human typed, else ''
function humanText(o) {
  if (!o || o.isSidechain || o.isMeta || o.type !== 'user' || !o.message) return '';
  const cnt = o.message.content;
  const txt = typeof cnt === 'string' ? cnt.trim()
    : Array.isArray(cnt) ? cnt.filter((x) => x && x.type === 'text' && typeof x.text === 'string').map((x) => x.text).join(' ').trim() : '';
  return txt && !SYNTHETIC_USER_RE.test(txt) ? txt.slice(0, 500) : '';
}
function latestUserText(tp) {
  const lines = readTranscriptTail(tp, 524288);
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    const txt = humanText(o);
    if (txt) return txt;
  }
  return '';
}
// the trailing assistant text (used to detect "Claude is asking the user a question")
function latestAssistantText(tp) {
  const lines = readTranscriptTail(tp, 262144);
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (!o || o.isSidechain || o.type !== 'assistant' || !o.message) continue;
    const cnt = o.message.content;
    if (typeof cnt === 'string') return cnt.trim();
    if (Array.isArray(cnt)) {
      const txt = cnt.filter((x) => x && x.type === 'text' && typeof x.text === 'string').map((x) => x.text).join(' ').trim();
      return txt;
    }
  }
  return '';
}
// in-flight orchestration: Task/Agent subagents whose tool_use has no matching tool_result
// yet = running right now. Foreground Task subagents show live; Workflows ack immediately
// (background) so they read as done here, which is correct.
// Transcripts are append-only, so the scan is incremental: the cache keeps the open agents and the byte
// offset it has read to, and a grown transcript costs only the bytes appended since the last render (during
// a turn the size changes on every tool call). An unchanged size is one stat and one small read. A
// transcript that shrank, a missing cache, or a jump bigger than the window falls back to the full tail scan.
const AGENT_WINDOW = 786432;
function inflightAgents(tp) { return agentScan(tp).list; }
// { size, list }: the size rides along so the board does not stat the transcript a second time
function agentScan(tp) {
  if (!tp) return { size: 0, list: [] };
  let size;
  try { size = fs.statSync(tp).size; } catch { return { size: 0, list: [] }; }
  const cacheFile = path.join(cacheDir(), 'ccbsl-agents-' + strHash(tp) + '.json');
  let c = null;
  try { c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  const usable = !!c && c.v === 2 && Array.isArray(c.open) && Number.isInteger(c.offset) && Number.isInteger(c.size);
  const listOf = (open) => [...open.entries()].map(([id, a]) => ({ id, desc: a.desc }));
  if (usable && c.size === size) return { size, list: c.open.map((a) => ({ id: String(a[0]), desc: String(a[1]) })) };
  let open = new Map(), offset;
  if (usable && c.size < size && c.offset <= size && size - c.offset <= AGENT_WINDOW) {
    for (const a of c.open) if (Array.isArray(a)) open.set(String(a[0]), { desc: String(a[1]), at: Number(a[2]) || 0 });
    offset = c.offset + applyAgentLines(open, readRange(tp, c.offset, size), c.offset);
  } else {
    const start = Math.max(0, size - AGENT_WINDOW);
    offset = start + applyAgentLines(open, readRange(tp, start, size), start);
  }
  // keep the same window a full scan would: an agent started more than the window back has scrolled out
  for (const [id, a] of open) if (a.at < size - AGENT_WINDOW) open.delete(id);
  try { fs.writeFileSync(cacheFile, JSON.stringify({ v: 2, size, offset, open: [...open.entries()].map(([id, a]) => [id, a.desc, a.at]) }), { mode: 0o600 }); } catch {}
  return { size, list: listOf(open) };
}
function readRange(tp, start, end) {
  let fd;
  try {
    fd = fs.openSync(tp, 'r');
    const buf = Buffer.alloc(Math.max(0, end - start));
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, start));
  } catch { return Buffer.alloc(0); }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch {} } }
}
// Fold transcript lines into `open` (id -> { desc, at }). Returns the bytes through the last newline: a line
// still being written is parsed if it is already whole JSON, but read again next time, so nothing is lost and
// an agent seen twice keeps its first entry.
function applyAgentLines(open, buf, base) {
  let start = 0, consumed = 0, tool = buf.indexOf('"tool_');
  while (start < buf.length) {
    const nl = buf.indexOf(10, start);
    const end = nl === -1 ? buf.length : nl;
    // only a line with a tool_use or tool_result in it can open or close an agent; skip parsing the rest
    if (tool !== -1 && tool < start) tool = buf.indexOf('"tool_', start);
    if (end > start && tool !== -1 && tool < end) {
      let o = null; try { o = JSON.parse(buf.toString('utf8', start, end)); } catch {}
      const cnt = o && o.message && o.message.content;
      if (Array.isArray(cnt)) {
        for (const b of cnt) {
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'tool_result' && b.tool_use_id) open.delete(String(b.tool_use_id));
          else if (b.type === 'tool_use' && (b.name === 'Task' || b.name === 'Agent') && b.id && !open.has(String(b.id))) {
            open.set(String(b.id), { desc: String((b.input && (b.input.description || b.input.subagent_type)) || 'subagent'), at: base + start });
          }
        }
      }
    }
    if (nl === -1) break;
    start = nl + 1; consumed = start;
  }
  return consumed;
}
function computeInflightAgents(tp) {
  const lines = readTranscriptTail(tp, 786432);
  const results = new Set();
  const uses = [];
  for (const l of lines) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    const cnt = o && o.message && o.message.content;
    if (!Array.isArray(cnt)) continue;
    for (const b of cnt) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'tool_result' && b.tool_use_id) results.add(b.tool_use_id);
      else if (b.type === 'tool_use' && (b.name === 'Task' || b.name === 'Agent') && b.id) {
        uses.push({ id: b.id, desc: (b.input && (b.input.description || b.input.subagent_type)) || 'subagent' });
      }
    }
  }
  return uses.filter((u) => !results.has(u.id));
}
// 🤖 segment: how many subagents are running right now
let DEMO_AGENTS = 0; // set by --demo to showcase the segment
function agentsSeg(list) {
  const n = DEMO_AGENTS || list.length;
  if (!n) return '';
  return c(K.agents, (isRefined() ? '' : '🤖 ') + n + (n === 1 ? ' agent' : ' agents'));
}
// ⬇ segment: Claude Code can move a session to a lower model (Fable or Mythos → Opus, Opus → Sonnet).
// Track the highest model tier seen this session and shout if the current one is lower. The tiers follow the
// Models API `family` values; Fable and Mythos share the top tier, so a move between them is no drop.
function modelTier(name) { const n = String(name == null ? '' : name).toLowerCase(); return /fable|mythos/.test(n) ? 4 : /opus/.test(n) ? 3 : /sonnet/.test(n) ? 2 : /haiku/.test(n) ? 1 : 0; }
// "claude-opus-4-8[1m]" -> "Opus 4.8", "claude-mythos-5-2" -> "Mythos 5.2", "opus" -> "Opus"; anything else comes back as given
function prettyModelId(id) {
  const s = String(id == null ? '' : id).trim().replace(/\[[^\]]*\]\s*$/, '');
  const m = s.match(/^(?:claude-)?(fable|mythos|opus|sonnet|haiku)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?$/i);
  if (!m) return s.slice(0, 40);
  const fam = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
  return m[2] ? fam + ' ' + m[2] + (m[3] ? '.' + m[3] : '') : fam;
}
// a sortable rank: tier first, then the version ("Opus 4.8" -> [3,4,8]); an unversioned name ranks as version 0
function modelRank(name) { const m = String(name || '').match(/(\d+)(?:\.(\d+))?/); return [modelTier(name), m ? +m[1] : 0, m && m[2] ? +m[2] : 0]; }
function modelIsLower(a, b) {
  const x = modelRank(a), y = modelRank(b);
  // Fable and Mythos share a tier: a move between the two is sideways whatever the versions, never a drop
  const fam = (n) => (String(n || '').toLowerCase().match(/fable|mythos|opus|sonnet|haiku/) || [''])[0];
  if (x[0] === y[0] && fam(a) !== fam(b)) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false;
}
function modelFamily(name) { return String(name || '').split(/[\s(]/)[0]; }
let DEMO_DOWNGRADE = null; // [fromName, toName] set by --demo
let DEMO_FABLE = null; // a fake Fable cache record set by --demo
// Claude Code 2.1.251+ sends `prompt_cache`. Say so when the cache has gone cold and the next reply will re-process
// a long conversation. Reads stdin only. Nothing shows while the cache is warm, when the provider reports no cache
// tokens (`caching_observed` false), when Claude Code gave no size, or when the size is under `cacheColdTokens`.
function cacheSeg(input, width) {
  const pc = input && input.prompt_cache;
  if (!pc || typeof pc !== 'object' || width < 70) return '';
  if (pc.caching_observed !== true) return '';
  const n = pc.recache_tokens_if_cold;
  const min = Number.isFinite(CONFIG.cacheColdTokens) ? CONFIG.cacheColdTokens : 100000;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min) return '';
  const exp = pc.expires_at;
  const expired = typeof exp === 'number' && Number.isFinite(exp) && exp * (exp < 1e12 ? 1000 : 1) <= Date.now();
  if (!(pc.warm === false || expired)) return '';
  const k = n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : Math.round(n / 1000) + 'k';
  const head = 'cache cold';
  return isRefined()
    ? [c(K.yellow, head) + lbl(' · next reply re-caches ') + c(K.yellow, k), c(K.yellow, head + ' ' + k), c(K.yellow, head)]
    : c(K.yellow, head) + c(K.dim, ' · next reply re-caches ') + c(K.yellow, k);
}
function downgradeSeg(input, live) {
  if (CONFIG.downgradeAlert === false) return '';
  const down = isRefined() ? '↓ ' : '⬇ ';
  const withWas = (head, was) => (isRefined() ? [head + c(K.dim, ' (was ' + was + ')'), head] : head + c(K.dim, ' (was ' + was + ')'));
  if (DEMO_DOWNGRADE) return withWas(cBold(K.red, down + DEMO_DOWNGRADE[1]), DEMO_DOWNGRADE[0]);
  const sid = input.session_id;
  // opusplan runs Opus in plan mode and Sonnet otherwise by design: leaving plan mode is no downgrade
  // (the settings.json side of this check waits until a drop is actually seen, so a healthy render never reads it)
  if (/opusplan/i.test(String((input.model && input.model.id) || ''))) return '';
  const cur = (input.model && (input.model.display_name || input.model.id)) || '';
  const tier = modelTier(cur);
  if (!tier || !sid || !SID_RE.test(sid)) return '';
  // The session's `.model` file holds the highest tier seen and, when Claude Code 2.1.251+ told the PostModelSwitch
  // hook it moved the session by itself (source "auto": a safety fallback, at any usage level and within a family),
  // that fallback: `fb`. One file, one read, so a render stays inside its file system budget.
  const f = path.join(guardDir(), sid + '.model');
  let top = 0, topName = '', fb = null;
  try { const o = JSON.parse(fs.readFileSync(f, 'utf8')); top = o.tier || 0; topName = o.name || ''; fb = o.fb || null; } catch {}
  if (fb && fb.from && fb.to && cur.toLowerCase().includes(modelFamily(fb.to).toLowerCase())) {
    const sameFamily = modelFamily(fb.from) === modelFamily(fb.to);
    return withWas(cBold(K.red, down + (sameFamily ? fb.to : modelFamily(fb.to))), sameFamily ? fb.from : modelFamily(fb.from));
  }
  if (tier >= top) { // an equal-or-higher tier is the session's ceiling: record it
    if (live && tier > top) { try { fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, JSON.stringify({ tier, name: cur, fb: fb || undefined })); sweepGuardDir(); } catch {} }
    return '';
  }
  // A drop below the ceiling. Only surface when usage is ELEVATED — that's when Claude Code
  // auto-downgrades. But a deliberate /model switch at high usage looks identical, so this is
  // a low-key yellow heads-up ("you're on a lower tier"), not a bold-red alarm.
  const rl = input.rate_limits || {};
  const pctOf = (o) => (o && typeof o.used_percentage === 'number') ? o.used_percentage : 0;
  if (Math.max(pctOf(rl.five_hour), pctOf(rl.seven_day)) < 50) return '';
  if (/opusplan/i.test(String(settingsVal('model') || ''))) return '';
  const shortName = (s) => s.split(/[\s(]/)[0];
  return withWas(c(K.yellow, down + shortName(cur)), shortName(topName));
}

// --- checkpoint: a rich, machine-readable snapshot of exactly where work stands.
// Feeds both the auto-resume relaunch and the SessionStart re-injection, so a
// resumed session neither loses progress nor repeats finished work.
function checkpointPath(sid) { return path.join(guardDir(), sid + '.checkpoint.json'); }
function inputCwd(input) { return (input.workspace && input.workspace.current_dir) || input.cwd || process.cwd(); }
// a cheap git fingerprint so a resumed run can RECONCILE (not blindly continue):
// HEAD sha + whether the tree was dirty when we checkpointed.
// Find a helper binary by walking PATH ourselves, absolute entries only. A shell (cmd.exe on Windows),
// and on Windows even a shell-less spawn, looks in the current directory first, so a git.exe or git.bat
// committed to a cloned repo would run on every render. On Windows only a .exe counts (a .cmd needs a shell).
function findBin(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const p = path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
function git(cwd, args) {
  const bin = findBin('git');
  if (!bin) throw new Error('git not found');
  // 700ms keeps a slow repo from stalling the bar; the env knob only lets tests on slow CI runners wait longer
  const timeout = parseInt(process.env.CCBSL_GIT_TIMEOUT_MS, 10) || 700;
  return require('child_process').execFileSync(bin, args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout, encoding: 'utf8', windowsHide: true });
}
// The checkpoint's git fingerprint, refreshed every ~10s near a limit, so it avoids starting git: HEAD comes
// from the files under .git, and "dirty" from the git segment's cache, which this same render just wrote.
// git runs only for what that cannot answer (an unborn branch, a reftable repo, GIT_DIR, no fresh cache).
function gitSnapshot(cwd) {
  const head = gitHeadNoSpawn(cwd);
  if (head === '') return null;                   // no repository here at all
  let dirty = null;
  try {
    const f = gitCacheFile(cwd), fresh = Math.max(CONFIG.gitCacheMs || 0, 10000);
    if (Date.now() - fs.statSync(f).mtimeMs <= fresh) { const d = JSON.parse(fs.readFileSync(f, 'utf8')); if (d && d.branch && typeof d.dirty === 'number') dirty = d.dirty > 0; }
  } catch {}
  try {
    return {
      head: head || git(cwd, ['rev-parse', 'HEAD']).trim(),
      dirty: dirty !== null ? dirty : git(cwd, ['--no-optional-locks', 'status', '--porcelain']).trim().length > 0,
    };
  } catch { return null; }
}
// HEAD's commit without a process: find .git above cwd (a directory, or a worktree's .git file naming its
// gitdir), read HEAD, and follow a branch ref through its loose file or packed-refs. '' when there is no
// repository; null when it cannot tell, and the caller asks git.
const SHA_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
function gitHeadNoSpawn(cwd) {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return null;
  let dir = path.resolve(cwd), gitDir = null;
  for (let i = 0; i < 64; i++) {
    const g = path.join(dir, '.git');
    let st = null; try { st = fs.statSync(g); } catch {}
    if (st && st.isDirectory()) { gitDir = g; break; }
    if (st && st.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readTextHead(g, 4096));
      if (!m) return null;
      gitDir = path.resolve(dir, m[1]);
      break;
    }
    const up = path.dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
  if (!gitDir) return null;
  const cd = readFileSafe(path.join(gitDir, 'commondir')).trim();
  const common = cd ? path.resolve(gitDir, cd) : gitDir;
  let ref = readFileSafe(path.join(gitDir, 'HEAD')).trim();
  for (let hops = 0; hops < 5; hops++) {
    if (SHA_RE.test(ref)) return ref;
    const m = /^ref:\s*(refs\/[^\s]+)$/.exec(ref);
    if (!m || m[1].split('/').includes('..')) return null;
    let next = '';
    for (const d of [gitDir, common]) { next = readFileSafe(path.join(d, ...m[1].split('/'))).trim(); if (next) break; }
    if (!next) {
      for (const line of readFileSafe(path.join(common, 'packed-refs')).split('\n')) {
        const p = line.trim().split(' ');
        if (p[1] === m[1] && SHA_RE.test(p[0])) { next = p[0]; break; }
      }
    }
    if (!next) return null;
    ref = next;
  }
  return null;
}
function writeCheckpoint(input, meta) {
  const sid = input.session_id;
  if (!sid || !SID_RE.test(sid)) return null;
  try {
    fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
    const cwd = inputCwd(input);
    // preserve an existing limit-window schedule: a PreCompact snapshot (no resets_at)
    // must not wipe the resets_at/window an armed auto-resume watcher depends on.
    let resets_at = (meta && meta.resets_at) || null;
    let window = (meta && meta.window) || '';
    let reason = (meta && meta.reason) || 'checkpoint';
    // a PreCompact (no resets_at) after a limit checkpoint must keep the limit schedule AND its reason,
    // so the resume prompt still says "interrupted by a usage limit", not "context was just compacted".
    if (resets_at == null) { const ex = readCheckpoint(sid); if (ex && ex.resets_at) { resets_at = ex.resets_at; if (!window) window = ex.window || ''; if (ex.reason && /limit/.test(ex.reason)) reason = ex.reason; } }
    const data = {
      session_id: sid,
      session_name: input.session_name || '',
      cwd,
      config_dir: CFG,   // the profile that OWNS this session; the resume MUST run under it
      saved_at: new Date().toISOString(),
      reason,
      window,
      resets_at,
      transcript_path: input.transcript_path || '',
      todos: latestTodos(input.transcript_path) || [],
      last_request: latestUserText(input.transcript_path),
      agents: inflightAgents(input.transcript_path).map((a) => a.desc).slice(0, 8), // orchestration in flight at the limit
      git: gitSnapshot(cwd),
    };
    fs.writeFileSync(checkpointPath(sid), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 }); // holds your prompt text
    sweepGuardDir();
    return data;
  } catch { return null; }
}
// 14-day retention sweep over the guardian dir (checkpoints, tickets-adjacent markers,
// per-session .model files). Runs at points that fire at most once per session, not per render.
function sweepGuardDir() {
  try {
    for (const f of fs.readdirSync(guardDir())) {
      try { const p = path.join(guardDir(), f); if (Date.now() - fs.statSync(p).mtimeMs > 14 * 86400 * 1000) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}
function readCheckpoint(sid) {
  try { return JSON.parse(fs.readFileSync(checkpointPath(sid), 'utf8')); } catch { return null; }
}
// turn a checkpoint into a resume prompt that forbids repeating finished work
function resumePromptFromCheckpoint(cp, crossAccount, unattended, compacted) {
  const todos = Array.isArray(cp.todos) ? cp.todos : [];
  const done = todos.filter((t) => t && t.status === 'completed').map((t) => t.content).filter(Boolean);
  const rest = todos.filter((t) => t && t.status !== 'completed')
    .map((t) => (t.status === 'in_progress' ? '[in progress] ' : '') + (t.content || t.activeForm)).filter(Boolean);
  // a compaction in the warn band is not a limit stop: the session is live and was never interrupted
  const why = compacted ? 'Your context was just compacted. Here is the work state captured beforehand so nothing is lost.'
    : cp.reason && /limit/.test(cp.reason) ? 'You were interrupted mid-task by a Claude usage limit and are resuming now.'
    : cp.reason && /compact/.test(cp.reason) ? 'Your context was just compacted. Here is the work state captured beforehand so nothing is lost.'
    : 'You are resuming this session.';
  // cross-account failover starts a FRESH session (no prior transcript); a same-account
  // --resume has the full transcript. Say the true thing so the model doesn't hallucinate.
  const transcriptLine = crossAccount
    ? ' You are continuing on a different profile, so the earlier transcript is NOT here. Rely on the checkpoint below and the working tree, and run `git status` first.'
    : compacted ? ' Earlier turns are now summarized, so do NOT redo anything already finished.'
    : ' The full transcript above is intact, so do NOT redo anything already finished.';
  const L = [why + transcriptLine];
  if (cp.last_request) L.push('', 'Original request: ' + cp.last_request);
  if (done.length) L.push('', 'Already DONE (do not repeat):', ...done.map((x) => '- ' + x));
  if (rest.length) L.push('', 'Remaining TODO (continue from the first one):', ...rest.map((x) => '- ' + x));
  else if (!compacted) L.push('', 'No open todos were recorded. Review the last few steps in the transcript and finish the original request.');
  if (cp.git && cp.git.head) {
    L.push('', 'When interrupted, git HEAD was ' + cp.git.head.slice(0, 12) + ' and the working tree was ' + (cp.git.dirty ? 'DIRTY (uncommitted changes were in progress)' : 'clean') + '. First run `git status` to reconcile the tree against what the transcript says you did, then continue.');
  }
  const agents = Array.isArray(cp.agents) ? cp.agents.filter(Boolean) : [];
  if (agents.length) {
    L.push('', 'NOTE: ' + agents.length + ' subagent(s)/workflow(s) were running when the limit hit and did NOT survive it: ' +
      agents.slice(0, 6).join('; ') + '. They are not auto-resumed. Re-dispatch or re-run whichever are still needed.');
  }
  // unattended-safety: ONLY when a scheduler relaunched us headless (not on an attended
  // compaction or a manual resume, where a human is present and this would mislead).
  if (unattended) {
    L.push('', 'IMPORTANT: you are resuming UNATTENDED (a scheduler relaunched you at the limit reset; no human is watching). ' +
      'Do the next concrete step, favour reversible actions, and do NOT kick off new long-running workflows or many parallel subagents unprompted. ' +
      'If the next step needs a human decision, a secret, or is destructive/irreversible, stop and leave a clear note instead of guessing.');
  }
  if (!compacted) L.push('', 'Continue now from the first remaining step.');
  return L.join('\n');
}

// --- best-effort desktop notification + detached process spawn (never throw) ---
function spawnDetached(cmd, args, opts) {
  try {
    const { spawn } = require('child_process');
    // windowsHide: no flashing console window when a background helper fires on Windows
    const child = spawn(cmd, args, Object.assign({ detached: true, stdio: 'ignore', windowsHide: true }, opts || {}));
    // spawn ENOENT (a missing notifier binary) is delivered ASYNC as an 'error' event, after the
    // caller's try/catch has returned; without this handler it crashes the live render. Best-effort: swallow.
    child.on('error', () => {});
    child.unref();
    return true;
  } catch { return false; }
}
// build the platform notification command. On win32 the payload travels via env (never in code
// position), so a $(…)/backtick/quote in a session name cannot inject into PowerShell.
function notifySpec(platform, title, msg) {
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', 'display notification ' + JSON.stringify(msg) + ' with title ' + JSON.stringify(title)], env: {} };
  if (platform === 'linux') return { cmd: 'notify-send', args: ['--', title, msg], env: {} }; // a label starting with '-' is not an option
  if (platform === 'win32') {
    // zero-dep WinRT toast (no BurntToast); reads $env:CCBSL_N_TITLE/$env:CCBSL_N_MSG, so no injection
    const script = [
      '$ErrorActionPreference="SilentlyContinue"',
      '[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]|Out-Null',
      '$t=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
      '$x=$t.GetElementsByTagName("text")',
      '$x.Item(0).AppendChild($t.CreateTextNode($env:CCBSL_N_TITLE))|Out-Null',
      '$x.Item(1).AppendChild($t.CreateTextNode($env:CCBSL_N_MSG))|Out-Null',
      '$n=[Windows.UI.Notifications.ToastNotification]::new($t)',
      '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("Claude Code").Show($n)',
    ].join(';');
    return { cmd: 'powershell', args: ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], env: { CCBSL_N_TITLE: title, CCBSL_N_MSG: msg } };
  }
  return null;
}
function notify(title, msg) {
  if (!actAllowed() || process.env.CCBSL_NO_NOTIFY) return; // NO_NOTIFY: exercise a real relaunch in tests without a desktop popup

  const spec = notifySpec(process.platform, String(title == null ? '' : title), String(msg == null ? '' : msg));
  if (spec) spawnDetached(spec.cmd, spec.args, { env: Object.assign({}, process.env, spec.env) });
}
// do a once-per-session action, guarded by a marker file under guardian/
function oncePerSession(sid, tag, fn) {
  if (!sid || !SID_RE.test(sid)) return false;
  try {
    fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
    const marker = path.join(guardDir(), sid + '.' + tag);
    if (fs.existsSync(marker)) return false;
    fs.writeFileSync(marker, new Date().toISOString() + '\n');
  } catch { return false; }
  try { fn(); } catch {}
  return true;
}

// --- Feature 4: cross-profile usage ledger. Each render records THIS profile's
// last-seen usage to a shared dir in HOME (not CFG), so any profile can later see
// which others still have headroom. Honest about staleness: entries carry a time.
function ledgerDir() { return path.join(HOME, '.claude-usage-ledger'); }
function writeLedger(input, sPct, sReset, wPct, wReset) {
  if (CONFIG.ledger === false || !actAllowed()) return;
  const base = path.basename(CFG);
  if (!/^\.claude(-[A-Za-z0-9._-]+)?$/.test(base)) return;
  writeJsonAtomic(path.join(ledgerDir(), base + '.json'), {   // atomic: concurrent profiles never truncate it
    profile: base, session: sPct, sessionReset: sReset, weekly: wPct, weeklyReset: wReset,
    cwd: inputCwd(input), ts: Math.floor(Date.now() / 1000),
  });
}

// --- cross-session attention board: each live render publishes THIS session's state to a
// shared dir so `--board` can show every session across worktrees/profiles. Opt-in.
function boardDir() { return path.join(HOME, '.claude-rig-sessions'); }
// tsize, the transcript size (the render's agent scan already stat'ed it), lets --board notice that a
// blocked session moved on, with no hook per tool call
function writeBoard(input, sPct, sReset, wPct, wReset, ctx, agents, tsize) {
  if (CONFIG.sessionBoard !== true) return;
  const sid = input.session_id;
  if (!sid || !SID_RE.test(sid)) return;
  const cwd = inputCwd(input);
  writeJsonAtomic(path.join(boardDir(), sid + '.json'), {
    sid, cwd, project: path.basename(cwd),
    name: sessionLabel(input, cwd),
    profile: path.basename(CFG),
    model: (input.model && (input.model.display_name || input.model.id)) || '',
    session: sPct, sessionReset: sReset, weekly: wPct, weeklyReset: wReset,
    ctx: (ctx == null ? null : ctx), agents: agents || 0, tsize: tsize || 0, ts: Date.now(),
  });
}

// --- session-board lamps. The HOOKS stamp what a session is doing (<sid>.lamp); the RENDER stamps
// liveness + usage (<sid>.json). Two files, one writer each, so neither can lose the other's write
// and a board record from before the lamps existed still renders. `.lamp` is deliberately not
// `.json`, so the existing board scan cannot mistake a state stamp for a session record.
const LAMP_PRI = { blocked: 3, done: 2, working: 1 };
const BOARD_LIVE_MS = 600000;      // a heartbeat this fresh means the bar is still redrawing
const BOARD_STALE_MS = 3600000;    // older than this and the record is deleted
// Notification types that mean Claude Code is waiting on a human. The installed matcher already
// filters on the type (the payload's `notification_type`), so the handler treats a MISSING
// type as blocked and only skips a type it positively recognises as something else.
const BLOCKED_NOTIFY = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);
// idle_prompt (Claude has sat waiting for the user) turns a stuck yellow lamp green: an Esc interrupt or
// an API error ends a turn without any Stop hook
const NOTIFY_MATCHER = 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input|idle_prompt';
const QUOTA_RESUME_MATCHER = 'quota_auto_resume_stale|quota_auto_resume_fired';
const NOTIFY_WHY = { permission_prompt: 'perms', elicitation_dialog: 'form', elicitation_url_dialog: 'url', agent_needs_input: 'input' };

function lampPath(sid) { return path.join(boardDir(), sid + '.lamp'); }
function readLamp(sid) { try { return JSON.parse(fs.readFileSync(lampPath(sid), 'utf8')); } catch { return null; } }
// A label is about to be printed to a terminal and handed to a desktop notifier, and it comes from
// a file, an env var or session metadata. Drop C0/C1 control bytes (where ESC and the 8-bit CSI
// live), collapse whitespace, cap the length. Applied at write time AND at read time, because a
// record can predate this sanitizer or be written by any other local process.
function cleanLabel(s, max) {
  if (typeof s !== 'string') return '';
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    // C0 (where ESC lives), DEL, and C1 (where the 8-bit CSI lives) collapse to a space
    out += (cp < 0x20 || cp === 0x7F || (cp >= 0x80 && cp <= 0x9F)) ? ' ' : ch;
  }
  // cap by CODE POINT, never by UTF-16 unit: slicing mid-surrogate would leave a lone half that
  // renders as U+FFFD and makes the macOS notifier's AppleScript literal a syntax error
  const cap = max || 32;
  let res = '', n = 0;
  for (const ch of out.replace(/\s+/g, ' ').trim()) { if (n >= cap) break; res += ch; n++; }
  return res;
}
// cell-aware pad: pad() counts UTF-16 units, which drifts a whole column on a CJK or emoji label
// and would scramble the in-place redraw's line arithmetic.
function padCell(s, n) {
  s = String(s == null ? '' : s);
  let out = '', w = 0, cut = false;
  for (const ch of s) {
    const cw = glyphWidth(ch.codePointAt(0));
    if (w + cw > n) { cut = true; break; }
    out += ch; w += cw;
  }
  const ell = glyphWidth(0x2026); // 2 cells in an ambiguous-wide terminal
  if (cut && n >= ell) { // make room for the ellipsis, one glyph at a time (a wide glyph frees 2 cells)
    while (w + ell > n && out.length) { const chars = [...out]; const last = chars.pop(); w -= glyphWidth(last.codePointAt(0)); out = chars.join(''); }
    out += '…'; w += ell;
  }
  return out + ' '.repeat(Math.max(0, n - w));
}
// Project labels (`ccrig --name`, /ccrig:name) live in ~/.ccrig/names/, one small file per project folder,
// never inside the project: a file there made every named repo read as dirty (`git ●1`).
function namesDir() { return path.join(HOME, '.ccrig', 'names'); }
// the real path when the folder exists, so /var/... and /private/var/... (macOS) name the same project
function realDir(dir) { const d = path.resolve(dir); try { return fs.realpathSync(d); } catch { return d; } }
function nameFile(dir) { return path.join(namesDir(), strHash(foldPath(realDir(dir))) + '.json'); }
function savedName(dir) {
  try {
    const o = parseJsonText(fs.readFileSync(nameFile(dir), 'utf8'));
    if (isPlainObject(o) && typeof o.dir === 'string' && foldPath(realDir(o.dir)) === foldPath(realDir(dir))) return typeof o.label === 'string' ? o.label : '';
  } catch {}
  return '';
}
// The board's session label. Precedence: env override (this shell only) > the project's saved name
// (what /ccrig:name saves) > a .claude/ccrig-name in the project (where older versions wrote it) >
// Claude Code's own session name > folder name. The env var wins because it is per session, while the
// saved name is shared by every session in a project.
function sessionLabel(input, cwd) {
  // the name is saved for the project root; a session started in a subdirectory still finds it
  const root = input && input.workspace && typeof input.workspace.project_dir === 'string' ? input.workspace.project_dir : '';
  let file = '';
  for (const d of [root, cwd]) { if (!file && d) file = savedName(d); }
  for (const d of [root, cwd]) { if (!file && d) file = readTextHead(path.join(d, '.claude', 'ccrig-name'), 512).split(/\r?\n/)[0]; }
  for (const cand of [process.env.CCRIG_SESSION_NAME, file,
    (input && typeof input.session_name === 'string') ? input.session_name : '', path.basename(cwd || '')]) {
    const s = cleanLabel(cand, 32);
    if (s) return s;
  }
  return '';
}
// A later event wins on the clock; two events inside the same 1.5s are ordered by priority, so a
// Stop process that loses the scheduler race can never paint over a live "blocked".
function lampSupersedes(prev, next) {
  if (!prev || typeof prev !== 'object' || !LAMP_PRI[prev.state]) return true; // absent or corrupt -> write
  if (next.why === 'prompt') return true;  // the user typed: this turn began after any earlier Stop, however close
  if ((next.at || 0) - (prev.at || 0) >= 1500) return true;                    // clearly the later event
  return (LAMP_PRI[next.state] || 0) >= (LAMP_PRI[prev.state] || 0);           // near-simultaneous: priority
}
// Stamp this session's lamp. Hook-side only, and on the prompt path, so it stays one small read plus
// one atomic write: no transcript scan, no network, no spawn. Returns false, never throws.
function writeLamp(input, state, why, force) {
  if (CONFIG.sessionBoard !== true) return false;   // board off -> the hooks do nothing at all
  const sid = input && input.session_id;
  if (!sid || !SID_RE.test(sid) || !LAMP_PRI[state]) return false;
  const rec = { v: 1, sid, state, why: cleanLabel(why, 16), at: Date.now() };
  if (state === 'blocked') { try { rec.tsize = fs.statSync(input.transcript_path).size; } catch { rec.tsize = 0; } }
  const prev = readLamp(sid);
  if (!force && !lampSupersedes(prev, rec)) return false;
  rec.since = (prev && prev.state === state && prev.since) ? prev.since : rec.at; // when this state began
  return writeJsonAtomic(lampPath(sid), rec);
}
function clearLamp(sid) {
  if (!sid || !SID_RE.test(sid)) return;
  try { fs.unlinkSync(lampPath(sid)); } catch {}
  try { fs.unlinkSync(path.join(boardDir(), sid + '.json')); } catch {}
}
// Retention sweep over the shared board dir at a once-per-session-end moment (never per render), so
// the dir converges even for someone who never runs --board.
function sweepBoardDir() {
  try {
    for (const f of fs.readdirSync(boardDir())) {
      try {
        const p = path.join(boardDir(), f);
        if (Date.now() - fs.statSync(p).mtimeMs <= BOARD_STALE_MS) continue;
        // a lamp can sit unchanged for hours (waiting on you, or finished) while its bar still heartbeats
        if (f.endsWith('.lamp')) { try { if (Date.now() - fs.statSync(p.slice(0, -5) + '.json').mtimeMs <= BOARD_STALE_MS) continue; } catch {} }
        fs.unlinkSync(p);
      } catch {}
    }
  } catch {}
}
// another profile with headroom, freshest first; null if none qualifies
function pickFreshProfile(maxPct, maxAgeSec) {
  const here = path.basename(CFG);
  let best = null;
  try {
    for (const f of fs.readdirSync(ledgerDir())) {
      if (!f.endsWith('.json')) continue;
      let e; try { e = JSON.parse(fs.readFileSync(path.join(ledgerDir(), f), 'utf8')); } catch { continue; }
      if (!e || e.profile === here) continue;
      // e.profile becomes CLAUDE_CONFIG_DIR on failover; reject anything that is not a real .claude*
      // basename (never a traversal), matching writeLedger's own name gate, and confirm it stays under HOME.
      if (typeof e.profile !== 'string' || !/^\.claude(-[A-Za-z0-9._-]+)?$/.test(e.profile)) continue;
      if (!path.resolve(HOME, e.profile).startsWith(path.resolve(HOME) + path.sep)) continue; // resolve: HOME may end in a slash
      const age = Math.floor(Date.now() / 1000) - (e.ts || 0);
      if (age > (maxAgeSec || 6 * 3600)) continue;                 // too stale to trust
      const s = typeof e.session === 'number' ? e.session : 100;
      const w = typeof e.weekly === 'number' ? e.weekly : 100;
      const head = Math.max(s, w);
      if (head >= (maxPct != null ? maxPct : 85)) continue;        // not enough headroom
      if (!best || head < best.head) best = { profile: e.profile, dir: path.join(HOME, e.profile), head, session: s, weekly: w };
    }
  } catch {}
  return best;
}
// ONE naming rule everywhere (badge, ledger, install/sessions output), the same as claude-profile's:
// ~/.claude -> default, ~/.claude-<name> -> <name>, any other dir -> its own name; profileLabels wins
function profileLabelOf(base) {
  if (CONFIG.profileLabels && CONFIG.profileLabels[base]) return CONFIG.profileLabels[base];
  return base === '.claude' ? 'default' : (base.startsWith('.claude-') && base.length > 8 ? base.slice(8) : base) || 'default';
}

// --- Feature 3: burn-rate forecast. Keep a tiny rolling sample of usage over
// time (per session, in tmp) and project when the window would hit 100%.
// The tmp caches live in a per-user, owner-checked 0700 dir. On Linux os.tmpdir() is the shared /tmp, where
// another user could plant a cache file (fake branch text for this bar) or read ours (branches, subagent
// task names). If that dir is not safely ours, fall back to the profile dir.
let CACHE_DIR = null;
function cacheDir() {
  if (CACHE_DIR) return CACHE_DIR;
  const mine = (d) => {
    // look before creating: the dir exists on every render but the first, so this is one call, not two
    const ok = (st) => st.isDirectory() && !st.isSymbolicLink() && (typeof process.getuid !== 'function' || st.uid === process.getuid());
    try { return ok(fs.lstatSync(d)); } catch {}
    try { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); } catch {}
    try { return ok(fs.lstatSync(d)); } catch { return false; }
  };
  const t = path.join(os.tmpdir(), 'ccrig-' + (typeof process.getuid === 'function' ? process.getuid() : 'user'));
  CACHE_DIR = mine(t) ? t : path.join(CFG, '.cache');
  if (CACHE_DIR !== t) mine(CACHE_DIR);
  return CACHE_DIR;
}
function sampleFile(sid) { return path.join(cacheDir(), 'ccbsl-usage-' + strHash(sid) + '.jsonl'); }
// the sample lines, read from disk once per process: recording a sample and both burn rates (and the mod's
// state block) all work from this copy, which recordSample keeps in step with what it writes
let SAMPLES = null;
function sampleLines(sid) {
  const file = sampleFile(sid);
  if (SAMPLES && SAMPLES.file === file) return SAMPLES.lines;
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch {}
  SAMPLES = { file, lines };
  return lines;
}
function recordSample(sid, sPct, wPct, sReset, wReset, cwin) {
  if ((CONFIG.forecast === false && cfgAutopilot() !== 'resume') || !sid || !SID_RE.test(sid)) return;
  const now = Math.floor(Date.now() / 1000);
  const file = sampleFile(sid);
  let lines = sampleLines(sid).slice();
  // first sample for this session: sweep stale ccbsl-usage-* files (one per old session
  // accumulates in tmp otherwise). Mirrors the 14-day retention on tickets/checkpoints.
  if (!lines.length) {
    try {
      const tmp = cacheDir();
      for (const f of fs.readdirSync(tmp)) {
        if (f.startsWith('ccbsl-usage-') && f.endsWith('.jsonl')) {
          try { const p = path.join(tmp, f); if (Date.now() - fs.statSync(p).mtimeMs > 14 * 86400 * 1000) fs.unlinkSync(p); } catch {}
        }
      }
    } catch {}
  }
  // a window reset (usage drops sharply) invalidates the old slope: start the buffer fresh
  try {
    const last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
    if (last) {
      // a window rolls over when usage drops sharply OR its reset time jumps ahead by more than 10 minutes
      // (a small drop, say 14% to 6%, is still a new window: the old climb must not feed the new forecast)
      const rolled = (now_, prev) => typeof now_ === 'number' && typeof prev === 'number' && now_ > prev + 600;
      if ((sPct != null && typeof last.s === 'number' && sPct < last.s - 15) || (wPct != null && typeof last.w === 'number' && wPct < last.w - 15) || rolled(sReset, last.rs) || rolled(wReset, last.rw)) lines = [];
      else if (now - last.t < 12) return; // throttle: at most one sample per 12s
    }
  } catch {}
  const smp = { t: now, s: sPct == null ? null : Math.round(sPct * 10) / 10, w: wPct == null ? null : Math.round(wPct * 10) / 10 };
  if (sReset != null) smp.rs = sReset;
  if (wReset != null) smp.rw = wReset;
  if (cwin) smp.cw = cwin;
  lines.push(JSON.stringify(smp));
  if (lines.length > 40) lines = lines.slice(-40);               // rolling window
  try { fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 }); SAMPLES = { file, lines }; } catch {}
}
// The burn rate (%/sec) behind the forecast: the Theil-Sen slope, the median of every pairwise slope, so one
// big turn landing at once (a step) does not read as a rate the way a least-squares line did. It needs at
// least 4 samples over at least 2 minutes; with less there is no rate to trust. Pure: pts = [[t, pct], ...].
// (Differences only, so raw epoch seconds cannot cancel each other out the way least-squares sums did.)
function burnSlope(pts) {
  if (!Array.isArray(pts) || pts.length < 4) return null;
  if (pts[pts.length - 1][0] - pts[0][0] < 120) return null;
  const slopes = [];
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) { const dt = pts[j][0] - pts[i][0]; if (dt > 0) slopes.push((pts[j][1] - pts[i][1]) / dt); }
  }
  if (!slopes.length) return null;
  slopes.sort((a, b) => a - b);
  const m = slopes.length >> 1;
  return slopes.length % 2 ? slopes[m] : (slopes[m - 1] + slopes[m]) / 2;
}
function burnRate(sid, field) {
  const pts = [];
  for (const l of sampleLines(sid)) { let o; try { o = JSON.parse(l); } catch { continue; } if (o && typeof o.t === 'number' && typeof o[field] === 'number') pts.push([o.t, o[field]]); }
  const slope = burnSlope(pts);
  return slope == null ? null : { slope, last: pts[pts.length - 1][1] };
}

// spawn the detached, sleep-safe watcher that will relaunch this session at reset
function armWatcher(sid, cwd) {
  if (!actAllowed()) return;
  spawnDetached(process.execPath, [__filename, '--watch', sid], { cwd });
}
// Feature 1: at critical usage, snapshot the work and, per config, arm auto-resume.
function armAutopilot(input, which, pct, resetEpoch) {
  const sid = input.session_id;
  if (!sid || !SID_RE.test(sid)) return;
  const mode = cfgAutopilot();
  if (mode === 'off') return; // plain --install (default): no checkpoint, no notify, no watcher
  const willResume = mode === 'resume' && (which === 'session' || CONFIG.autopilotWeekly === true);
  // A second limit in one session (a later window hitting critical) must re-arm, not go stale.
  // Detect a changed binding window/reset and, in resume mode, disarm the old watcher + clear its
  // once-markers so a fresh watcher/notification fires for the NEW schedule.
  const ex = readCheckpoint(sid);
  const windowChanged = !ex || ex.window !== which || ex.resets_at !== resetEpoch;
  // Write the critical checkpoint on a new/changed window, OR to UPGRADE a warn-band
  // "limit near" checkpoint (written pre-critical by maybeNearCheckpoint) into the real
  // critical snapshot with fresh todos. Each fires at most once per window, so the git
  // subprocesses inside writeCheckpoint stay off the per-render hot path.
  let needsCritCheckpoint = windowChanged || !/critical/.test((ex && ex.reason) || '');
  // continuous-refresh: also re-snapshot every ~10s while critical, so the checkpoint tracks the
  // latest completed step through the danger band (the render loop drives this: every message, and every few seconds between them).
  if (!needsCritCheckpoint && CONFIG.continuousCheckpoint !== false) {
    try { needsCritCheckpoint = Date.now() - fs.statSync(checkpointPath(sid)).mtimeMs >= 10000; } catch { needsCritCheckpoint = true; }
  }
  if (needsCritCheckpoint) {
    writeCheckpoint(input, { reason: which + ' limit critical', window: which, resets_at: resetEpoch });
  }
  if (windowChanged) {
    if (willResume) {
      try { const pid = parseInt(fs.readFileSync(watchPidFile(sid), 'utf8'), 10) || 0; if (isOurWatcher(pid, sid)) process.kill(pid); } catch {}
      for (const tag of ['watch', 'notified']) { try { fs.unlinkSync(path.join(guardDir(), sid + '.' + tag)); } catch {} }
    } else {
      try { fs.unlinkSync(path.join(guardDir(), sid + '.notified')); } catch {} // renotify for the new window
    }
  }
  const label = which === 'session' ? 'session (5h)' : 'weekly (7d)';
  const when = resetEpoch ? fmtReset(resetEpoch) : 'the next window';
  oncePerSession(sid, 'notified', () => notify('Claude Code: ' + label + ' limit',
    'Work checkpointed. ' + (willResume ? 'Auto-resume armed for ' + when + '.' : 'Resume with claude --resume after ' + when + '.')));
  // CCRIG_MOD_OWNS_RESUME: the Claude Code mod resumes this session in place at the reset, and arms
  // the detached watcher only when the terminal closes first (--hook mod-exit)
  if (willResume && process.env.CCRIG_MOD_OWNS_RESUME !== '1') {
    // the once-marker outlives a watcher killed by a reboot, logout or OOM: re-arm when the pid is gone
    // and the reset is still ahead (after it, a missing watcher already fired or stood down)
    const marker = path.join(guardDir(), sid + '.watch');
    try {
      if (resetEpoch && resetEpoch > nowSec() && Date.now() - fs.statSync(marker).mtimeMs > 30000) {
        let pid = 0; try { pid = parseInt(fs.readFileSync(watchPidFile(sid), 'utf8'), 10) || 0; } catch {}
        if (!pid || !pidAlive(pid)) fs.unlinkSync(marker);
      }
    } catch {}
    oncePerSession(sid, 'watch', () => armWatcher(sid, inputCwd(input)));
  }
}
// Feature 4: a compact hint pointing at another profile that still has headroom
function failoverHint() {
  if (CONFIG.ledger === false) return '';
  const fo = pickFreshProfile(85, 6 * 3600);
  if (!fo) return '';
  return c(K.sky, '⤳ ' + profileLabelOf(fo.profile) + ' free ' + Math.round(100 - fo.head) + '%');
}

// Stand autopilot down when a window that was armed at the limit has RECOVERED before its
// reset — a plan upgrade or an extra-usage purchase grew the quota mid-window, so the same
// session just kept going and nothing needs relaunching. Only trusts a PRESENT reading:
// a null used_percentage (rate_limits can drop out entirely, plausibly while blocked at the
// wall) is NOT recovery — `null < warnAt` is true in JS, so guarding on it explicitly matters.
// Clearing the checkpoint is enough: the watcher stands itself down within one poll when the
// checkpoint vanishes, so we avoid shelling out to `ps` (isOurWatcher) on the render hot path.
function disarmIfRecovered(input, sPct, wPct, warnAt) {
  const sid = input.session_id;
  if (!sid || !SID_RE.test(sid)) return;
  if (!fs.existsSync(checkpointPath(sid))) return;         // cheap gate: nothing armed
  const cp = readCheckpoint(sid);
  if (!cp || !/limit/.test(cp.reason || '') || !windowActive(cp.resets_at)) return;
  const pct = cp.window === 'weekly' ? wPct : sPct;
  if (pct == null || pct >= warnAt) return;                // absent or still near -> leave armed
  clearSessionGuardState(sid);
}
// Throttled warn-band checkpoint (guardian only; the caller gates on autopilot != 'off').
// Writing recovery state from the WARN threshold means a wall that arrives without a
// >=critical render still leaves a checkpoint to restore. Never downgrades a live critical
// checkpoint, and skips if a recent-enough one already covers us (bounds writeCheckpoint's
// git subprocesses to about once per 10s continuous, or 5 min when continuousCheckpoint is off).
function maybeNearCheckpoint(input, which, resetEpoch) {
  const sid = input.session_id;
  if (!sid || !SID_RE.test(sid)) return;
  const ex = readCheckpoint(sid);
  // continuous-refresh (default) re-snapshots every ~10s so a wall that lands here has a current
  // checkpoint; with it off, fall back to coarse 5-min coverage (just so an unrendered wall recovers).
  const throttleMs = CONFIG.continuousCheckpoint === false ? 5 * 60 * 1000 : 10 * 1000;
  if (ex) {
    if (/critical/.test(ex.reason || '') && windowActive(ex.resets_at)) return; // don't clobber a critical cp
    try { if (Date.now() - fs.statSync(checkpointPath(sid)).mtimeMs < throttleMs) return; } catch {}
  }
  writeCheckpoint(input, { reason: which + ' limit near', window: which, resets_at: resetEpoch });
}

// Shown once session OR weekly usage crosses thresholds.usage.warn. Escalates at
// critical: the resume ticket + checkpoint are written and autopilot is armed.
function resumeHintSeg(input, sPct, wPct, sReset, wReset, live) {
  const t = CONFIG.thresholds.usage;
  const warnAt = warnAtOf(t);
  const critAt = t.critical != null ? t.critical : 98;
  // recovered-mid-window? drop the armed autopilot before doing anything else.
  if (live) disarmIfRecovered(input, sPct, wPct, warnAt);
  // only an ACTIVE window (reset still in the future) counts; a passed reset refreshed it
  const near = (p, r) => p != null && p >= Math.min(warnAt, critAt) && windowActive(r); // a critical set below warn still fires
  const sOn = near(sPct, sReset), wOn = near(wPct, wReset);
  if (!sOn && !wOn) return '';
  const sCrit = sOn && sPct >= critAt, wCrit = wOn && wPct >= critAt;
  if (sCrit || wCrit) {
    const which = sCrit ? 'session' : 'weekly';
    const pct = sCrit ? sPct : wPct, reset = sCrit ? sReset : wReset;
    // side effects (ticket/checkpoint/watcher/notify) only on the LIVE render, so a
    // hand-edited `critical` threshold can't make --demo/--config/--selftest write files.
    const saved = live && CONFIG.resumeTickets !== false && writeResumeTicket(input, pct, which, reset, true);
    if (live) armAutopilot(input, which, pct, reset);
    const willResume = cfgAutopilot() === 'resume' && (which === 'session' || CONFIG.autopilotWeekly === true);
    const tail = willResume
      ? c(K.dim, ': checkpoint saved, ') + c(K.yellow, 'autopilot armed')
      : c(K.dim, saved ? ': resume ticket saved, pick up with ' : ': resume with ') + c(K.yellow, 'claude --resume');
    const fo = failoverHint();
    const head = cBold(K.red, warnGlyph() + ' limit imminent');
    const full = head + tail + (fo ? c(K.dim, ' · ') + fo : '');
    return [full, head + c(K.dim, ' · ') + c(K.yellow, willResume ? 'autopilot armed' : 'claude --resume'), head];
  }
  // near but not yet critical: keep a fresh-enough checkpoint + ticket so a wall that
  // arrives WITHOUT a >=critical render (a jump straight from 9x% to the wall, or the last
  // pre-wall render landing sub-critical) still has recovery state. (A per-model weekly cap is not
  // in the statusline data at all, so it is only covered while an all-model window is also this high.) The
  // watcher + notify stay critical-only (arming at warn would relaunch a session that ended
  // cleanly before the reset), and this is gated to the guardian so a plain install still
  // checkpoints nothing.
  if (live && cfgAutopilot() !== 'off') {
    const which = sOn ? 'session' : 'weekly';
    const pct = sOn ? sPct : wPct, reset = sOn ? sReset : wReset;
    if (CONFIG.resumeTickets !== false) writeResumeTicket(input, pct, which, reset);
    maybeNearCheckpoint(input, which, reset);
  }
  // refined: the meter already says it (the ▲, the number in red, and " · saved"), so no line of its own;
  // the line comes back at critical, where it names the ticket and the command
  if (isRefined()) return '';
  // "auto-saved" only when the guardian really saves here (on, with a session id to key it by)
  const saves = cfgAutopilot() !== 'off' && input.session_id && SID_RE.test(input.session_id);
  const head = cBold(K.red, warnGlyph() + ' near limit');
  const full = head + c(K.dim, saves ? ': auto-saved, resume with ' : ': resume with ') + c(K.yellow, 'claude --continue');
  return [full, head + c(K.dim, ' · ') + c(K.yellow, 'claude --continue'), head];
}

// Feature 3: predictive burn-rate ETA + pace verdict, from the sample ring buffer.
// Shows only when it has something worth saying (enough samples + a live window).
function forecastInfo(sid, sPct, sReset, wPct, wReset) {
  if (CONFIG.forecast === false || !sid) return null;
  const now = nowSec();
  // pick the window projected to hit its ceiling first
  const cands = [];
  const consider = (name, pct, reset) => {
    // need a real, future reset to forecast: without one there is no horizon to compare against
    if (pct == null || reset == null || !windowActive(reset)) return;
    const br = burnRate(sid, name === 'session' ? 's' : 'w');
    if (!br || br.slope <= 0) return;
    const etaSec = ((100 - br.last) / br.slope);                    // seconds to 100%
    if (etaSec <= 0) return;
    cands.push({ name, etaSec, toReset: reset - now, pct });
  };
  consider('session', sPct, sReset);
  consider('weekly', wPct, wReset);
  if (!cands.length) return null;
  cands.sort((a, b) => a.etaSec - b.etaSec);
  // A window that resets before it would exhaust never blocks you. Show the soonest
  // window that WILL actually block; only if none will, report the soonest as safe.
  const threats = cands.filter((c) => c.etaSec < c.toReset);
  if (!threats.length) return { window: cands[0].name, etaSec: cands[0].etaSec, safe: true, mins: null, text: '⏳ ' + cands[0].name + ' safe (resets first)' };
  const top = threats[0];
  const mins = Math.max(1, Math.round(top.etaSec / 60));
  const human = mins >= 60 ? Math.floor(mins / 60) + 'h' + (mins % 60 ? (mins % 60) + 'm' : '') : mins + 'm';
  const verdict = mins <= 15 ? ' · slow down' : '';
  return { window: top.name, etaSec: top.etaSec, safe: false, mins, text: '⏳ ~' + human + ' to ' + top.name + ' limit' + verdict };
}
function forecastSeg(sid, sPct, sReset, wPct, wReset) {
  const f = forecastInfo(sid, sPct, sReset, wPct, wReset);
  if (!f) return '';
  if (!isRefined()) { if (f.safe) return c(K.green, f.text); return c(f.mins <= 15 ? K.red : f.mins <= 45 ? K.yellow : K.green, f.text); }
  const text = f.text.replace(/^⏳ /, ''), short = f.window === 'session' ? '5h' : '7d';
  if (f.safe) return [c(K.green, text), c(K.green, short + ' safe')];
  const col = f.mins <= 15 ? K.red : f.mins <= 45 ? K.yellow : K.green;
  const human = f.mins >= 60 ? Math.floor(f.mins / 60) + 'h' + (f.mins % 60 ? (f.mins % 60) + 'm' : '') : f.mins + 'm';
  return [c(col, text), c(col, '~' + human + ' to ' + short + ' limit'), c(col, '~' + human + ' left')];
}
// What the Claude Code mod needs to decide nothing on its own: the thresholds, the guardian settings, the
// forecast, the armed resume and the update hint, printed beside the segments under CCRIG_HOST=mod.
function modState(input) {
  const rl = input.rate_limits || {};
  const pctOf = (o) => (o && typeof o.used_percentage === 'number') ? o.used_percentage : null;
  const resetOf = (o) => (o && typeof o.resets_at === 'number') ? o.resets_at : null;
  const t = CONFIG.thresholds.usage;
  const f = forecastInfo(input.session_id, pctOf(rl.five_hour), resetOf(rl.five_hour), pctOf(rl.seven_day), resetOf(rl.seven_day));
  const sid = typeof input.session_id === 'string' && SID_RE.test(input.session_id) ? input.session_id : '';
  const cp = sid ? readCheckpoint(sid) : null;
  const armed = !!(cp && /limit/.test(cp.reason || '') && cp.resets_at && windowActive(cp.resets_at));
  const info = CONFIG.updateCheck === false ? null : readUpdateInfo();
  const latest = info && info.latest && semverGt(info.latest, VERSION) ? info.latest : null;
  return {
    thresholds: { green: t.green, yellow: t.yellow, warn: warnAtOf(t), critical: t.critical != null ? t.critical : 98 },
    mode: CONFIG.mode,
    autopilot: cfgAutopilot(),
    keepWorking: !!cfgKeepWorking(),
    sessionBoard: CONFIG.sessionBoard === true,
    forecast: f ? { window: f.window, etaSec: Math.round(f.etaSec), safe: f.safe, text: f.text } : null,
    resume: { armed, window: armed ? cp.window || '' : '', resetsAt: armed ? cp.resets_at : null },
    update: { latest, hint: latest ? MOD_UPDATE_CMD : '' },
    fable: fableState(),
    ...modLook(),
  };
}
// How the bar writes a reset, for the mod: the day/month layout of the user's locale, the bar's clock (resetStyle,
// else the locale's), the locale's weekday names and whether a reset later this week reads as its weekday (refined)
// or as a date (classic). The mod's own runtime may not see the locale. Sent in the state, and printed alone by
// --mod-look for a session whose status line ccrig init wired, where the mod never renders the bar.
function modLook() {
  return { date: localeInfo().date, clock: { style: resetClockStyle(), days: localeInfo().days.slice(), week: isRefined() } };
}
// the Fable window for the mod's pane, toasts and band alert (null when off, stale or unknown)
function fableState() {
  if (!fableOn()) return null;
  const fw = fableWindow(readFableInfo());
  if (fw.pct == null) return null;
  return fw.reset ? { pct: fw.pct, resetsAt: new Date(fw.reset * 1000).toISOString() } : { pct: fw.pct };
}

// ===========================================================================
// UPDATES: a once-a-day background check pings the public repo for a newer
// version and caches the result; the render only READS that cache (zero-network).
// ===========================================================================
function updateCacheFile() { return path.join(CFG, '.ccbsl-update.json'); }

// ---- Fable weekly limit (opt-in "fableLimit") ----------------------------------------------------
// Claude Code sends the status line five_hour, seven_day and (behind a gateway) spend_limit, not Fable's
// weekly window. That one lives in the usage endpoint's limits[] (a "weekly_scoped" row whose scope.model.display_name is "Fable"), so a
// detached child fetches it and the render only reads the cache, exactly like the update check.
const FABLE_EVERY_MS = 60 * 1000;           // how often the background check may run
const FABLE_BACKOFF_MS = 10 * 60 * 1000;    // after a failure (no token, 401, offline)
const FABLE_STALE_MS = 30 * 60 * 1000;      // an older number is not shown at all
const FABLE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
function fableCacheFile() { return path.join(CFG, '.ccrig-fable.json'); }
function readFableInfo() { try { return JSON.parse(fs.readFileSync(fableCacheFile(), 'utf8')); } catch { return null; } }
function fableOn() { return CONFIG.fableLimit === true && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN; }
// the cached Fable window, or nulls when it is off, missing, an error or stale
function fableWindow(info, now) {
  const none = { pct: null, reset: null };
  if (!info || typeof info.fetchedAt !== 'number' || (now || Date.now()) - info.fetchedAt > FABLE_STALE_MS) return none;
  return { pct: normPct(info.pct), reset: normEpoch(info.resetsAt) };
}
function maybeFetchFable(info) {
  if (!fableOn() || !actAllowed()) return false;
  const wait = info && info.error ? FABLE_BACKOFF_MS : FABLE_EVERY_MS;
  if (info && info.checkedAt && (Date.now() - info.checkedAt) < wait) return false;
  // stamp the attempt first (atomically) so a slow or blocked network never spawns a child per render
  if (!writeJsonAtomic(fableCacheFile(), Object.assign({}, info || {}, { checkedAt: Date.now() }))) return false;
  spawnDetached(process.execPath, [__filename, '--fetch-fable'], { env: Object.assign({}, process.env, { NODE_USE_SYSTEM_CA: '1', CCBSL_BG_CHECK: '1' }) });
  return true;
}
// ISO string or epoch (s or ms) -> epoch seconds
function toEpochSec(v) {
  if (typeof v === 'number') return normEpoch(v);
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}
// pure: the Fable row out of a /api/oauth/usage body, or null when the plan has none
function parseFableUsage(j) {
  if (!j || typeof j !== 'object') return null;
  const rows = Array.isArray(j.limits) ? j.limits : [];
  const row = rows.find((r) => r && typeof r === 'object' && r.scope && r.scope.model && /\bfable\b/i.test(String(r.scope.model.display_name || '')));
  if (row && typeof row.percent === 'number' && Number.isFinite(row.percent)) {
    return { pct: normPct(row.percent), resetsAt: toEpochSec(row.resets_at), name: cleanLabel(String(row.scope.model.display_name), 24) || 'Fable' };
  }
  // older bodies carry the Fable window as the top-level seven_day_overage_included
  const o = j.seven_day_overage_included;
  if (o && typeof o === 'object' && typeof o.utilization === 'number' && Number.isFinite(o.utilization)) {
    return { pct: normPct(o.utilization), resetsAt: toEpochSec(o.resets_at), name: 'Fable' };
  }
  return null;
}
// the Claude.ai sign-in token Claude Code stored for this profile: .credentials.json, or on macOS the
// login keychain. Read only, never refreshed or written: Claude Code keeps it fresh on its own.
function readOauthToken() {
  let raw = null;
  try { raw = fs.readFileSync(path.join(CFG, '.credentials.json'), 'utf8'); } catch {}
  if (!raw && process.platform === 'darwin') {
    try {
      raw = require('child_process').execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
        { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {}
  }
  if (!raw) return { error: 'no Claude sign-in found (an API key has no plan limits)' };
  let o; try { o = JSON.parse(raw).claudeAiOauth; } catch { return { error: 'could not read the sign-in' }; }
  if (!o || typeof o.accessToken !== 'string' || !o.accessToken) return { error: 'no Claude sign-in found' };
  if (typeof o.expiresAt === 'number' && o.expiresAt < Date.now()) return { error: 'sign-in token expired; Claude Code renews it on its next request' };
  return { token: o.accessToken };
}
// --fetch-fable: the detached background check (also runnable by hand; prints the result)
function runFetchFable() {
  const prev = readFableInfo() || {};
  const done = (rec) => {
    const out = Object.assign({ checkedAt: Date.now() }, rec);
    if (rec.error && typeof prev.fetchedAt === 'number') Object.assign(out, { fetchedAt: prev.fetchedAt, pct: prev.pct, resetsAt: prev.resetsAt, name: prev.name });
    writeJsonAtomic(fableCacheFile(), out);
    if (!process.env.CCBSL_BG_CHECK) {
      process.stdout.write(rec.error ? 'fable: ' + rec.error + '\n'
        : rec.none ? 'fable: this plan has no separate Fable limit\n'
        : 'fable: ' + Math.round(rec.pct) + '% used' + (rec.resetsAt ? ', resets ' + fmtReset(rec.resetsAt) : '') + '\n');
    }
    process.exit(rec.error ? 1 : 0);
  };
  if (CONFIG.fableLimit !== true) { if (!process.env.CCBSL_BG_CHECK) process.stdout.write('fable: off. Set "fableLimit": true in ' + CONFIG_PATH + ' to turn it on.\n'); process.exit(0); }
  const test = process.env.CCRIG_USAGE_FILE; // tests: read a saved body from disk, no token, no network
  const handle = (err, body) => {
    if (err) return done({ error: /HTTP 401|HTTP 403/.test(String(err.message)) ? 'the usage endpoint refused the sign-in (' + err.message + ')' : 'usage check failed: ' + err.message });
    let j; try { j = JSON.parse(body); } catch { return done({ error: 'usage endpoint sent something that is not JSON' }); }
    const f = parseFableUsage(j);
    return done(f ? Object.assign({ fetchedAt: Date.now() }, f) : { none: true, fetchedAt: null });
  };
  if (test) return fs.readFile(test, 'utf8', handle);
  const t = readOauthToken();
  if (t.error) return done({ error: t.error });
  httpGetText(FABLE_USAGE_URL, 0, handle, { headers: { Authorization: 'Bearer ' + t.token, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json' }, noRedirect: true });
}
function readUpdateInfo() { try { return JSON.parse(fs.readFileSync(updateCacheFile(), 'utf8')); } catch { return null; } }
// atomic JSON write (tmp + rename) so a killed writer never leaves half-written JSON
function writeJsonAtomic(file, obj) {
  // pid-unique tmp so two concurrent same-profile writers don't clobber each other's temp
  let tmp;
  try {
    // write beside the REAL file, so a dotfiles symlink (stow, chezmoi, yadm) stays a link to the updated
    // file, and keep its mode, so a settings.json locked to 0600 (it can hold env secrets) stays 0600
    let target = file;
    try { if (fs.lstatSync(file).isSymbolicLink()) target = fs.realpathSync(file); } catch {}
    let mode = 0o600;
    try { mode = fs.statSync(target).mode & 0o777; } catch {}
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 }); // a dir we create (board, ledger) is private
    tmp = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode });
    try { fs.chmodSync(tmp, mode); } catch {} // the umask can only narrow it; set it exactly
    fs.renameSync(tmp, target);
    return true;
  } catch { try { if (tmp) fs.unlinkSync(tmp); } catch {} return false; } // never strand the tmp (Windows EPERM on rename-over-open)
}
function updateNotifierOff() { return !!process.env.NO_UPDATE_NOTIFIER; }
// compare dotted numeric versions; true if a > b (non-numeric parts ignored safely).
// Policy: keep VERSION strictly numeric x.y.z — a '-rc' suffix makes parseRemoteVersion
// return null (the check then no-ops silently), which is the intended safe degrade.
function semverGt(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) > (pb[i] || 0)) return true; if ((pa[i] || 0) < (pb[i] || 0)) return false; }
  return false;
}
// ⬆ badge: shown only when a newer version is cached, not yet dismissed, and the check
// is still fresh (a blocked network shouldn't nag forever about a version you can't fetch).
let DEMO_UPDATE_LATEST = null; // set by --demo so the preview can show the badge
function updateSeg(info) {
  if (CONFIG.updateCheck === false || updateNotifierOff()) return '';
  const latest = DEMO_UPDATE_LATEST || (info && info.latest);
  if (!latest || !semverGt(latest, VERSION)) return '';
  if (!DEMO_UPDATE_LATEST) {
    if (info && info.seen && !semverGt(latest, info.seen)) return '';              // dismissed / already applied
    // stop nagging about a version we can't re-fetch: base staleness on the last SUCCESSFUL check
    // (falling back to checkedAt for old caches), so a failing daily check can't keep it fresh forever.
    const stale = info && (info.lastSuccessAt != null ? info.lastSuccessAt : info.checkedAt);
    if (stale != null && (Date.now() - stale) > 30 * 86400 * 1000) return '';
  }
  const how = c(K.dim, installKind() === 'mod' ? ' /plugin update' : ' update');
  // refined: one colored ↑ on a dim line; a new version is news, not an alarm louder than a model drop
  if (isRefined()) return c(K.update, '↑') + c(K.dim, ' v' + latest) + how;
  return cBold(K.update, '⬆ v' + latest) + how;
}
// once-a-day, spawn the detached background check; never blocks the render. Takes the
// cache already read this render (no second read on the hot path).
function maybeCheckUpdate(info) {
  if (CONFIG.updateCheck === false || updateNotifierOff() || !actAllowed()) return false;
  const day = 24 * 3600 * 1000;
  if (info && info.checkedAt && (Date.now() - info.checkedAt) < day) return false; // throttled
  // stamp the attempt NOW (atomically) so a blocked network can't respawn a checker every render.
  // If the stamp can't persist (unwritable CFG), do NOT spawn — else every render would launch a
  // network-touching child (a C2 violation + a process leak). Fail closed on the throttle.
  if (!writeJsonAtomic(updateCacheFile(), Object.assign({ current: VERSION }, info || {}, { checkedAt: Date.now() }))) return false;
  // NODE_USE_SYSTEM_CA lets the child trust a corporate root CA (no-op on older Node)
  spawnDetached(process.execPath, [__filename, '--check-update'], { env: Object.assign({}, process.env, { NODE_USE_SYSTEM_CA: '1', CCBSL_BG_CHECK: '1' }) });
  return true;
}

// fetch text from an http(s) URL OR, when CCBSL_UPDATE_BASE points at a local path
// (tests / air-gapped mirrors), read it straight from disk. Best-effort; never throws.
function fetchText(url, cb) {
  if (!/^https?:\/\//i.test(url)) { fs.readFile(url, 'utf8', (e, d) => cb(e, d)); return; }
  httpGetText(url, 0, cb);
}
function noProxy(host) {
  const np = (process.env.NO_PROXY || process.env.no_proxy || '').split(',').map((s) => s.trim()).filter(Boolean);
  return np.some((raw) => {
    const p = raw.startsWith('*.') ? raw.slice(1) : raw;   // curl/Go-style *.example.com -> .example.com
    return p === '*' || host === p || (p.startsWith('.') && host.endsWith(p)) || host.endsWith('.' + p);
  });
}
function httpGetText(url, depth, cb, opts) {
  if (depth > 5) return cb(new Error('too many redirects'));
  let u;
  try { u = new URL(url); } catch (e) { return cb(e); }
  const isHttps = u.protocol === 'https:';
  const proxy = isHttps ? (process.env.HTTPS_PROXY || process.env.https_proxy) : (process.env.HTTP_PROXY || process.env.http_proxy);
  const headers = Object.assign({ 'User-Agent': 'ccbsl/' + VERSION, Accept: 'text/plain, */*' }, (opts && opts.headers) || {});
  const onRes = (res) => {
    // once-guard: res.destroy() (used for the size cap) suppresses 'end', so deliver the
    // result/error exactly once from whichever handler fires first.
    let settled = false;
    const finish = (err, data) => { if (settled) return; settled = true; cb(err, data); };
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.resume();
      // a request carrying a credential never follows a redirect: the token must reach only the host it was meant for
      if (opts && opts.noRedirect) return finish(new Error('HTTP ' + res.statusCode + ' redirect refused'));
      let nextU; try { nextU = new URL(res.headers.location, url); } catch { return finish(new Error('bad redirect')); }
      // the network layer refuses, not mangles: only http(s), and never an https->http downgrade
      if (!/^https?:$/.test(nextU.protocol)) return finish(new Error('unsupported redirect scheme: ' + nextU.protocol));
      if (isHttps && nextU.protocol === 'http:') return finish(new Error('refusing an https->http downgrade redirect'));
      return httpGetText(nextU.toString(), depth + 1, finish);
    }
    if (res.statusCode !== 200) { res.resume(); return finish(new Error('HTTP ' + res.statusCode)); }
    // a body cut short would still pass the shape gates, so check it arrived whole: the byte count
    // against Content-Length, and no connection-delimited (unframed) body at all
    const cl = res.headers['content-length'] != null ? Number(res.headers['content-length']) : null;
    if (cl == null && !/chunked/i.test(res.headers['transfer-encoding'] || '')) { res.resume(); return finish(new Error('response has no length framing')); }
    const parts = []; let n = 0;
    res.on('data', (x) => { parts.push(x); n += x.length; if (n > 6 * 1024 * 1024) { res.destroy(); finish(new Error('response too large')); } });
    res.on('end', () => { if (cl != null && n !== cl) return finish(new Error('truncated response (' + n + ' of ' + cl + ' bytes)')); finish(null, Buffer.concat(parts).toString('utf8')); });
    res.on('error', finish);
  };
  try {
    if (proxy && !noProxy(u.hostname)) return httpViaProxy(u, proxy, isHttps, headers, onRes, cb);
    const mod = require(isHttps ? 'https' : 'http');
    const req = mod.get({ hostname: u.hostname, port: u.port || (isHttps ? 443 : 80), path: u.pathname + u.search, headers, timeout: 7000 }, onRes);
    req.on('error', cb);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  } catch (e) { cb(e); }
}
// minimal zero-dep proxy support: CONNECT-tunnel for https, absolute-URI GET for http
function httpViaProxy(u, proxy, isHttps, headers, onRes, cb) {
  let p;
  try { p = new URL(proxy); } catch (e) { return cb(e); }
  const auth = p.username ? { 'Proxy-Authorization': 'Basic ' + Buffer.from(decodeURIComponent(p.username) + ':' + decodeURIComponent(p.password || '')).toString('base64') } : {};
  const proxyPort = p.port || (p.protocol === 'https:' ? 443 : 80);
  // an https:// proxy is spoken to over TLS: its Proxy-Authorization must never cross the wire in clear
  const tlsProxy = p.protocol === 'https:';
  if (!isHttps) {
    const http = require(tlsProxy ? 'https' : 'http');
    const req = http.get({ hostname: p.hostname, port: proxyPort, path: u.toString(), headers: Object.assign({ Host: u.host }, headers, auth), timeout: 7000 }, onRes);
    req.on('error', cb); req.on('timeout', () => req.destroy(new Error('timeout')));
    return;
  }
  const net = require('net'), tls = require('tls');
  const sock = tlsProxy ? tls.connect({ host: p.hostname, port: proxyPort, servername: p.hostname }) : net.connect(proxyPort, p.hostname);
  let done = false; const fail = (e) => { if (!done) { done = true; try { sock.destroy(); } catch {} cb(e); } };
  sock.setTimeout(7000, () => fail(new Error('proxy timeout')));
  sock.on('error', fail);
  sock.on(tlsProxy ? 'secureConnect' : 'connect', () => {
    sock.write('CONNECT ' + u.hostname + ':' + (u.port || 443) + ' HTTP/1.1\r\nHost: ' + u.hostname + ':' + (u.port || 443) + '\r\n' +
      (auth['Proxy-Authorization'] ? 'Proxy-Authorization: ' + auth['Proxy-Authorization'] + '\r\n' : '') + 'Connection: keep-alive\r\n\r\n');
  });
  let head = '';
  const onData = (chunk) => {
    head += chunk.toString('binary');
    const i = head.indexOf('\r\n\r\n');
    if (i < 0) return;
    sock.removeListener('data', onData);
    if (!/^HTTP\/\d\.\d 200/.test(head)) return fail(new Error('proxy CONNECT ' + head.slice(0, head.indexOf('\r\n'))));
    // any bytes the proxy already sent past the header terminator belong to the origin's
    // TLS handshake — put them back so tls.connect doesn't lose the ServerHello.
    const leftover = Buffer.from(head.slice(i + 4), 'binary');
    if (leftover.length) { try { sock.unshift(leftover); } catch {} }
    const tlsSock = tls.connect({ socket: sock, servername: u.hostname }, () => {
      const https = require('https');
      const req = https.request({ createConnection: () => tlsSock, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers, timeout: 7000 }, (res) => { done = true; onRes(res); });
      req.on('error', fail);
      req.on('timeout', () => req.destroy(new Error('timeout'))); // no timeout handler = a mid-body stall hangs forever
      req.end();
    });
    tlsSock.on('error', fail);
  };
  sock.on('data', onData);
}

// pull the VERSION constant out of a fetched statusline.js
function parseRemoteVersion(js) { const m = /const VERSION\s*=\s*'(\d+\.\d+\.\d+)'/.exec(js || ''); return m ? m[1] : null; } // strict x.y.z: a 4-part or suffixed value -> null (the loud "no VERSION marker" refusal)
// pull the newest released section (heading + bullets) out of a fetched CHANGELOG.md
function parseChangelogTop(md) {
  if (!md) return '';
  const lines = md.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) { if (/^##\s+\[?\d+\.\d+\.\d+/.test(lines[i])) { start = i; break; } }
  if (start < 0) return '';
  const out = [lines[start].replace(/^##\s+/, '').trim()];
  for (let i = start + 1; i < lines.length && out.length < 24; i++) { if (/^##\s+/.test(lines[i])) break; if (lines[i].trim()) out.push(lines[i]); }
  return out.join('\n');
}
// --check-update: fetch the remote version (+ changelog notes) and cache it. Runs both
// as the detached background checker (stdout ignored) and as a manual command.
// the newest release: { version, scriptUrl, changelogUrl } or null (offline, blocked, garbage)
function latestRelease(cb) {
  if (UPDATE_BASE) {
    return fetchText(UPDATE_BASE + '/statusline.js', (err, js) => {
      // a reachable file with no version marker still yields a release, so --update can say WHY it refused
      cb(err || !js ? null : { version: parseRemoteVersion(js), scriptUrl: UPDATE_BASE + '/statusline.js', changelogUrl: UPDATE_BASE + '/CHANGELOG.md' });
    });
  }
  fetchText(RELEASE_REGISTRY_URL, (err, body) => {
    let v = null; try { v = JSON.parse(body).version; } catch {}
    if (err || typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) return cb(null);
    const base = RELEASE_RAW_BASE + '/v' + v;
    cb({ version: v, scriptUrl: base + '/statusline.js', changelogUrl: base + '/CHANGELOG.md' });
  });
}
function runCheckUpdate() {
  latestRelease((rel) => {
    const latest = rel ? rel.version : null;
    const prev = readUpdateInfo() || {};
    const finish = (notes) => {
      writeJsonAtomic(updateCacheFile(), { current: VERSION, latest: latest || prev.latest || null, notes: notes || prev.notes || '', notesFor: notes ? latest : (prev.notesFor || null), seen: prev.seen || null, checkedAt: Date.now(), lastSuccessAt: latest ? Date.now() : (prev.lastSuccessAt || null), source: rel ? rel.scriptUrl : (prev.source || null), autoUpdate: prev.autoUpdate });
      // the background daily check (never a --check-update you typed) applies it when autoUpdate is on
      if (process.env.CCBSL_BG_CHECK && CONFIG.autoUpdate === true && latest && semverGt(latest, VERSION)) return autoApply(latest);
      if (!latest) process.stdout.write('Could not check for updates (you may be offline, blocked, or behind a proxy). Your saved version info is unchanged.\n');
      else if (semverGt(latest, VERSION)) process.stdout.write('A newer version is ready: v' + latest + ' (you have v' + VERSION + ').\n' + (installKind() === 'mod' ? 'To get it, run:  ' + MOD_UPDATE_CMD + '\n' : isNpmInstall() ? 'To get it, run:  ' + pkgUpdateCmd() + '\n' : 'To get it, run:  node "' + __filename + '" --update\n'));
      else process.stdout.write('You are on the latest version (v' + VERSION + ').\n');
      process.exit(0);
    };
    if (latest && semverGt(latest, VERSION)) fetchText(rel.changelogUrl, (e2, md) => finish(parseChangelogTop(md)));
    else finish('');
  });
}
// only treat __dirname as a git clone to `git pull` when it's genuinely OUR repo:
// the script is a tracked file AND a remote points at this project. Otherwise a bare
// .git (a dotfiles repo, a parent-dir clone) would get pulled — data loss / wrong repo.
function isOurGitClone() {
  const { execFileSync } = require('child_process');
  const g = (args) => execFileSync('git', ['-C', __dirname].concat(args), { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    g(['rev-parse', '--is-inside-work-tree']);
    g(['ls-files', '--error-unmatch', path.basename(__filename)]);         // our script is version-controlled here
    return /[\/:](ccrig|claude-code-(better-)?status-line)(\.git)?(\s|$)/m.test(g(['remote', '-v'])); // remote is THIS project (path-segment anchored, not a bare substring)
  } catch { return false; }
}
// --update: pull the newest version. our git clone -> git pull; standalone copy -> download,
// validate (node --check + shape), back up, atomic swap, then print what changed.
// an npm-installed copy lives under node_modules; its updates are npm's job, not ours
function isNpmInstall() { return /[\\/]node_modules[\\/]/.test(__dirname); }
// The Claude Code mod runs this file out of its plugin directory (CCRIG_HOST=mod), usually the plugin
// cache, which /plugin replaces on every update: never self-update or wire settings.json from there.
function isModCopy() { return MOD_HOST || /[\\/]plugins[\\/]cache[\\/]/.test(__dirname); }
function installKind() { return isModCopy() ? 'mod' : isNpmInstall() ? 'npm' : 'standalone'; }
const MOD_UPDATE_CMD = '/plugin update ccrig@ccrig';
const MOD_UNINSTALL_NOTE = 'The CCRig mod is a Claude Code plugin; remove it with:  /plugin uninstall ccrig@ccrig\n';
const MOD_REFUSAL = "This copy is the Claude Code mod's bundled statusline.js. /plugin replaces it on every update, so it is never self-updated or wired into settings.json.";
// The mod writes ~/.ccrig/mod.json on its renders, so the CLI (doctor, init, uninstall) knows a mod is
// active without reading Claude Code's plugin registry. Fresh = seen in the last 7 days.
function modMarkerPath() { return path.join(homeDirSafe(), '.ccrig', 'mod.json'); }
function modMarker() { try { const m = parseJsonText(fs.readFileSync(modMarkerPath(), 'utf8')); return isPlainObject(m) ? m : null; } catch { return null; } }
function modFresh(m) { return !!m && typeof m.at === 'number' && Date.now() - m.at < 7 * 86400 * 1000; }
function writeModMarker(input) {
  const file = modMarkerPath();
  try { if (Date.now() - fs.statSync(file).mtimeMs < 60000) return; } catch {}
  writeJsonAtomic(file, {
    v: VERSION, root: __dirname, claude: CFG, at: Date.now(),
    session_id: typeof input.session_id === 'string' ? input.session_id : '',
    interactive: process.env.CCRIG_INTERACTIVE === '1', pure: process.env.CCRIG_PURE === '1',
    profile: profileLabelOf(path.basename(CFG)),
  });
}
function ageText(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  if (m < 48 * 60) return Math.round(m / 60) + 'h ago';
  return Math.round(m / 1440) + ' days ago';
}
function runUpdate() {
  const force = argv.includes('--force');
  if (installKind() === 'mod') {
    process.stdout.write(MOD_REFUSAL + '\nUpdate the mod with:  ' + MOD_UPDATE_CMD + '\n');
    process.exit(1);
  }
  if (isNpmInstall()) {
    process.stdout.write('installed with a package manager; update with:  ' + pkgUpdateCmd() + '\n(the built-in --update download path is for the standalone / curl install.)\n');
    process.exit(0);
  }
  if (isOurGitClone()) {
    // the pinned-key signature gate only applies to the download path; git integrity here
    // rests on the remote + transport, so be honest that the key is not enforced on a pull.
    if (updatePubkey()) process.stdout.write('note: updatePubkey is set but this is a git clone. `git pull` integrity rests on your git remote, not the .sig signature. For signature-enforced updates, install as a standalone copy.\n');
    try {
      const { execFileSync } = require('child_process');
      const out = execFileSync('git', ['-C', __dirname, 'pull', '--ff-only'], { encoding: 'utf8', timeout: 60000 });
      process.stdout.write(out.trim() + '\nPulled the latest into ' + __dirname + '. Restart Claude Code if hooks changed.\n');
      process.exit(0);
    } catch (e) { process.stdout.write('git pull failed: ' + ((e.stderr || e.message || e) + '').trim() + '\nResolve it by hand in ' + __dirname + '\n'); process.exit(1); }
  }
  latestRelease((rel) => {
    if (!rel) { process.stdout.write('Could not find the latest release (you may be offline, blocked, or behind a proxy). Your file was left unchanged.\n'); process.exit(1); }
    fetchText(rel.scriptUrl, (err, js) => {
      if (err || !js) { process.stdout.write('The download did not finish: ' + (err ? err.message : 'empty response') + '\nYour file was left unchanged.\n'); process.exit(1); }
      const latest = parseRemoteVersion(js);
      if (latest && latest !== rel.version) { process.stdout.write('Update skipped: the downloaded file says v' + latest + ' but the release is v' + rel.version + '. Your file was left unchanged.\n'); process.exit(1); }
      // trust gates before we ever overwrite: it must parse as our script and be a sane size
      if (!latest) { process.stdout.write('Update skipped: the downloaded file has no version marker, so it is not the real script (it may be a proxy error page). Your file was left unchanged.\n'); process.exit(1); }
      if (js.length < 10000 || !/ccrig|claude-code-better-status-line/.test(js)) { process.stdout.write('Update skipped: the downloaded file does not look like statusline.js, so it was left alone. Your file was left unchanged.\n'); process.exit(1); }
      if (latest === VERSION && !force) { process.stdout.write('You are already on v' + VERSION + ', so there is nothing to apply. To reinstall this same version and repair a changed copy, run --update --force.\n'); process.exit(0); }
      if (!semverGt(latest, VERSION) && !force) { process.stdout.write('The available version (v' + latest + ') is not newer than yours (v' + VERSION + '), so nothing was applied. To install it anyway, run --update --force.\n'); process.exit(0); }
      // keep a .js extension so `node --check` parses it as CommonJS (top-level return is legal there)
      const tmp = __filename + '.download-' + process.pid + '.js';
      try {
        const { execFileSync } = require('child_process');
        fs.writeFileSync(tmp, js);
        execFileSync(process.execPath, ['--check', tmp], { stdio: 'ignore', timeout: 20000 }); // syntax-validate (no shell: install path is never interpolated)
        // it must also RUN: a file cut between two statements parses fine but renders nothing
        execFileSync(process.execPath, [tmp, '--selftest'], { stdio: 'ignore', timeout: 30000, env: Object.assign({}, process.env, { CCBSL_NO_ACT: '1' }) });
        try { fs.chmodSync(tmp, fs.statSync(__filename).mode & 0o7777); } catch {} // keep a chmod +x copy runnable
      } catch (e) { try { fs.unlinkSync(tmp); } catch {} process.stdout.write('Update skipped: the downloaded file did not pass its syntax check or self-test (' + (e.message || e) + '). Your file was left unchanged.\n'); process.exit(1); }
      // supply-chain gate: if a signing key is pinned, the download must carry a valid signature
      verifyUpdate(js, rel.scriptUrl, (verr, method) => {
        if (verr) { try { fs.unlinkSync(tmp); } catch {} process.stdout.write('Update skipped: ' + verr.message + '\nYour file was left unchanged.\n'); process.exit(1); }
        const bak = __filename + '.bak-v' + VERSION;
        try { fs.copyFileSync(__filename, bak); fs.renameSync(tmp, __filename); } // backup, then atomic same-dir swap
        catch (e) { try { fs.unlinkSync(tmp); } catch {} process.stdout.write('update failed while writing (' + (e.message || e) + '); your file is unchanged (backup at ' + bak + ').\n'); process.exit(1); }
        // prune old backups: keep the two most recent .bak-v* only
        try {
          const dir = path.dirname(__filename), pre = path.basename(__filename) + '.bak-v';
          const baks = fs.readdirSync(dir).filter((f) => f.startsWith(pre)).map((f) => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m);
          for (const old of baks.slice(2)) { try { fs.unlinkSync(path.join(dir, old.f)); } catch {} }
        } catch {}
        fetchText(rel.changelogUrl, (e2, md) => {
          const notes = parseChangelogTop(md);
          writeJsonAtomic(updateCacheFile(), { current: latest, latest, notes, notesFor: latest, seen: latest, checkedAt: Date.now(), source: rel.scriptUrl });
          process.stdout.write('Updated v' + VERSION + ' to v' + latest + '.  (Verified with ' + method + '; a backup is at ' + bak + '.)\n');
          // a new version can add hooks or slash commands: re-wire every profile that already runs this file,
          // with the NEW file, bar-level only (a guardian stays exactly as the user left it)
          let rewired = 0;
          for (const dir of detectProfiles()) {
            const raw = readSettingsRaw(dir);
            if (raw.state !== 'ok' || !isPlainObject(raw.value.statusLine) || !isOurCmd(raw.value.statusLine.command)) continue;
            const r = require('child_process').spawnSync(process.execPath, [__filename, '--install', '--no-guardian', '--this-profile'], { stdio: 'ignore', timeout: 30000, env: Object.assign({}, process.env, { CLAUDE_CONFIG_DIR: dir, CCBSL_REFRESH: '1' }) });
            if (r.status === 0) rewired++;
          }
          if (rewired) process.stdout.write('Refreshed the hooks and slash commands in ' + rewired + ' ' + plural(rewired, 'profile') + '.\n');
          if (notes) process.stdout.write('\nWhat changed:\n' + notes + '\n');
          process.stdout.write('\nRestart Claude Code once so any updated hooks load.\n');
          process.exit(0);
        });
      });
    });
  });
}
// autoUpdate: apply a newer release from the background daily check. Records the outcome in the update
// cache (and --doctor shows it) instead of printing, since nobody is watching this detached process.
function autoApply(v) {
  const note = (error) => { const info = readUpdateInfo() || {}; writeJsonAtomic(updateCacheFile(), Object.assign(info, { autoUpdate: { to: v, at: Date.now(), error: error || null } })); };
  if (installKind() === 'mod') { note('mod install: update through /plugin'); process.exit(0); }
  if (isNpmInstall()) { note(npmSelfUpdate(v)); process.exit(0); }
  if (isOurGitClone()) { note('a git clone updates with git pull, not automatically'); process.exit(0); }
  note(null);
  runUpdate(); // the standalone swap: validated, backed up, atomic; it exits when done
}
// An npm install updates with the npm that ships beside this node, into the SAME global prefix this copy
// lives in (nvm, Homebrew and a custom prefix each have their own). Only when this user can write there:
// never sudo, never a prompt. pnpm, yarn and bun globals are left to their own tool. Returns an error or null.
function npmSelfUpdate(v) {
  const parent = path.dirname(__dirname); // .../node_modules
  if (path.basename(parent) !== 'node_modules' || /[\\/](pnpm|\.bun|yarn)[\\/]/i.test(__dirname)) return 'not a plain npm global install; update it with the tool that installed it';
  let prefix = path.dirname(parent);
  if (path.basename(prefix) === 'lib') prefix = path.dirname(prefix); // POSIX <prefix>/lib/node_modules; Windows <prefix>/node_modules
  const bin = path.dirname(process.execPath);
  const npmCli = [path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    .find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!npmCli) return 'npm was not found next to ' + process.execPath;
  try { fs.accessSync(parent, fs.constants.W_OK); } catch { return parent + ' is not writable by you (installed with sudo?); run npm install -g ccrig@latest yourself'; }
  try {
    require('child_process').execFileSync(process.execPath, [npmCli, 'install', '-g', '--prefix', prefix, '--no-fund', '--no-audit', '--loglevel=error', 'ccrig@' + v], { stdio: 'ignore', timeout: 300000, windowsHide: true });
    return null;
  } catch (e) { return 'npm install failed: ' + (e.message || e); }
}
function updatePubkey() { return (typeof CONFIG.updatePubkey === 'string' && CONFIG.updatePubkey.trim()) || UPDATE_PUBKEY || ''; }
// verify a downloaded update: if a public key is pinned, require a matching Ed25519
// signature (statusline.js.sig, base64) using zero-dep node:crypto. Else TLS-only.
function verifyUpdate(js, scriptUrl, cb) {
  const pk = updatePubkey();
  if (!pk) return cb(null, 'HTTPS/TLS + validation (unsigned; pin updatePubkey to require signatures)');
  fetchText(scriptUrl + '.sig', (err, sigB64) => {
    if (err || !sigB64) return cb(new Error('a signing key is pinned but no valid statusline.js.sig was found'));
    try {
      const ok = require('crypto').verify(null, Buffer.from(js, 'utf8'), pk, Buffer.from(sigB64.trim(), 'base64'));
      return ok ? cb(null, 'Ed25519 signature verified') : cb(new Error('the signature did NOT verify against the pinned key'));
    } catch (e) { return cb(new Error('signature check failed: ' + (e.message || e))); }
  });
}
// --whatsnew: print the newest changelog section for the INSTALLED version
function runWhatsnew() {
  let md = ''; try { md = fs.readFileSync(path.join(__dirname, 'CHANGELOG.md'), 'utf8'); } catch {}
  const info = readUpdateInfo() || {};
  // cached notes describe whatever version they were fetched for: only show them for THIS version
  const notes = parseChangelogTop(md) || (info.notesFor === VERSION ? info.notes : '') || '';
  process.stdout.write('CCRig v' + VERSION + '\n\n' + (notes || '(no CHANGELOG.md next to the script)') + '\n');
  process.exit(0);
}

// --dismiss-update: silence the ⬆ badge for the currently-cached version (it returns for the next one).
// The only other writer of `seen` is a successful --update; this lets a user skip a version they don't want.
function runDismissUpdate() {
  const info = readUpdateInfo();
  if (!info || !info.latest || !semverGt(info.latest, VERSION)) { process.stdout.write('nothing to dismiss (no newer version is cached).\n'); process.exit(0); }
  writeJsonAtomic(updateCacheFile(), Object.assign({}, info, { seen: info.latest }));
  process.stdout.write('dismissed the update badge for v' + info.latest + ' (it returns when a newer version appears).\n');
  process.exit(0);
}

// Since Claude Code 2.1.336, context_window.used_percentage is a share of the auto-compact window, not of
// context_window_size. When a render sees both the percentage and total_input_tokens, the window they imply is
// tokens * 100 / percentage. Under 10% the rounded percentage is too coarse to tell it, so nothing is learned.
function effectiveWindow(input) {
  const cw = input && input.context_window;
  if (!cw) return null;
  const pct = cw.used_percentage, tok = cw.total_input_tokens, full = Number(cw.context_window_size);
  if (typeof pct !== 'number' || typeof tok !== 'number' || !(pct >= 10) || !(tok > 0)) return null;
  const w = Math.round((tok * 100) / pct);
  return Number.isFinite(w) && w > 0 && (!(full > 0) || w <= full * 1.05) ? w : null;
}
// the window the last sample of this session recorded (the burn-rate samples are read once per render anyway)
function rememberedWindow(sid) {
  if (!sid || !SID_RE.test(sid)) return null;
  const ls = sampleLines(sid);
  for (let i = ls.length - 1; i >= 0; i--) { try { const o = JSON.parse(ls[i]); if (o && Number(o.cw) > 0) return Number(o.cw); } catch {} }
  return null;
}

// context %: prefer Claude Code's own number, fall back to the transcript tail
function contextPct(input) {
  const cw = input.context_window;
  if (cw && typeof cw.used_percentage === 'number') return Math.min(100, Math.max(0, Math.round(cw.used_percentage)));
  const tp = input.transcript_path;
  if (!tp) return null;
  try {
    const fd = fs.openSync(tp, 'r');
    const size = fs.fstatSync(fd).size;
    const span = Math.min(size, 262144);
    const buf = Buffer.alloc(span);
    fs.readSync(fd, buf, 0, span, size - span);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      let o; try { o = JSON.parse(lines[i]); } catch { continue; }
      // a compaction empties the context: any reply above this line describes the size from before it, and
      // nothing after it has usage yet, so show no number (as in a new session) until the next reply
      if (o && (o.subtype === 'compact_boundary' || o.isCompactSummary === true)) return null;
      const u = o && o.message && o.message.usage;
      if (u && (u.input_tokens != null || u.cache_read_input_tokens != null)) {
        const used = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        // the session's own window size (Claude Code sends it); the settings default says nothing about THIS session
        const size = cw && Number(cw.context_window_size);
        const full = size > 0 ? size : /\[1m\]/i.test((input.model && input.model.id) || '') ? 1000000 : 200000;
        // the share Claude Code shows is of its auto-compact window: use the one it last reported for this session
        const eff = rememberedWindow(input.session_id);
        const limit = eff && eff <= full * 1.05 ? eff : full;
        return Math.min(100, Math.round((used / limit) * 100));
      }
    }
  } catch {}
  return null;
}

// live effort: stdin.effort.level (object) → fall back to settings
function effortLevel(input) {
  const e = input.effort;
  if (e && typeof e === 'object' && e.level) return String(e.level);
  if (typeof e === 'string' && e) return e;
  // a current Claude Code omits effort when the model has none; only an old one (no version) needs the fallback
  return input.version ? '' : (settingsVal('effortLevel') || '');
}

// caveman plugin badge: preserved so this composes with existing tooling
function cavemanBadge() {
  const flag = path.join(CFG, '.caveman-active');
  try { if (fs.lstatSync(flag).isSymbolicLink()) return ''; } catch { return ''; }
  let mode = readFileSafe(flag).slice(0, 64).replace(/[\r\n]/g, '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const ok = ['off', 'lite', 'full', 'ultra', 'wenyan-lite', 'wenyan', 'wenyan-full', 'wenyan-ultra', 'commit', 'review', 'compress'];
  if (!ok.includes(mode) || mode === 'off') return '';
  // refined: lowercase and dim like every other label on the bar; classic keeps the bracketed caps
  let badge = isRefined() ? (mode === 'full' ? 'caveman' : 'caveman:' + mode) : (mode === 'full') ? '[CAVEMAN]' : `[CAVEMAN:${mode.toUpperCase()}]`;
  const sfile = path.join(CFG, '.caveman-statusline-suffix');
  try {
    if (fs.existsSync(sfile) && !fs.lstatSync(sfile).isSymbolicLink()) {
      const sfx = cleanLabel(readFileSafe(sfile).slice(0, 64), 64);
      if (sfx) badge += ' ' + sfx;
    }
  } catch {}
  return c(isRefined() ? K.dim : K.caveman, badge);
}

// dirs that MATCH the ~/.claude-* profile shape but are OUR OWN state, never profiles.
const NON_PROFILE_DIRS = new Set(['.claude-usage-ledger', '.claude-rig-sessions']);
// Every Claude profile config dir on this machine. A "profile" is an isolated
// CLAUDE_CONFIG_DIR; by convention they live at ~/.claude (default) and ~/.claude-<name>.
// The active CFG is always included (it may be a custom path outside HOME, and it's the
// one the user is explicitly targeting) and created if missing; every other ~/.claude*
// dir is included only if it already exists. This is what lets ONE --install cover a
// heavy user's work + personal profiles instead of silently wiring only the active one.
// a dir that already looks like a Claude profile (a real marker) — not a foreign ~/.claude-* tool dir
function hasClaudeMarker(dir) {
  return fs.existsSync(path.join(dir, 'settings.json')) || fs.existsSync(path.join(dir, '.credentials.json')) || fs.existsSync(path.join(dir, 'projects'));
}
function detectProfiles() {
  const seen = new Set();
  const out = [];
  // one profile spelled two ways (a trailing slash, ./, or on Windows a different case) is still one
  const key = (d) => foldPath(path.resolve(d));
  const add = (d) => { if (d && !seen.has(key(d))) { seen.add(key(d)); out.push(d); } };
  add(CFG); // the explicit target: always, even if it doesn't exist yet
  try {
    for (const e of fs.readdirSync(HOME).sort()) {
      if (NON_PROFILE_DIRS.has(e)) continue;
      if (e === '.claude' || e.startsWith('.claude-')) {
        const p = path.join(HOME, e);
        // require a Claude marker for NON-active dirs, so --install never writes settings.json into a
        // foreign ~/.claude-* tool dir (claude-code-router, claude-flow, backup dirs, ...).
        try { if (key(p) === key(CFG) || (fs.statSync(p).isDirectory() && hasClaudeMarker(p))) add(p); } catch {}
      }
    }
  } catch {}
  return out;
}
// ~/.claude-* dirs that look like a profile by name but lack any marker (skipped by --install);
// surfaced as a note so a real-but-empty profile can still be wired explicitly with --this-profile.
function markerlessClaudeDirs() {
  const out = [];
  try {
    for (const e of fs.readdirSync(HOME).sort()) {
      if (NON_PROFILE_DIRS.has(e) || !(e === '.claude' || e.startsWith('.claude-'))) continue;
      const p = path.join(HOME, e);
      if (p === CFG) continue;
      try { if (fs.statSync(p).isDirectory() && !hasClaudeMarker(p)) out.push(p); } catch {}
    }
  } catch {}
  return out;
}
// a short human label for a profile dir: ~/.claude -> "default", ~/.claude-personal -> "personal"
function profileLabel(dir) { return profileLabelOf(path.basename(dir)); }
// how many Claude profiles exist on this machine (for the auto-hide profile badge). Counting reads the
// whole home dir and stats every ~/.claude* entry, so the render keeps the answer for a minute;
// init and --uninstall drop it so a profile they touch shows up at once.
function profileCountFile() { return path.join(cacheDir(), 'ccsl-profiles-' + strHash(HOME + '\n' + CFG) + '.json'); }
function claudeProfileCount() {
  const f = profileCountFile(), now = Date.now();
  try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (Number.isInteger(c.n) && c.at <= now && now - c.at < 60000) return c.n; } catch {}
  let n = 1;
  try { n = detectProfiles().length; } catch {}
  try { fs.writeFileSync(f, JSON.stringify({ n, at: now }), { mode: 0o600 }); } catch {}
  return n;
}
function forgetProfileCount() {
  try { for (const f of fs.readdirSync(cacheDir())) if (f.startsWith('ccsl-profiles-')) { try { fs.unlinkSync(path.join(cacheDir(), f)); } catch {} } } catch {}
}

// active Claude profile badge: generic for anyone. In 'auto' it stays hidden for
// single-profile users; labels derive from the dir name unless mapped in config.
function profileSeg() {
  const mode = CONFIG.show.profile;
  if (mode === false) return '';
  const base = path.basename(CFG);
  if (mode === 'auto' && base === '.claude' && claudeProfileCount() < 2) return '';
  const label = profileLabelOf(base);
  const col = base === '.claude' ? K.profileDefault : (base === '.claude-personal' ? K.profilePersonal : K.sky);
  return isRefined() ? c(col, '●') + ' ' + c(col, label) : c(col, '👤 ' + label);
}

// billing path: `rate_limits.five_hour`/`seven_day` are sent ONLY to Claude.ai subscribers (Pro, Max, Ultra);
// an API key means pay-per-token. Unknown (e.g. before the first response) → hide.
// Refined: the segment's job is to say when a key is billing you per token, so it shows `api` in the
// plain text color (a key is not a hazard), and `sub` only with "billing": "always" (on every render it
// would just tell a subscriber they are one). Classic keeps both, as it always has.
function billingSeg(input) {
  const rl = input.rate_limits || {};
  const hasSub = (rl.five_hour && typeof rl.five_hour.used_percentage === 'number') ||
                 (rl.seven_day && typeof rl.seven_day.used_percentage === 'number');
  if (!isRefined()) {
    if (hasSub) return c(K.green, '💳 sub');
    return (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) ? c(K.yellow, '💳 api') : '';
  }
  if (hasSub) return CONFIG.show.billing === 'always' ? [lbl('billing ') + 'sub', 'sub'] : '';
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return [lbl('billing ') + 'api', 'api'];
  return '';
}

// git: branch + uncommitted + ahead/behind in ONE call (porcelain v2 + --branch),
// cached briefly so a large repo doesn't re-shell on every render (official pattern).
function strHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
function gitProbe(cwd) {
  let out;
  try {
    out = git(cwd, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch']);
  } catch (e) { return (e && (e.code === 'ETIMEDOUT' || e.signal === 'SIGTERM')) ? { timeout: true } : null; }
  let branch = '', ahead = 0, behind = 0, dirty = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.head ')) branch = line.slice(14).trim();
    else if (line.startsWith('# branch.ab ')) {
      const ab = line.slice(12).trim().split(/\s+/);
      ahead = Math.abs(parseInt(ab[0], 10)) || 0;
      behind = Math.abs(parseInt(ab[1], 10)) || 0;
    } else if (line && !line.startsWith('#')) dirty++;
  }
  if (!branch) return null;
  if (branch === '(detached)') branch = 'detached';
  return { branch, ahead, behind, dirty };
}
function gitCacheFile(cwd) { return path.join(cacheDir(), 'ccsl-git-' + strHash(cwd) + '.json'); }
function gitSeg(cwd) {
  const ttl = CONFIG.gitCacheMs || 0;
  const cacheFile = gitCacheFile(cwd);
  let data;
  if (ttl > 0) {
    try { if (Date.now() - fs.statSync(cacheFile).mtimeMs < ttl) data = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  }
  if (data === undefined) {
    data = gitProbe(cwd);
    // a slow repo timed out: show the last known state (re-stamped, so the next try waits a full ttl)
    // instead of caching "no git" and hiding the segment until the next lucky probe
    if (data && data.timeout) { data = null; try { data = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {} }
    if (ttl > 0) { try { fs.writeFileSync(cacheFile, JSON.stringify(data), { mode: 0o600 }); } catch {} }
  }
  if (!data || !data.branch) return '';
  // a branch name is printed to a terminal: no control bytes, and never wider than the line
  let branch = cleanLabel(String(data.branch), 200);
  const maxB = Math.max(12, getWidth() - 24);
  if (dispWidth(branch) > maxB) branch = padCell(branch, maxB).trimEnd();
  const parts = [c(K.green, branch)];
  if (data.dirty > 0) parts.push(c(K.yellow, '●' + data.dirty));
  if (data.ahead > 0) parts.push(c(K.yellow, '↑' + data.ahead));
  if (data.behind > 0) parts.push(c(K.sky, '↓' + data.behind));
  return isRefined() ? c(K.dim, 'git ') + parts.join(' ') : `\u{1F33F} ${parts.join(' ')}`;
}

// ===========================================================================
// build the ordered segment list from one input object
//   `gitOverride` lets --demo / --config / --selftest inject a git string
// ===========================================================================
function collectItems(input, width, gitOverride) {
  const S = CONFIG.show;
  const R = isRefined();
  const out = {};   // name -> segment string, or an array of variants (widest first)

  out.profile = profileSeg();
  const updateInfo = (CONFIG.updateCheck === false || updateNotifierOff()) ? null : readUpdateInfo(); // read the cache once
  out.update = updateSeg(updateInfo);

  const cwd = (input.workspace && input.workspace.current_dir) || input.cwd || process.cwd();
  const projectDir = (input.workspace && input.workspace.project_dir) || cwd;
  let folder = path.basename(projectDir || cwd);
  // true-ancestor only: cwd must continue with a path separator, so /foo isn't treated as a parent of /foobar
  if (cwd && projectDir && cwd !== projectDir && cwd.startsWith(projectDir) && (cwd[projectDir.length] === '/' || cwd[projectDir.length] === '\\')) folder += cwd.slice(projectDir.length);
  // every string below comes from stdin or the filesystem and is printed to a terminal: a dir name, /rename
  // title or model name holding ESC/OSC or a newline must not reach it (cleanLabel drops C0, DEL and C1)
  folder = cleanLabel(folder, 500) || '/';
  out.folder = R
    ? [cBold(K.folder, truncFolder(folder, width)), cBold(K.folder, truncFolder(folder, Math.min(width, 24)))]
    : `\u{1F4C2} ${c(K.folder, truncFolder(folder, width - 4))}`;

  // String-coerce at the source: a hostile non-string display_name/id (e.g. 123) must not reach .replace()
  let model = String((input.model && input.model.display_name) || (input.model && input.model.id) || 'Claude');
  model = cleanLabel(model.replace(/\s*\(1M context\)/i, ''), 80) || 'Claude';
  const cws = input.context_window && Number(input.context_window.context_window_size);
  const oneM = cws > 0 ? cws >= 1000000 : /\[1m\]/i.test((input.model && input.model.id) || '');
  out.model = R
    ? [c(K.model, model) + (oneM ? c(K.dim, ' 1M') : ''), c(K.model, model)]
    : `${c(K.dim, '★')} ${c(K.model, model)}${oneM ? c(K.dim, ' [1m]') : ''}`;
  // CCRIG_PURE: the mod draws the bar while a wired status line already owns the side effects.
  // A mod-host render is live only with CCRIG_INTERACTIVE=1: a claude -p or SDK session (the
  // guardian's own --resume -p relaunch included) must never checkpoint, ping or arm a watcher.
  const live = gitOverride === undefined && process.env.CCRIG_PURE !== '1' && (!MOD_HOST || process.env.CCRIG_INTERACTIVE === '1');
  out.downgrade = downgradeSeg(input, live);

  const effort = cleanLabel(effortLevel(input), 16);
  out.effort = !effort ? '' : R ? [c(K.dim, 'effort ') + c(K.effort, effort), c(K.effort, effort)] : c(K.effort, '⚡' + effort);

  const flags = [];
  if (input.fast_mode) flags.push(c(K.flag, 'fast'));
  // thinking off is a choice the user made, not a caution: dim in refined
  if (input.thinking && input.thinking.enabled === false) flags.push(c(R ? K.dim : K.yellow, 'no-think'));
  out.flags = flags.join(' ');

  const ctx = contextPct(input);
  if (ctx == null) out.context = '';
  else if (R) {
    const t = CONFIG.thresholds.context, col = levelColor(ctx, t);
    const P = ctx >= t.yellow ? c(col, pctText(ctx)) : pctText(ctx);
    out.context = [`${lbl('ctx')} ${meter(ctx, 10, col)} ${P}`, `${lbl('ctx')} ${meter(ctx, 6, col)} ${P}`, `${lbl('ctx')} ${P}`];
  } else out.context = `${c(K.dim, 'ctx')} ${bar(ctx, 10, CONFIG.thresholds.context)} ${c(K.dim, ctx + '%')}`;

  out.cache = cacheSeg(input, width);
  out.git = gitOverride != null ? gitOverride : gitSeg(cwd);
  const agentInfo = DEMO_AGENTS ? { size: 0, list: [] } : agentScan(input.transcript_path); // one scan per render
  out.agents = agentsSeg(agentInfo.list);
  out.caveman = cavemanBadge();
  out.billing = billingSeg(input);

  const rl = input.rate_limits || {};
  const pctOf = (o) => (o ? normPct(o.used_percentage) : null);
  const resetOf = (o) => (o ? normEpoch(o.resets_at) : null);
  const sPct = pctOf(rl.five_hour), wPct = pctOf(rl.seven_day);
  const sReset = resetOf(rl.five_hour), wReset = resetOf(rl.seven_day);
  const fableInfo = DEMO_FABLE || (fableOn() ? readFableInfo() : null); // the background check's cache, read once
  const { pct: fPct, reset: fReset } = fableWindow(fableInfo);
  const { pct: xPct, reset: xReset, usd: xUsd } = spendWindow(rl.spend_limit);
  // side effects only on the LIVE render (Claude Code's stdin), never in --demo / --config / --selftest
  if (live) {
    maybeCheckUpdate(updateInfo);                  // once/day background version check (never blocks)
    maybeFetchFable(fableInfo);                    // opt-in: Fable's weekly window, in the background
    writeBoard(input, sPct, sReset, wPct, wReset, ctx, agentInfo.list.length, agentInfo.size); // attention board (opt-in)
    if (sPct != null || wPct != null) {
      recordSample(input.session_id, sPct, wPct, sReset, wReset, effectiveWindow(input)); // Feature 3: the burn-rate history (+ resets, for StopFailure)
      writeLedger(input, sPct, sReset, wPct, wReset); // Feature 4: publish this profile's usage
    }
  }
  // the window the guardian checkpoints in the warn band (session first), named on its meter; at critical
  // the alert line says it instead
  const tu = CONFIG.thresholds.usage, warnAt = warnAtOf(tu), critAt = tu.critical != null ? tu.critical : 98;
  const inBand = (p, r) => p != null && p >= Math.min(warnAt, critAt) && windowActive(r);
  const anyCrit = (inBand(sPct, sReset) && sPct >= critAt) || (inBand(wPct, wReset) && wPct >= critAt);
  const saves = cfgAutopilot() !== 'off' && typeof input.session_id === 'string' && SID_RE.test(input.session_id);
  const savedWin = saves && !anyCrit ? (inBand(sPct, sReset) ? 'session' : inBand(wPct, wReset) ? 'weekly' : '') : '';
  // a window whose reset already passed has refreshed; its last number is stale, so it never alarms
  const useSeg = (label, pct, reset, extra) => (pct == null ? '' : R ? usageVariants(label, pct, reset, savedWin === label, extra)
    : (reset != null && !windowActive(reset)) ? c(K.dim, label + ' ↺now') : usageSeg(label, pct, reset, extra));
  out.session = useSeg('session', sPct, sReset);
  out.weekly = useSeg('weekly', wPct, wReset);
  out.fable = useSeg('fable', fPct, fReset);
  out.spend = useSeg('spend', xPct, xReset, xUsd);
  // first run on a plan: Claude Code sends usage only with a reply, so a fresh bar has no meters. Say so,
  // rather than look broken, until the first reply (or a few KB of transcript) arrives.
  if (R && sPct == null && wPct == null && xPct == null && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    let small = true;
    try { small = !input.transcript_path || fs.statSync(input.transcript_path).size < 4096; } catch {}
    if (small) out.session = [lbl('plan usage appears after the first reply'), lbl('usage after 1st reply')];
  }
  out.forecast = forecastSeg(input.session_id, sPct, sReset, wPct, wReset);
  out.resumeHint = resumeHintSeg(input, sPct, wPct, sReset, wReset, live);

  const cost = input.cost;
  if (cost && typeof cost.total_cost_usd === 'number' && Number.isFinite(cost.total_cost_usd)) {
    const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
    let s = c(K.dim, '$' + cost.total_cost_usd.toFixed(2));
    if (n(cost.total_lines_added) || n(cost.total_lines_removed)) {
      s += ' ' + c(K.green, '+' + n(cost.total_lines_added)) + c(K.dim, '/') + c(K.red, '-' + n(cost.total_lines_removed));
    }
    out.cost = s;
  } else out.cost = '';

  const name = typeof input.session_name === 'string' ? cleanLabel(input.session_name, 200) : '';
  out.sessionName = name ? c(K.dim, dispWidth(name) > 28 ? padCell(name, 28).trimEnd() : name) : '';

  // how close the nearest ACTIVE window is to its limit: tints the refined rule line
  const hot = Math.max(...[[sPct, sReset], [wPct, wReset], [fPct, fReset], [xPct, xReset]].map(([p, r]) => (p != null && windowActive(r) ? p : 0)));
  const level = hot >= critAt ? 'critical' : hot >= warnAt ? 'warn' : 'ok';

  const order = Array.isArray(CONFIG.order) ? CONFIG.order : DEFAULT_ORDER;
  const mode = CONFIG.mode || 'normal';
  // refined minimal keeps the plan budget (the reason to install) and drops its bars instead: every
  // segment at its smallest form, so it is "5h 63% · 7d 21%", not no usage at all
  const keep = mode === 'minimal' && R ? MINIMAL_KEEP.concat(['session', 'weekly', 'fable', 'spend']) : MINIMAL_KEEP;
  const items = order.filter((n) => {
    if (!out[n] || (Array.isArray(out[n]) && !out[n].length)) return false; // no content -> never show
    if (mode === 'minimal') return keep.includes(n);         // quiet: essentials only (+ the ⚠ hint)
    if (mode === 'expanded') return true;                    // everything with content, incl. cost + name
    return S[n];                                             // normal: honor the per-segment show flags
  }).map((n) => {
    const v = Array.isArray(out[n]) ? out[n] : [out[n]];
    // the limit alert keeps every form: it is the one line minimal must never cut down to a bare head
    return { name: n, v: mode === 'minimal' && R && groupOf(n) !== 'alert' ? [v[v.length - 1]] : v };
  });
  return { items, level, stats: { folder, model, ctx, sPct, wPct, sReset, wReset, fPct, fReset, xPct, xReset } };
}
// the segments as plain strings (each at its widest), for the mod and the tests
function collectSegments(input, width, gitOverride) {
  return collectItems(input, width, gitOverride).items.map((it) => it.v[0]);
}

function isCollapsed() { return CONFIG.collapsed === true; }
// The collapsed section: ONE line, the numbers that matter at a glance, most important kept last to go.
// A window at warn keeps its ▲; at critical the limit alert still gets a line of its own, because the
// guardian's warning is the one thing folding the bar must never hide.
function collapsedSummary(r, width, withFill) {
  const { items, level, stats } = r;
  const t = CONFIG.thresholds.usage, warnAt = warnAtOf(t);
  const pct = (label, p, reset) => {
    if (p == null) return null;
    if (reset != null && !windowActive(reset)) return lbl(label + ' ↺');
    return p >= warnAt ? cBold(K.red, warnGlyph() + ' ' + label + ' ' + pctText(p)) : lbl(label + ' ') + pctText(p);
  };
  // lowest priority first: dropped first when the line is too narrow
  const parts = [
    cBold(K.folder, stats.folder),
    c(K.model, stats.model),
    stats.ctx != null ? lbl('ctx ') + (stats.ctx >= CONFIG.thresholds.context.yellow ? c(K.red, pctText(stats.ctx)) : pctText(stats.ctx)) : null,
    pct('5h', stats.sPct, stats.sReset),
    pct('7d', stats.wPct, stats.wReset),
    pct('fable', stats.fPct, stats.fReset),
    pct('spend', stats.xPct, stats.xReset),
  ].filter(Boolean);
  const ruleCol = levelTint(level, K.rule);
  const head = isRefined() ? c(K.dim, '▸ ccrig') : c(K.dim, '▸');
  const join = (ps) => head + (ps.length ? '  ' + ps.join(c(K.dim, ' · ')) : '');
  let keep = parts.slice();
  while (keep.length > 1 && dispWidth(join(keep)) > width) keep.shift();
  let line = truncAnsi(join(keep), width);
  if (withFill && isRefined() && CONFIG.rule !== false) {
    const room = width - dispWidth(line) - 1;
    if (room >= 2) line += ' ' + c(ruleCol, fillCells('─', room));
  }
  const out = [line];
  if (level === 'critical') {
    const alert = items.find((it) => it.name === 'resumeHint');
    if (alert) out.push(alert.v.find((v) => dispWidth(v) <= width) || truncAnsi(alert.v[alert.v.length - 1], width));
  }
  return out;
}
// classic look: each segment at its widest form that fits the line, else its last form cut with '…'
// (the rule refined follows), so Claude Code never cuts the limit alert's `claude --resume` with its own ellipsis
function classicSegs(items, width) {
  return items.map((it) => it.v.find((v) => dispWidth(v) <= width) || truncAnsi(it.v[it.v.length - 1], width));
}
function render(input, width, gitOverride) {
  const r = collectItems(input, width, gitOverride);
  if (isCollapsed()) return glyphsOut(collapsedSummary(r, width, true).join('\n'));
  const { items, level } = r;
  if (!isRefined()) return wrapSegments(classicSegs(items, width), width);
  // the rule sets the bar apart from the transcript above it (and tints as a limit nears); its
  // "▾ ccrig" marks the section as one you can fold (ccrig collapse, or /ccrig:toggle in a session).
  // With the rule off, a tinted ▾ at the start of the first line keeps both cues.
  const rule = CONFIG.rule !== false;
  const lines = layoutItems(items, width, rule ? 0 : dispWidth(foldMark(level)));
  if (!lines.length) return '';
  if (rule) lines.unshift(ruleLine(width, level));
  else lines[0] = foldMark(level) + lines[0];
  return glyphsOut(lines.join('\n'));
}

// representative sample input for --demo / --config preview
function demoInput() {
  const now = Math.floor(Date.now() / 1000);
  return {
    session_id: 'ccbsl-demo',
    workspace: { current_dir: '/Users/you/Desktop/my-project', project_dir: '/Users/you/Desktop/my-project' },
    model: { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5 (1M context)' },
    effort: { level: 'high' },
    context_window: { used_percentage: 42 },
    fast_mode: true, thinking: { enabled: false },
    session_name: 'Refactor the billing service',
    cost: { total_cost_usd: 2.17, total_lines_added: 214, total_lines_removed: 38 },
    rate_limits: {
      five_hour: { used_percentage: 63, resets_at: now + 2 * 3600 },
      seven_day: { used_percentage: 93, resets_at: now + 5 * 86400 }, // crosses warn(90): demos the ⚠ + resumeHint
    },
  };
}
const DEMO_GIT = () => (isRefined() ? c(K.dim, 'git ') : '\u{1F33F} ') + `${c(K.green, 'main')} ${c(K.yellow, '●3')} ${c(K.yellow, '↑1')}`;

// ===========================================================================
// CLI modes (manual only: Claude Code passes JSON on stdin with no args)
// ===========================================================================
const argv = process.argv.slice(2);

// When required as a module (unit tests), export the pure helpers and DON'T run the CLI
// or touch stdin. Direct execution (`node statusline.js`) runs normally below.
if (require.main !== module) {
  module.exports = {
    parseFableUsage, fableWindow, spendWindow, toEpochSec, maskReport, reportSampleLine,
    semverGt, modelTier, prettyModelId, modelIsLower, parseRemoteVersion, parseChangelogTop, inflightAgents,
    computeInflightAgents, latestTodos, latestUserText, dispWidth, glyphWidth, deepMerge,
    truncFolder, fmtReset, resumePromptFromCheckpoint, wrapSegments, bar,
    fetchText, httpGetText, VERSION,
    DEFAULTS, DEFAULT_ORDER, MODES, helpText, watcherCmdMatches, notifySpec, maybeCheckUpdate,
    cleanLabel, padCell, sessionLabel, lampSupersedes, lampFor, lampPings, winLaunch, parseJsonText, profileLabelOf,
    NOTIFY_MATCHER, isUsageLimitFailure, burnSlope, parseResetText, limitFromFailure, resumeShell, resumeCmdLine, ambiguousMode, localeHour24, localeDateParts, timeLocale, fmtDayMonth, humanText,
    _setAmbiguous: (m) => { AMBIG_WIDE = m === 'wide'; },
  };
  return;
}

// Subcommand aliases: `ccrig init` behaves like `ccrig --install`, and a few other verbs map to
// their flag, so the modern `ccrig <command>` form works alongside the `--flag` form.
const SUBCOMMANDS = {
  init: '--install', install: '--install', uninstall: '--uninstall', doctor: '--doctor',
  update: '--update', preview: '--demo', demo: '--demo', sessions: '--sessions',
  board: '--board', config: '--config', help: '--help', version: '--version',
  status: '--status', disarm: '--disarm', purge: '--purge', options: '--options', whatsnew: '--whatsnew',
  mode: '--mode', autopilot: '--autopilot', 'keep-working': '--keep-working', 'check-update': '--check-update',
  selftest: '--selftest', name: '--name', 'fetch-fable': '--fetch-fable',
  collapse: '--collapse', expand: '--expand', toggle: '--toggle',
};
if (argv[0] && !argv[0].startsWith('-')) {
  if (!Object.prototype.hasOwnProperty.call(SUBCOMMANDS, argv[0])) { process.stdout.write('unknown command: ' + argv[0] + '\nRun  ccrig --help  for the list.\n'); process.exit(1); }
  argv[0] = SUBCOMMANDS[argv[0]];
}
// validate every flag BEFORE any mode runs: a typo in a modifier (--this-profle, --no-gaurdian) must stop
// the command, not silently widen it to every profile or wire the guardian. (Claude Code passes no args.)
if (argv.some((a) => a.startsWith('--'))) {
  const KNOWN = new Set(['--install', '--install-guardian', '--no-guardian', '--uninstall', '--uninstall-guardian', '--doctor', '--mode', '--autopilot', '--keep-working', '--board', '--sessions', '--status', '--disarm', '--purge', '--update', '--check-update', '--whatsnew', '--dismiss-update', '--options', '--config', '--demo', '--selftest', '--version', '--help', '--cols', '--this-profile', '--auto', '--force', '--hook', '--watch', '--name', '--collapse', '--expand', '--toggle', '--fetch-fable', '--report', '--mod-look', '--mod-config']);
  const unknown = argv.find((a) => a.startsWith('--') && !KNOWN.has(a));
  if (unknown) { process.stdout.write('unknown flag: ' + unknown + '\nRun  ccrig --help  for the flag list.\n'); process.exit(1); }
  if (argv.includes('--auto') && !argv.includes('--install-guardian')) { process.stdout.write('--auto goes with --install-guardian (ccrig --install-guardian --auto).\n'); process.exit(1); }
  if (argv.includes('--report') && !argv.includes('--doctor')) { process.stdout.write('--report goes with --doctor (ccrig doctor --report).\n'); process.exit(1); }
}

function helpText() {
  return [
    'CCRig v' + VERSION,
    'Claude Code runs this for you automatically. You can also run these by hand',
    '(as `ccrig <command>`, for example `ccrig init`, or by the flag names below):',
    '  --install            wire the bar + guardian to this file, for ALL your profiles (backs up settings.json first)',
    '  --no-guardian        with --install: install the status line only, no guardian hooks',
    '  --install-guardian   (re)wire the guardian + turn on keep-working; add --auto for hands-free resume',
    '  --auto               with --install-guardian: hands-free relaunch (autopilot resume)',
    '  --uninstall          remove the status line + any guardian hooks (all profiles)',
    '  --uninstall-guardian remove only the guardian hooks; keep the status line (all profiles)',
    '  --this-profile       with any install/uninstall command: scope it to the active profile only',
    '  --doctor             diagnose a broken or missing status line + guardian',
    '  --report             with --doctor: print a summary to paste into a bug report (paths and ids masked)',
    '  --mode <m>           set display density: minimal | normal | expanded',
    '  --collapse / --expand / --toggle   fold the CCRig section to one summary line, or open it again',
    '  --autopilot <m>      limit behaviour: off | notify | resume',
    '  --keep-working <b>   keep working while todos remain: on | off',
    '  --board [--watch]    traffic-light board of every session (opt-in; --watch redraws in place)',
    '  --board on|off       turn the session board on or off, and wire or remove its lamp hooks',
    '  --sessions           list recent sessions with the command to resume each',
    '  --name <label>       label this project on the board (saved in ~/.ccrig/names, not in the project)',
    '  --status             list armed auto-resume watchers (nothing is a hidden daemon)',
    '  --disarm [id]        stop auto-resume watcher(s) and clear their state',
    '  --purge              delete all local guardian state (checkpoints, tickets, cache)',
    '  --update             update in place (npm installs: npm install -g ccrig@latest; else git pull or download)',
    '  --force              with --update: apply even when the remote is not newer (repair)',
    '  --check-update       check now whether a newer version is available',
    '  --fetch-fable        read Fable\'s weekly limit now (needs "fableLimit": true)',
    '  --whatsnew           print the newest changelog section',
    '  --dismiss-update     silence the update badge for the current newest version',
    '  --options            print every current setting and its choices',
    '  --config             interactive editor (segments, mode, live preview, save)',
    '  --demo [--cols N]     preview with sample data',
    '  --selftest           run edge-case render checks',
    '  --version            print the version',
    '  --help               this text',
    '',
    'Config lives in ' + CONFIG_PATH,
    '(see statusline.config.example.json). Updating never wipes it.',
    '',
  ].join('\n');
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(helpText());
  process.exit(0);
}

if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('CCRig v' + VERSION + '\n');
  process.exit(0);
}

// ===========================================================================
// GUARDIAN runtime: hook dispatcher (--hook) + the auto-resume watcher (--watch).
// Claude Code invokes --hook with the hook JSON on stdin; the installer wires it.
// ===========================================================================
function emitHook(obj) {
  // a pending Git Bash pause notice rides on the hook's own answer (systemMessage is shown to the user)
  if (HOOK_NOTE) obj = Object.assign({}, obj || {}, { systemMessage: HOOK_NOTE });
  try { if (obj && Object.keys(obj).length) writeOut(JSON.stringify(obj)); } catch {}
  process.exit(0);
}
function guardVal(sid, tag) {
  const f = path.join(guardDir(), sid + '.' + tag);
  return {
    get: () => { try { return parseInt(fs.readFileSync(f, 'utf8'), 10) || 0; } catch { return 0; } },
    set: (n) => { try { fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 }); fs.writeFileSync(f, String(n)); return true; } catch { return false; } },
  };
}
function clearGuardCounters(sid) {
  for (const tag of ['continues', 'stuck', 'lastpending']) { try { fs.unlinkSync(path.join(guardDir(), sid + '.' + tag)); } catch {} }
}
// drop everything we track for a session: checkpoint, arming markers, loop counters
function clearSessionGuardState(sid) {
  if (!sid || !SID_RE.test(sid)) return;
  try { fs.unlinkSync(checkpointPath(sid)); } catch {}
  for (const tag of ['checkpoint', 'notified', 'watch', 'continues', 'stuck', 'lastpending', 'standdown']) {
    try { fs.unlinkSync(path.join(guardDir(), sid + '.' + tag)); } catch {}
  }
}
// Feature 2 (Relentless mode): a Stop hook that refuses to pause while todos remain.
// Board lamp for a Stop (its own hook, so a --no-guardian install gets it too). A stop parked on
// background work is still working. Claude Code runs the guardian's Stop hook alongside this one, and
// when keep-working refuses the stop it force-stamps "working"; never paint "done" over that.
function stampStopLamp(input) {
  const prev = input && SID_RE.test(String(input.session_id || '')) ? readLamp(input.session_id) : null;
  if (prev && prev.why === 'todos' && Date.now() - (prev.at || 0) < 5000) return;
  writeLamp(input, (input && Array.isArray(input.background_tasks) && input.background_tasks.length) ? 'working' : 'done', 'stop');
}
function runHookBoardStop(input) { stampStopLamp(input); emitHook({}); }
function runHookStop(input) {
  stampStopLamp(input); // the board's own Stop hook stamps it too; whichever runs, the lamp is the same
  // an unattended auto-resume must not loop overnight: never force-continue there
  if (process.env.CCBSL_UNATTENDED) return emitHook({});
  const kw = cfgKeepWorking();
  if (!kw) return emitHook({});                                   // disabled -> allow stop
  // parked on in-flight background work or a scheduled wakeup: Claude Code resumes the session itself, so
  // forcing a turn now only spends context. Allow the stop and leave the stuck counters as they are.
  if ((Array.isArray(input.background_tasks) && input.background_tasks.length) || (Array.isArray(input.session_crons) && input.session_crons.length)) return emitHook({});
  const sid = input.session_id, tp = input.transcript_path;
  const validSid = sid && SID_RE.test(sid);
  const pending = (latestTodos(tp, true) || []).filter((x) => x && x.status !== 'completed'); // full-scan: don't miss todos past the tail
  if (!pending.length) { if (validSid) clearGuardCounters(sid); return emitHook({}); } // done -> allow
  // a trailing question or an explicit hand-off is a real human decision: never talk over it
  // Claude Code's transcript is written asynchronously and can lag when Stop fires; the payload carries the final text
  const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : latestAssistantText(tp);
  if (/\?\s*$/.test(last) || /\b(which would you|which one|should i|do you want|would you like|let me know|please (confirm|choose|decide|clarify|advise)|blocked:?|need (your|you to|a decision|input|clarification)|waiting for|up to you|your call|can't proceed|cannot proceed|awaiting)\b/i.test(last.slice(-320))) {
    if (validSid) clearGuardCounters(sid);                        // fresh burst starts clean after a hand-off
    return emitHook({});
  }
  if (!validSid) return emitHook({});                             // can't loop-guard safely -> don't force
  const cont = guardVal(sid, 'continues'), stuck = guardVal(sid, 'stuck'), lastN = guardVal(sid, 'lastpending');
  const n = cont.get() + 1;
  if (n > kw.maxContinues) { clearGuardCounters(sid); return emitHook({}); }   // hard cap -> allow stop
  const prev = lastN.get();
  const s = (prev && pending.length >= prev) ? stuck.get() + 1 : 0;            // pending not shrinking = stalled
  if (s >= kw.maxStuck) { clearGuardCounters(sid); return emitHook({}); }      // stalled -> allow stop
  // fail OPEN: if the counters can't be persisted, we can't bound the loop, so allow the stop.
  // (all three run, no short-circuit, so a partial write doesn't leave a half-updated state.)
  const okC = cont.set(n), okS = stuck.set(s), okL = lastN.set(pending.length);
  if (!okC || !okS || !okL) { clearGuardCounters(sid); return emitHook({}); }
  const list = pending.slice(0, 6).map((x) => '- ' + (x.content || x.activeForm)).join('\n');
  writeLamp(input, 'working', 'todos', true); // keep-working refuses the stop: force past our own 'done'
  emitHook({ decision: 'block', reason:
    'Do not stop yet: ' + pending.length + ' todo(s) still open. Keep working through them:\n' + list +
    '\nIf you are genuinely blocked on a human decision, a missing secret, or a question, state that explicitly, then stop.' });
}
// Feature 1 (re-kick): on resume/compact, inject the checkpoint so no work repeats.
// Also (opt-in) re-inject a rules file after a compaction, in case compaction dropped it.
function runHookSessionStart(input) {
  const sid = input.session_id, source = input.source || '';
  if (source && source !== 'resume' && source !== 'compact') return emitHook({}); // startup/clear = fresh
  const parts = [];
  // rules re-injection after compaction (opt-in via reinjectOnCompact)
  if (source === 'compact' && CONFIG.reinjectOnCompact) {
    const rel = CONFIG.reinjectOnCompact === true ? 'CLAUDE.md' : String(CONFIG.reinjectOnCompact);
    const file = path.isAbsolute(rel) ? rel : path.join(inputCwd(input), rel);
    try { const txt = fs.readFileSync(file, 'utf8').slice(0, 8000); if (txt.trim()) parts.push('Your context was just compacted. Re-including your project rules (' + rel + ') so they are not lost:\n\n' + txt); } catch {}
  }
  // checkpoint restore (limit resume / compact)
  if (sid && SID_RE.test(sid)) {
    const cp = readCheckpoint(sid);
    if (cp && process.env.CCBSL_UNATTENDED) {
      // We ARE the watcher's own headless relaunch. The checkpoint already rode in on the
      // -p prompt, and the watcher alone owns consuming it (by exit code, see relaunchResume).
      // Injecting here would duplicate it; clearing here would delete the recovery state
      // BEFORE the resumed run's first request, so a resume that dies against a still-capped
      // account could never be retried. Do neither — leave the checkpoint for the watcher.
    } else if (cp && source === 'compact') {
      // a compaction mid-session: hand back the pre-compact state, but never consume a limit checkpoint
      // or touch an armed watcher, which a later wall or the reset still depends on
      parts.push(resumePromptFromCheckpoint(cp, false, false, true));
      if (!/limit/.test(cp.reason || '')) clearSessionGuardState(sid);
    } else if (cp) {
      // A human resume supersedes the armed watcher — but only once the reset has passed.
      // A pre-reset peek (opening the session just to look, or after upgrading a DIFFERENT
      // profile) must NOT forfeit auto-resume: inject the context, leave the watcher armed,
      // and let its own resumedManuallySince() stand it down if the human genuinely continues.
      const willResume = cfgAutopilot() === 'resume' && (cp.window === 'session' || CONFIG.autopilotWeekly === true);
      const preReset = willResume && cp.resets_at && cp.resets_at > nowSec();
      if (!preReset) {
        try { const pid = parseInt(fs.readFileSync(watchPidFile(sid), 'utf8'), 10) || 0; if (isOurWatcher(pid, sid)) process.kill(pid); } catch {}
      }
      parts.push(resumePromptFromCheckpoint(cp, false, false)); // attended human resume
      if (preReset) {
        parts.push('(Auto-resume is still armed for this session, firing about ' + fmtReset(cp.resets_at) + '. It stands down on its own once you continue past the reset, so just keep working.)');
      } else {
        clearSessionGuardState(sid); // consume once + re-arm cleanly for a later limit
      }
    }
  }
  if (!parts.length) return emitHook({});
  emitHook({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: parts.join('\n\n---\n\n') } });
}
// Feature 5 (compaction-proof): snapshot work state before Claude Code compacts context.
function runHookPreCompact(input) {
  writeCheckpoint(input, { reason: 'pre-compact', window: '' });
  emitHook({});
}
// Board lamp: the user typed, so this session is working and is no longer waiting on a human.
// Anything on stdout for UserPromptSubmit becomes context Claude sees, and exit 2 there erases the
// prompt, so this must stay silent and exit 0: emitHook({}) writes zero bytes.
function runHookUserPrompt(input) { writeLamp(input, 'working', 'prompt'); emitHook({}); }
// Board lamp: a notification that means Claude Code is waiting on a human decision. The install
// wires a matcher on the notification type (`notification_type` in the payload),
// so a missing type is trusted (the matcher already filtered) and only a recognised non-blocking
// type is skipped.
function runHookNotification(input) {
  const t = String((input && (input.notification_type || input.notificationType)) || '');
  if (t === 'idle_prompt') {                            // idle, not blocked: settle a stale "working" to done
    const prev = SID_RE.test(String((input && input.session_id) || '')) ? readLamp(input.session_id) : null;
    if (prev && prev.state === 'working') writeLamp(input, 'done', 'idle', true);
    return emitHook({});
  }
  if (t && !BLOCKED_NOTIFY.has(t)) return emitHook({}); // auth_success and friends: not blocked
  writeLamp(input, 'blocked', NOTIFY_WHY[t] || 'input');
  emitHook({});
}
// Board lamp: the session is gone (exit, /clear, a resume switch). Drop its rows so the board never
// shows a ghost, and take the once-per-session-end retention sweep while we are here.
function sessionEndWork(input) {
  if (CONFIG.sessionBoard === true) { clearLamp(input && input.session_id); sweepBoardDir(); }
}
function runHookSessionEnd(input) {
  sessionEndWork(input);
  emitHook({});
}
// The Claude Code mod resumes an open session in place at the reset (it owns the render and runs with
// CCRIG_MOD_OWNS_RESUME=1, so no detached watcher was armed). It asks here first: the decision, the
// stand-down rules and the resume prompt stay the watcher's own. Prints { prompt } or {}; never launches.
function runHookModResume(input) {
  const sid = input && input.session_id;
  if (!sid || !SID_RE.test(sid)) return emitHook({});
  if (cfgAutopilot() !== 'resume') return emitHook({});
  const cp = readCheckpoint(sid);
  if (!cp || !/limit/.test(cp.reason || '') || !cp.resets_at || cp.resets_at > nowSec()) return emitHook({});
  if (cp.window !== 'session' && CONFIG.autopilotWeekly !== true) return emitHook({});    // weekly resumes are opt-in
  if (resumedManuallySince(cp)) { clearSessionGuardState(sid); return emitHook({}); }   // already picked back up
  try { if (cp.transcript_path && Date.now() - fs.statSync(cp.transcript_path).mtimeMs < 120000) return emitHook({}); } catch {}
  const cur = latestTodos(cp.transcript_path, true);
  if (cur && cur.length && !cur.some((x) => x && x.status !== 'completed')) { clearSessionGuardState(sid); return emitHook({}); }
  // a watcher armed earlier (say, by a status line that was wired at the time) stands down: this session resumes itself
  try { const pid = parseInt(fs.readFileSync(watchPidFile(sid), 'utf8'), 10) || 0; if (isOurWatcher(pid, sid)) process.kill(pid); } catch {}
  const prompt = resumePromptFromCheckpoint(cp, false, false);
  clearSessionGuardState(sid);
  emitHook({ prompt });
}
// The mod's session end: the board cleanup, then, when the terminal closes with a limit still ahead and
// autopilot on resume, the detached watcher takes over the resume the mod would have done in place.
function runHookModExit(input) {
  sessionEndWork(input);
  const sid = input && input.session_id;
  if (sid && SID_RE.test(sid) && cfgAutopilot() === 'resume') {
    const cp = readCheckpoint(sid);
    const qualifies = cp && (cp.window === 'session' || CONFIG.autopilotWeekly === true);
    if (qualifies && /limit/.test(cp.reason || '') && cp.resets_at && cp.resets_at > nowSec()) {
      oncePerSession(sid, 'watch', () => armWatcher(sid, cp.cwd || inputCwd(input)));
    }
  }
  emitHook({});
}
// ---- Git Bash watchdog (Windows) ----
// Claude Code runs every status line through Git Bash on Windows (the status line has no shell-free form).
// When Git Bash's runtime is broken, bash.exe hangs on startup, so each refresh leaves another stuck
// bash.exe behind and they pile up. CCRig's hooks run without a shell (exec form), so they still fire
// there: when the bar has stopped drawing, they start a background check that tries Git Bash. If it
// hangs, CCRig takes its status line out of settings.json (kept in ccrig-statusline-paused.json), ends
// the stuck shells running CCRig, and says so once; when Git Bash starts again, the bar comes back.
function beatFile() { return path.join(cacheDir(), 'beat-' + strHash(CFG)); }
function pausedFile(dir = CFG) { return path.join(dir, 'ccrig-statusline-paused.json'); }
function bashCheckFile() { return path.join(CFG, '.ccrig-bash-check.json'); }
function readPaused(dir = CFG) {
  try { const o = parseJsonText(fs.readFileSync(pausedFile(dir), 'utf8')); return isPlainObject(o) && isPlainObject(o.statusLine) ? o : null; } catch { return null; }
}
// the render marks that the bar drew (Windows only; throttled to one write per 10s)
function markRendered() {
  if (process.platform !== 'win32' || MOD_HOST) return;
  const f = beatFile();
  try { if (Date.now() - fs.statSync(f).mtimeMs < 10000) return; } catch {}
  try { fs.writeFileSync(f, String(Date.now())); } catch {}
}
// the bash.exe Claude Code would run: CLAUDE_CODE_GIT_BASH_PATH, else the Git install next to git.exe
function gitBashPath() {
  if (process.env.CCRIG_TEST_BASH_ARGV) return 'bash (test)';
  if (process.platform !== 'win32') return null;
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const env = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (env && isFile(env)) return env;
  const git = findBin('git');
  if (git) {
    let d = path.dirname(git);
    for (let i = 0; i < 3; i++) { const b = path.join(d, 'bin', 'bash.exe'); if (isFile(b)) return b; d = path.dirname(d); }
  }
  for (const root of [process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
    if (!root) continue;
    const b = path.join(root, 'Git', 'bin', 'bash.exe');
    if (isFile(b)) return b;
  }
  return null;
}
// start Git Bash the way Claude Code does and see whether it finishes
function gitBashHealth() {
  const bash = gitBashPath();
  if (!bash) return { bash: null };
  let argv = [bash, '-c', 'exit 0'];
  try { if (process.env.CCRIG_TEST_BASH_ARGV) argv = JSON.parse(process.env.CCRIG_TEST_BASH_ARGV); } catch {}
  const limit = parseInt(process.env.CCRIG_BASH_PROBE_MS, 10) || 10000;
  const t0 = Date.now();
  const r = require('child_process').spawnSync(argv[0], argv.slice(1), { stdio: 'ignore', timeout: limit, windowsHide: true });
  const ms = Date.now() - t0;
  if ((r.error && r.error.code === 'ETIMEDOUT') || r.signal) return { bash, ok: false, ms, why: 'did not start within ' + Math.round(limit / 1000) + 's' };
  if (r.error) return { bash, ok: false, ms, why: 'could not start (' + (r.error.code || r.error.message) + ')' };
  if (r.status !== 0) return { bash, ok: false, ms, why: 'exited with code ' + r.status };
  return { bash, ok: true, ms };
}
// The exact command strings Claude Code hands Git Bash for CCRig: the status line (wired or paused) and
// any shell-form hook. Only a bash.exe running one of these is ever ended, never a terminal of the
// user's own that happens to mention ccrig (say, `ccrig --board --watch` in a Git Bash window).
function ccrigShellTargets() {
  const out = [];
  const raw = readSettingsRaw();
  if (raw.state === 'ok') {
    const sl = isPlainObject(raw.value.statusLine) ? raw.value.statusLine.command : null;
    if (typeof sl === 'string' && isOurCmd(sl)) out.push(sl);
    const hk = isPlainObject(raw.value.hooks) ? raw.value.hooks : {};
    for (const groups of Object.values(hk)) for (const g of (Array.isArray(groups) ? groups : [])) for (const h of (g && Array.isArray(g.hooks) ? g.hooks : [])) {
      if (isGuardianHookCmd(h) && !Array.isArray(h.args)) out.push(h.command);
    }
  }
  const p = readPaused();
  if (p && typeof p.statusLine.command === 'string') out.push(p.statusLine.command);
  return [...new Set(out)];
}
// a command line as text to compare: no quotes (Windows escapes the inner ones as \"), forward slashes,
// one case (NTFS ignores it)
function cmdKey(s) { return foldPath(String(s || '').replace(/\\"/g, '"').replace(/"/g, '').replace(/\\/g, '/')).replace(/\s+/g, ' ').trim(); }
// stuck Git Bash shells running one of those commands, older than a minute (a healthy refresh finishes in
// well under a second)
function stuckCcrigShells() {
  if (process.platform !== 'win32') return [];
  const only = process.env.CCRIG_TEST_SHELL_FILTER; // tests: never touch a real session's shells
  const targets = ccrigShellTargets().map(cmdKey).filter(Boolean);
  if (!targets.length && !only) return [];
  const n = parseInt(process.env.CCRIG_STUCK_SECS, 10);
  const secs = Number.isFinite(n) && n >= 0 ? n : 60;
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='bash.exe' OR Name='sh.exe'\" | " +
    "Where-Object { $_.CommandLine -and $_.CommandLine -match 'statusline\\.js' -and $_.CreationDate -lt (Get-Date).AddSeconds(-" + secs + ") } | " +
    'Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress';
  let rows = [];
  try {
    const out = require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const j = out.trim() ? JSON.parse(out) : [];
    rows = Array.isArray(j) ? j : [j];
  } catch { return []; }
  return rows.filter((r) => {
    const cmd = cmdKey(r && r.CommandLine);
    if (only && !cmd.includes(cmdKey(only))) return false;
    // Claude Code runs `bash.exe -c "<command>"`, so the command is the whole last argument: a longer
    // command that merely starts the same way (`... statusline.js --board --watch`) is not a match
    return targets.length ? targets.some((t) => cmd.endsWith(' ' + t)) : !!only;
  }).map((r) => r.ProcessId).filter((p) => Number.isInteger(p) && p > 0 && p !== process.pid && p !== process.ppid);
}
function endPids(pids) {
  let n = 0;
  for (const pid of pids) { try { process.kill(pid); n++; } catch {} }
  return n;
}
function pauseStatusLine(h, ended) {
  if (readPaused()) return false;
  const raw = readSettingsRaw();
  if (raw.state !== 'ok' || !isPlainObject(raw.value.statusLine) || !isOurCmd(raw.value.statusLine.command)) return false;
  backupSettings();
  if (!writeJsonAtomic(pausedFile(), { statusLine: raw.value.statusLine, at: Date.now(), bash: h.bash, why: h.why, ended, announced: false })) return false;
  delete raw.value.statusLine;
  if (!writeJsonAtomic(settingsPathOf(), raw.value)) { try { fs.unlinkSync(pausedFile()); } catch {} return false; }
  notify('CCRig paused its status line', 'Git Bash is not starting, so each status line refresh left a stuck bash.exe. The bar comes back by itself once Git Bash works; a reboot usually fixes it. Details: ccrig --doctor');
  return true;
}
function restoreStatusLine(p) {
  const raw = readSettingsRaw();
  if (raw.state !== 'ok') return false;
  let restored = false;
  // a status line set since the pause (a re-install, or another tool) is left alone
  if (!raw.value.statusLine) {
    raw.value.statusLine = p.statusLine;
    restored = writeJsonAtomic(settingsPathOf(), raw.value);
    if (!restored) return false;
  }
  try { fs.unlinkSync(pausedFile()); } catch {}
  if (restored) notify('CCRig status line is back', 'Git Bash is starting again, so the status line is on again.');
  return restored;
}
function runGitBashCheck() {
  const h = gitBashHealth();
  if (!h.bash) return emitHook({});
  // the process scan (PowerShell) only runs when there is something to clean up: Git Bash broken, or a
  // pause to undo. A healthy Git Bash with a quiet bar (the VS Code panel draws no status line) costs one
  // quick bash start every few minutes and nothing more.
  const ended = (!h.ok || readPaused()) ? endPids(stuckCcrigShells()) : 0;
  let action = '';
  if (!h.ok) action = pauseStatusLine(h, ended) ? 'paused' : (readPaused() ? 'still paused' : '');
  else { const p = readPaused(); if (p && restoreStatusLine(p)) action = 'restored'; }
  writeJsonAtomic(bashCheckFile(), { at: Date.now(), ok: !!h.ok, ms: h.ms, why: h.why || '', bash: h.bash, ended, action });
  emitHook({});
}
// From a hook: start the check in the background when the bar has stopped drawing (or, while paused, to
// see whether Git Bash works again). One check per 3 minutes, per 10 while paused; never in the mod, which
// starts node without a shell, or in an unattended relaunch.
function maybeWatchdog() {
  if ((process.platform !== 'win32' && !process.env.CCRIG_TEST_BASH_ARGV) || MOD_HOST || process.env.CCBSL_UNATTENDED) return;
  try {
    const paused = readPaused();
    const mark = path.join(cacheDir(), 'watchdog-' + strHash(CFG));
    const every = paused ? 10 * 60 * 1000 : 3 * 60 * 1000;
    try { if (Date.now() - fs.statSync(mark).mtimeMs < every) return; } catch {}
    if (!paused) {
      let age = Infinity; try { age = Date.now() - fs.statSync(beatFile()).mtimeMs; } catch {}
      if (age < 45000) return;
      const raw = readSettingsRaw();
      if (raw.state !== 'ok' || !isPlainObject(raw.value.statusLine) || !isOurCmd(raw.value.statusLine.command)) return;
      if (!gitBashPath()) return;      // no Git Bash: Claude Code runs the bar through PowerShell
    }
    fs.writeFileSync(mark, String(Date.now()));
    if (actAllowed()) spawnDetached(process.execPath, [__filename, '--hook', 'git-bash-check']);
  } catch {}
}
// once per pause, a line in the session itself (the desktop ping alone is easy to miss)
let HOOK_NOTE = null;
function takePauseNote() {
  const p = readPaused();
  if (!p || p.announced === true) return null;
  p.announced = true;
  writeJsonAtomic(pausedFile(), p);
  return 'CCRig paused its status line: Git Bash is not starting on this machine (' + (p.why || 'it hangs') + '), and Claude Code runs every status line through it, so each refresh was leaving a stuck bash.exe' +
    (p.ended ? ' (' + p.ended + ' ended)' : '') + '. The bar comes back by itself once Git Bash works; a reboot usually fixes it, and if not, repair Git for Windows. Details: ccrig --doctor';
}
// StopFailure (rate_limit): the turn died on a usage limit. Catch it even when no render saw usage climb
// (another session, or a background agent, used the window up): checkpoint, resume ticket, desktop ping,
// and, with autopilot "resume", the same auto-resume a critical render arms. Only a session that has drawn
// the bar (its renders record usage samples) is relaunched: a claude -p script or an SDK run that hits a
// limit gets the ticket, never an unattended relaunch, and so does the guardian's own relaunch.
// Claude Code names the error kind `error` ("rate_limit", "server_error", ...); `error_type` is read too, as a fallback.
function stopFailureKind(input) { return input && (typeof input.error === 'string' ? input.error : input.error_type); }
// Claude Code files more than a usage limit under error "rate_limit": a temporary 429 ("not your usage limit"),
// "high load", missing usage credits, a spend limit. Only a real plan usage limit may checkpoint and arm a
// resume. The error text says "You've hit your session limit"; failing that, the last render must have seen the
// window near full. Pure: `lastPct` is the fuller of the session's last two readings (null when none).
function isUsageLimitFailure(input, lastPct) {
  const det = input.error_details;
  const text = [input.error_message, typeof det === 'string' ? det : '', input.last_assistant_message].filter((x) => typeof x === 'string').join(' ');
  if (/not your (usage )?limit|high load|credits|spend limit|temporarily/i.test(text)) return false;
  if (/\b(?:hit|reached)\s+your\b[^.\n]*\blimit\b|\b(?:session|weekly|5[- ]?hour|7[- ]?day)\s+limit\b/i.test(text)) return true;
  return typeof lastPct === 'number' && lastPct >= warnAtOf(CONFIG.thresholds.usage);
}
function runHookStopFailure(input) {
  const sid = input && input.session_id;
  if (!input || stopFailureKind(input) !== 'rate_limit' || typeof sid !== 'string' || !SID_RE.test(sid) || cfgAutopilot() === 'off') return emitHook({});
  let lastPct = null;
  try { const ls = sampleLines(sid); const l = ls.length ? JSON.parse(ls[ls.length - 1]) : null; if (l) lastPct = Math.max(Number(l.s) || 0, Number(l.w) || 0); } catch {}
  if (!isUsageLimitFailure(input, lastPct)) return emitHook({});
  const lim = limitFromFailure(input, nowSec());
  if (CONFIG.resumeTickets !== false) writeResumeTicket(input, 100, lim.which, lim.reset, true);
  const drewBar = sampleLines(sid).length > 0;
  if (process.env.CCBSL_UNATTENDED || !drewBar || !lim.reset) {
    writeCheckpoint(input, { reason: lim.which + ' limit hit', window: lim.which, resets_at: lim.reset });
    oncePerSession(sid, 'notified', () => notify('Claude Code: ' + (lim.which === 'weekly' ? 'weekly (7d)' : 'session (5h)') + ' limit reached',
      'Work checkpointed. Resume with claude --resume' + (lim.reset ? ' after ' + fmtReset(lim.reset) : '') + '.'));
    return emitHook({});
  }
  armAutopilot(input, lim.which, 100, lim.reset);
  emitHook({});
}
// PostModelSwitch (Claude Code 2.1.251+): `source` "auto" is Claude Code's own fallback to another model, which the
// bar then flags at any usage level. A switch the user asked for ("command", "picker", "sdk") clears it and makes the
// new model the session's baseline, so the usage-based check does not call a deliberate /model a downgrade.
// "resume" (the model a resumed session restored) changes nothing.
function runHookModelSwitch(input) {
  const sid = input && input.session_id;
  if (!input || typeof sid !== 'string' || !SID_RE.test(sid) || CONFIG.downgradeAlert === false) return emitHook({});
  const from = prettyModelId(input.from_model), to = prettyModelId(input.to_model);
  const mf = path.join(guardDir(), sid + '.model');
  let cur = {}; try { cur = JSON.parse(fs.readFileSync(mf, 'utf8')) || {}; } catch {}
  const save = (o) => { fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 }); fs.writeFileSync(mf, JSON.stringify(o)); sweepGuardDir(); };
  if (input.source === 'auto') {
    if (!from || !to || from === to) return emitHook({});
    // opusplan swaps Opus and Sonnet on every plan-mode toggle and reports it as "auto": by design, no fallback.
    // A move up (a fallback ending) is no downgrade either.
    if (/opusplan/i.test(String(settingsVal('model') || '')) || !modelIsLower(to, from)) return emitHook({});
    save({ tier: Math.max(cur.tier || 0, modelTier(from)), name: cur.name || from, fb: { from, to } });
  } else if (['command', 'picker', 'sdk'].includes(input.source)) {
    // the user's own pick is the new baseline and ends any fallback alert
    if (to && modelTier(to)) save({ tier: modelTier(to), name: to }); else if (cur.fb) save({ tier: cur.tier, name: cur.name });
  }
  emitHook({});
}
// Claude Code's own continue at a usage limit (Notification `quota_auto_resume_fired` / `_stale`): the open
// session takes the task back (or waits for Enter in the same window), so the detached watcher must not start a
// second run of it. Leaves the checkpoint and resume ticket alone; the watcher reads this marker and exits.
function standdownPath(sid) { return path.join(guardDir(), sid + '.standdown'); }
function runHookQuotaResume(input) {
  const sid = input && input.session_id;
  const t = String((input && (input.notification_type || input.notificationType)) || '');
  if (typeof sid !== 'string' || !SID_RE.test(sid) || !/^quota_auto_resume_(stale|fired)$/.test(t)) return emitHook({});
  const cp = readCheckpoint(sid);
  if (cp && /limit/.test(cp.reason || '')) writeJsonAtomic(standdownPath(sid), { at: Date.now(), type: t });
  emitHook({});
}
// Which window ran out and when it resets, from (in order): reset_after_seconds (not in Claude Code's documented payload, read if sent), the reset
// written in the error text (error_details, or last_assistant_message, the error as the conversation shows it:
// "resets 12:30pm (America/Los_Angeles)", "resets in 2h 5m"), and the reset this
// session's last render saw. The window: named in the text, else the one the samples show nearer full,
// else by how far away the reset is. A reset more than 8 days out, or in the past, is not trusted.
function limitFromFailure(input, now) {
  const det = input.error_details;
  const msg = [input.error_message, typeof det === 'string' ? det : (det ? JSON.stringify(det) : ''), input.last_assistant_message].filter((x) => typeof x === 'string').join(' ');
  let which = /\b(weekly|week|7[- ]?day)\b/i.test(msg) ? 'weekly' : /\b(session|5[- ]?hour)\b/i.test(msg) ? 'session' : '';
  const ok = (t) => (typeof t === 'number' && Number.isFinite(t) && t > now && t <= now + 8 * 86400 ? Math.round(t) : null);
  const ra = Number(input.reset_after_seconds);
  let reset = Number.isFinite(ra) && ra > 0 ? ok(now + Math.ceil(ra)) : null;
  if (!reset) reset = ok(parseResetText(msg, now));
  let last = null;
  try { const ls = sampleLines(input.session_id); last = ls.length ? JSON.parse(ls[ls.length - 1]) : null; } catch {}
  if (!which && last && typeof last.s === 'number' && typeof last.w === 'number') which = last.w > last.s ? 'weekly' : 'session';
  if (!which && reset) which = reset - now > 5 * 3600 + 600 ? 'weekly' : 'session';
  if (!which) which = 'session';
  if (!reset && last) reset = ok(which === 'weekly' ? last.rw : last.rs);
  return { which, reset };
}
// The reset time written in a usage-limit message, as epoch seconds, or null. Pure (now passed in).
function parseResetText(msg, now) {
  msg = String(msg || '');
  const rel = /resets?\s+in\s+(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i.exec(msg);
  if (rel && (rel[1] || rel[2] || rel[3])) return now + (+(rel[1] || 0)) * 86400 + (+(rel[2] || 0)) * 3600 + (+(rel[3] || 0)) * 60;
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const m = /resets?\s+(?:(?:on\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d\d))?\s*([ap])\.?\s*m\.?(?:\s*\(([^)]+)\))?/i.exec(msg);
  if (!m) return null;
  let h = +m[3] % 12; if (m[5].toLowerCase() === 'p') h += 12;
  const mi = m[4] ? +m[4] : 0;
  if (h > 23 || mi > 59) return null;
  const tz = m[6] && /^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/.test(m[6].trim()) ? m[6].trim() : null;
  // the wall clock in that zone (or this machine's), as parts, and the zone's offset at an instant
  const partsAt = (epoch) => {
    try {
      const p = {};
      for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(epoch * 1000))) p[x.type] = +x.value;
      return p;
    } catch { const d = new Date(epoch * 1000); return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }; }
  };
  const offsetAt = (epoch) => { const p = partsAt(epoch); return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) / 1000 - epoch; };
  const wall = (y, mo, d) => { const g = Date.UTC(y, mo, d, h, mi) / 1000; let e = g - offsetAt(g); e = g - offsetAt(e); return e; };
  const today = partsAt(now);
  if (m[1] && m[2]) {
    const mo = MON.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mo < 0) return null;
    let e = wall(today.year, mo, +m[2]);
    if (e < now - 86400) e = wall(today.year + 1, mo, +m[2]);
    return e;
  }
  let e = wall(today.year, today.month - 1, today.day);
  if (e <= now) e = wall(today.year, today.month - 1, today.day + 1);
  return e;
}
function runHook(event, input) {
  if (['stop', 'Stop', 'board-stop', 'user-prompt', 'UserPromptSubmit'].includes(event)) maybeWatchdog();
  // board-stop rides with every bar install; session-start covers a fresh session. (The guardian's own
  // Stop hook runs beside board-stop on the same event, so it stays out of this to avoid saying it twice.)
  if (['board-stop', 'session-start', 'SessionStart'].includes(event)) { try { HOOK_NOTE = takePauseNote(); } catch {} }
  if (event === 'git-bash-check') { try { return runGitBashCheck(); } catch { return emitHook({}); } }
  try {
    if (event === 'stop' || event === 'Stop') return runHookStop(input);
    if (event === 'session-start' || event === 'SessionStart') return runHookSessionStart(input);
    if (event === 'pre-compact' || event === 'PreCompact') return runHookPreCompact(input);
    if (event === 'user-prompt' || event === 'UserPromptSubmit') return runHookUserPrompt(input);
    if (event === 'notification' || event === 'Notification') return runHookNotification(input);
    if (event === 'session-end' || event === 'SessionEnd') return runHookSessionEnd(input);
    if (event === 'board-stop') return runHookBoardStop(input);
    if (event === 'stop-failure' || event === 'StopFailure') return runHookStopFailure(input);
    if (event === 'model-switch' || event === 'PostModelSwitch') return runHookModelSwitch(input);
    if (event === 'quota-resume') return runHookQuotaResume(input);
    if (event === 'mod-resume') return runHookModResume(input);
    if (event === 'mod-exit') return runHookModExit(input);
  } catch {}
  emitHook({}); // unknown or error -> never block Claude Code
}

// Feature 1 (scheduler): the detached, sleep-safe watcher. Waits out the reset by
// polling wall-clock (survives laptop suspend + week-long waits), then relaunches
// the exact session headless. Optionally fails over to a profile with headroom.
function watchLog(sid, m) {
  try { const d = path.join(guardDir(), 'logs'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); fs.appendFileSync(path.join(d, sid + '.log'), new Date().toISOString() + ' ' + m + '\n', { mode: 0o600 }); } catch {}
}
// On Windows `claude` is a .cmd/.ps1 shim: CreateProcess cannot run it, and post-CVE Node refuses a
// .cmd without a shell, while routing our multi-line -p prompt through cmd.exe would mangle newlines
// and expand %VARS%. So resolve the shim to the node entry (cli.js) it launches and run node against
// it directly: the prompt arg is then passed verbatim, no shell in the loop. Returns null (meaning
// spawn the bin as-is) for a real .exe or when the shim can't be resolved.
// can auto-resume start this claude? Exactly the lookup relaunchResume does, never a shell
function claudeResolves(bin) {
  if (process.platform === 'win32') return !!winLaunch(bin);
  if (/[\\/]/.test(bin)) { try { fs.accessSync(bin, fs.constants.X_OK); return true; } catch { return false; } }
  return !!findBin(bin);
}
function winLaunch(bin) {
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.PS1').split(';').filter(Boolean);
  const cands = [];
  if (/[\\/]/.test(bin) || /\.[A-Za-z0-9]+$/.test(bin)) { cands.push(bin); if (!/\.[A-Za-z0-9]+$/.test(bin)) cands.push(bin + '.exe'); }
  else for (const dir of (process.env.PATH || '').split(path.delimiter)) for (const e of [''].concat(exts)) cands.push(path.join(dir, bin + e));
  let shim = null;
  for (const c of cands) { try { if (fs.statSync(c).isFile()) { shim = c; break; } } catch {} }
  if (!shim) return null;
  if (/\.exe$/i.test(shim)) return { cmd: shim, pre: [] };        // a real executable: spawn directly
  let txt = ''; try { txt = fs.readFileSync(shim, 'utf8'); } catch {}
  const m = txt.match(/["']?([^"'\r\n]*\.js)["']?/);              // the cli.js the shim runs
  if (m) {
    // npm's cmd-shim has spelled the shim dir both %~dp0 and (current) %dp0%
    let js = m[1].replace(/%~?dp0%?[\\/]?/gi, path.dirname(shim) + path.sep).replace(/\$basedir[\\/]*/gi, path.dirname(shim) + path.sep);
    if (!path.isAbsolute(js)) js = path.join(path.dirname(shim), js);
    try { if (fs.statSync(js).isFile()) return { cmd: process.execPath, pre: [js] }; } catch {}
  }
  return null;
}
function relaunchResume(cp, profileDir) {
  const sid = cp.session_id;
  // process-spawning safety: under CCBSL_NO_ACT (the test guard) never launch the real
  // claude, mirroring armWatcher/notify. Makes the watcher runtime testable without a relaunch.
  if (!actAllowed()) { watchLog(sid, 'CCBSL_NO_ACT: would relaunch ' + (profileDir ? 'cross-profile' : '--resume ' + sid)); process.exit(0); }
  const prompt = resumePromptFromCheckpoint(cp, !!profileDir, true); // watcher relaunch = unattended
  // CCBSL_UNATTENDED disables keep-working inside the relaunched run, so an auto-resume
  // does its reviewable steps and STOPS instead of looping unattended overnight.
  const env = Object.assign({}, process.env, { CCBSL_UNATTENDED: '1' });
  // opt-in: the relaunch is headless and cannot answer a permission prompt, so let the user allow
  // it to bypass them ("bypass permissions" mode). Off by default; the prompt still tells the model
  // to prefer reversible actions and stop before anything destructive.
  const bypass = CONFIG.autopilotBypassPermissions === true ? ['--permission-mode', 'bypassPermissions'] : [];
  let args;
  if (profileDir) {                        // cross-account: seed a fresh session (can't --resume another profile's id)
    env.CLAUDE_CONFIG_DIR = profileDir;
    args = [...bypass, '-p', prompt];
  } else {
    // resume UNDER THE OWNING PROFILE, not whatever profile the watcher happened to inherit
    if (cp.config_dir) env.CLAUDE_CONFIG_DIR = cp.config_dir;
    args = [...bypass, '--resume', sid, '-p', prompt];
  }
  let fd = 'ignore';
  try { const d = path.join(guardDir(), 'logs'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); fd = fs.openSync(path.join(d, sid + '.resume.log'), 'a', 0o600); } catch {}
  try {
    const { spawn } = require('child_process');
    let cmd = claudeBin(), spawnArgs = args;
    const opts = { cwd: cp.cwd, env, stdio: ['ignore', fd, fd], windowsHide: true };
    if (process.platform === 'win32') {
      const wl = winLaunch(cmd);
      // no shell fallback: cmd.exe would split an unquoted path at a space, cut the prompt at its first
      // newline and expand %VARS%. Fail loudly instead and keep the checkpoint for a manual resume.
      if (!wl) { watchLog(sid, 'cannot resolve "' + cmd + '" to claude.exe or its node entry; set "claudeBin" to claude.exe (checkpoint kept for manual resume)'); notify('Claude Code auto-resume did not take', (cp.session_name || sid) + ': could not start claude. Resume by hand:  claude --resume ' + sid); process.exit(1); }
      cmd = wl.cmd; spawnArgs = wl.pre.concat(args);
    }
    const child = spawn(cmd, spawnArgs, opts);
    // --disarm / --purge / a manual resume SIGTERM the watcher: take the unattended claude down with it
    const stopChild = () => { watchLog(sid, 'stopped; ending the relaunched claude'); try { child.kill(); } catch {} process.exit(1); };
    process.on('SIGTERM', stopChild); process.on('SIGINT', stopChild);
    child.on('error', (e) => { watchLog(sid, 'spawn error: ' + e.message + ' (checkpoint kept for manual resume)'); process.exit(1); });
    // Consume guard state ONLY on a clean exit. A headless resume can launch fine yet die
    // immediately: the 5h window reset but a still-active weekly cap blocks it, expired auth,
    // network down. Clearing on spawn (the old behavior) deleted the checkpoint before a token
    // was exchanged AND the old exit handler reported success regardless of code. Keep the
    // checkpoint + ticket on any non-zero exit so a manual `claude --resume` still works, and
    // tell the truth. (A second limit later re-checkpoints/re-arms via armAutopilot anyway.)
    child.on('exit', (code) => {
      watchLog(sid, 'resume process exited code=' + code);
      if (code === 0) {
        clearSessionGuardState(sid);
        notify('Claude Code auto-resumed', (cp.session_name || sid) + ': ' + (profileDir ? 'continued on another profile' : 'resumed after the reset'));
        process.exit(0);
      }
      notify('Claude Code auto-resume did not take', (cp.session_name || sid) + ': still blocked? Resume by hand:  claude --resume ' + sid + '  (see guardian/logs/' + sid + '.resume.log)');
      process.exit(1);
    });
  } catch (e) { watchLog(sid, 'relaunch failed: ' + e.message); process.exit(1); }
}
// has the transcript been written since the window reset? then the user already
// picked the session back up themselves; auto-resuming would double-run it.
function resumedManuallySince(cp) {
  if (!cp.resets_at || !cp.transcript_path) return false;
  try { return fs.statSync(cp.transcript_path).mtimeMs / 1000 > cp.resets_at + 2; } catch { return false; }
}
function watchPidFile(sid) { return path.join(guardDir(), sid + '.watch.pid'); }
function runWatch(sid) {
  if (!sid || !SID_RE.test(sid)) process.exit(1);
  let cp = readCheckpoint(sid);
  if (!cp) { watchLog(sid, 'no checkpoint; exiting'); process.exit(1); }
  // Without a known reset time we cannot schedule safely: firing on a bare timer
  // would relaunch while the window is still exhausted. Leave it to the resume ticket.
  if (!cp.resets_at) { watchLog(sid, 'no reset time in checkpoint; not auto-resuming (use the resume ticket)'); process.exit(1); }
  const bufferMs = () => (typeof CONFIG.autopilotBuffer === 'number' && CONFIG.autopilotBuffer >= 0 ? CONFIG.autopilotBuffer : 45) * 1000;
  // wall-clock poll interval, default 30s; overridable ONLY via env so the end-to-end resume test can
  // exercise the real wait-then-fire timeline in seconds instead of minutes. Not a user-facing knob.
  const pollMs = Math.max(50, parseInt(process.env.CCBSL_WATCH_INTERVAL_MS, 10) || 30000);
  let target = cp.resets_at * 1000 + bufferMs();
  // a PID file makes the watcher inspectable (--status) and killable (--disarm), not an invisible daemon
  try { fs.writeFileSync(watchPidFile(sid), String(process.pid) + '\n' + target); } catch {}
  process.on('exit', () => { try { fs.unlinkSync(watchPidFile(sid)); } catch {} });
  watchLog(sid, 'armed pid=' + process.pid + ' window=' + cp.window + ' resets_at=' + cp.resets_at + ' target=' + new Date(target).toISOString());
  // the foreground session is still active if its transcript was written in the last N seconds
  const foregroundActive = () => {
    if (!cp.transcript_path) return false;
    try { return Date.now() - fs.statSync(cp.transcript_path).mtimeMs < 120000; } catch { return false; }
  };
  const fireIfIdle = (profileDir, why) => {
    if (resumedManuallySince(cp)) { watchLog(sid, 'session already continued after the reset; standing down'); clearSessionGuardState(sid); process.exit(0); }
    // If the recorded work is already finished (a fresh scan shows todos and none pending),
    // don't spawn an unattended run on it — covers the user who wrapped up and quit before
    // the reset. No todos recorded at all -> fall through and resume the original request.
    const cur = latestTodos(cp.transcript_path, true);
    if (cur && cur.length && !cur.some((x) => x && x.status !== 'completed')) {
      watchLog(sid, 'all checkpointed todos completed; nothing to resume, standing down'); clearSessionGuardState(sid); process.exit(0);
    }
    watchLog(sid, why); return relaunchResume(cp, profileDir);
  };
  // Claude Code reported (after this watcher started) that the open session continues itself: stand down
  const startedAt = Date.now();
  const claudeContinued = () => {
    try { const m = JSON.parse(fs.readFileSync(standdownPath(sid), 'utf8')); return m && typeof m.at === 'number' && m.at >= startedAt ? String(m.type) : null; } catch { return null; }
  };
  // A watcher that wakes well after its target slept through the reset, and Claude Code's notification
  // about it arrives at the same moment: wait one short grace period, look again, then fire.
  const graceMs = Math.max(0, parseInt(process.env.CCBSL_QUOTA_GRACE_MS, 10) >= 0 ? parseInt(process.env.CCBSL_QUOTA_GRACE_MS, 10) : 20000);
  let graceUntil = 0;
  const tick = () => {
    try {
      const said = claudeContinued();
      if (said) { watchLog(sid, 'Claude Code says the open session continues itself (' + said + '); standing down (checkpoint and ticket stay)'); process.exit(0); }
      // Re-read the checkpoint each tick: a refreshed schedule (a later window hitting critical) or an
      // autopilotBuffer change is honored WITHOUT re-arming; a vanished checkpoint means stand down.
      const fresh = readCheckpoint(sid);
      if (!fresh || !fresh.resets_at) { watchLog(sid, 'checkpoint gone or lost its reset; standing down'); process.exit(0); }
      cp = fresh;
      // `--autopilot off|notify` after this watcher was armed: stand down (the checkpoint stays for a manual resume)
      let ap; try { ap = readConfigFile().autopilot; } catch {}
      if (ap === 'off' || ap === 'notify') { watchLog(sid, 'autopilot is now "' + ap + '"; standing down'); process.exit(0); }
      const newTarget = cp.resets_at * 1000 + bufferMs();
      if (newTarget !== target) { target = newTarget; try { fs.writeFileSync(watchPidFile(sid), String(process.pid) + '\n' + target); } catch {} watchLog(sid, 'target refreshed to ' + new Date(target).toISOString()); }
      // Failover can fire before the reset (that's the point), but NOT while you're still
      // working in the foreground session — two agents in one worktree would collide.
      if (CONFIG.autopilotFailover && !foregroundActive()) {
        const fo = pickFreshProfile(85, 6 * 3600);
        if (fo) return fireIfIdle(fo.dir, 'failover to ' + fo.profile + ' (' + Math.round(100 - fo.head) + '% free)');
      }
      if (Date.now() >= target) {
        if (Date.now() - target > 5 * 60000 && !graceUntil) { graceUntil = Date.now() + graceMs; watchLog(sid, 'woke ' + Math.round((Date.now() - target) / 60000) + ' min after the reset (a sleep); waiting ' + Math.round(graceMs / 1000) + 's for Claude Code'); }
        if (Date.now() >= graceUntil) return fireIfIdle(null, 'reset reached; relaunching');
      }
    } catch (e) { watchLog(sid, 'tick error: ' + e.message); }
    setTimeout(tick, pollMs);
  };
  tick();
}
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
// only signal a pid we can confirm is OUR watcher (its cmdline still has `--watch <sid>`),
// so a stale pid file that was reused by an unrelated process is never killed.
// pure + testable: does a process cmdline belong to a watcher for this sid?
function watcherCmdMatches(cmdline, sid) { return typeof cmdline === 'string' && cmdline.includes('--watch') && cmdline.includes(sid); }
function isOurWatcher(pid, sid) {
  if (!pid || !pidAlive(pid)) return false;
  try {
    if (process.platform === 'win32') {
      // real cmdline check (was: blindly return true). pid is Number-coerced and sid is SID_RE-validated
      // by every caller, so the Win32_Process filter string is injection-safe.
      const cmd = require('child_process').execFileSync('powershell', ['-NoProfile', '-Command',
        '(Get-CimInstance Win32_Process -Filter "ProcessId=' + Number(pid) + '").CommandLine'],
        { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      return watcherCmdMatches(cmd, sid);
    }
    // Linux: /proc needs no ps (slim images ship without procps)
    if (process.platform === 'linux') { try { return watcherCmdMatches(fs.readFileSync('/proc/' + Number(pid) + '/cmdline', 'utf8').replace(/\0/g, ' '), sid); } catch {} }
    const cmd = require('child_process').execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    return watcherCmdMatches(cmd, sid);
  } catch { return false; }   // fail closed: never signal a process we cannot confirm is our watcher
}
// --status: list armed auto-resume watchers (nothing is a hidden daemon)
function guardProfiles() { const d = detectProfiles(); return d.some((x) => path.resolve(x) === path.resolve(CFG)) ? d : [CFG].concat(d); }
function runStatus() {
  process.stdout.write('CCRig v' + VERSION + ' guardian status\n');
  let any = false;
  for (const dir of guardProfiles()) {
  GUARD_CFG = dir;
  try {
    for (const f of fs.readdirSync(guardDir())) {
      if (!f.endsWith('.watch.pid')) continue;
      any = true;
      const sid = f.slice(0, -'.watch.pid'.length);
      let pid = 0, target = 0;
      try { const p = fs.readFileSync(path.join(guardDir(), f), 'utf8').split('\n'); pid = parseInt(p[0], 10) || 0; target = parseInt(p[1], 10) || 0; } catch {}
      const cp = readCheckpoint(sid) || {};
      const alive = isOurWatcher(pid, sid);   // a recycled-PID orphan must not report ARMED
      process.stdout.write('  ' + (alive ? 'Ready' : 'Inactive') + '  [' + profileLabel(dir) + ']  session ' + sid + '  process ' + pid + (alive ? '' : ' (no longer running)') +
        (target ? '  fires about ' + new Date(target).toLocaleString() : '') + (cp.window ? '  [' + cp.window + ' window]' : '') + '\n');
    }
  } catch {}
  }
  GUARD_CFG = CFG;
  if (!any) process.stdout.write('  No auto-resume watchers are set up right now, in any profile.\n');
  process.stdout.write('\n  To stop a watcher:  node "' + __filename + '" --disarm [session-id]\n  To clear all saved state:  node "' + __filename + '" --purge\n');
  process.exit(0);
}
// --disarm [sid]: stop watcher(s) and clear their state
function runDisarm(sid) {
  process.stdout.write('CCRig v' + VERSION + ': disarm\n');
  const targets = [];
  for (const dir of guardProfiles()) {
    GUARD_CFG = dir;
    try { for (const f of fs.readdirSync(guardDir())) { if (!f.endsWith('.watch.pid')) continue; const s = f.slice(0, -'.watch.pid'.length); if (!sid || s === sid) targets.push([dir, s]); } } catch {}
  }
  let killed = 0;
  for (const [dir, s] of targets) {
    GUARD_CFG = dir;
    let pid = 0; try { pid = parseInt(fs.readFileSync(watchPidFile(s), 'utf8'), 10) || 0; } catch {}
    if (isOurWatcher(pid, s)) { try { process.kill(pid); killed++; } catch {} }
    clearSessionGuardState(s);
    try { fs.unlinkSync(watchPidFile(s)); } catch {}
  }
  GUARD_CFG = CFG;
  process.stdout.write('Stopped ' + targets.length + ' ' + plural(targets.length, 'watcher') + (killed ? ' and ended ' + killed + ' running ' + plural(killed, 'process', 'processes') : '') + '.\n');
  process.exit(0);
}
// --purge: delete everything the guardian wrote locally (checkpoints, tickets, watchers,
// update cache, this profile's ledger entry, temp samples). Nothing here ever left the machine.
function runPurge() {
  process.stdout.write('CCRig v' + VERSION + ' clearing saved state\n  Profile: ' + CFG + '\n');
  const rm = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} };
  try { for (const f of fs.readdirSync(guardDir())) if (f.endsWith('.watch.pid')) { const s = f.slice(0, -'.watch.pid'.length); let pid = 0; try { pid = parseInt(fs.readFileSync(path.join(guardDir(), f), 'utf8'), 10) || 0; } catch {} if (isOurWatcher(pid, s)) { try { process.kill(pid); } catch {} } } } catch {}
  rm(guardDir());
  rm(path.join(CFG, 'resume-tickets'));
  try { fs.unlinkSync(updateCacheFile()); } catch {}
  try { fs.unlinkSync(path.join(CFG, 'statusline-error.log')); } catch {} // pure state, squarely inside purge's contract
  try { fs.unlinkSync(path.join(ledgerDir(), path.basename(CFG) + '.json')); } catch {}
  for (const d of [os.tmpdir(), cacheDir()]) { // os.tmpdir(): caches from versions before the per-user dir
    try { for (const f of fs.readdirSync(d)) if (f.startsWith('ccbsl-usage-') || f.startsWith('ccbsl-agents-') || f.startsWith('ccsl-git-') || f.startsWith('ccsl-profiles-') || f === 'ccsl-locale.json') { try { fs.unlinkSync(path.join(d, f)); } catch {} } } catch {}
  }
  rm(boardDir()); // shared session-board files (live sessions republish on their next render)
  process.stdout.write("Cleared the saved state on this machine: checkpoints, resume tickets, watchers, the update cache, this profile's ledger entry, the session board, and temporary samples.\n");
  process.exit(0);
}
function pad(s, n) { s = String(s == null ? '' : s); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); }
function shellQuote(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; } // safe for copy-paste, even with spaces/quotes
// a copy-pasteable resume command that PINS the owning profile's CLAUDE_CONFIG_DIR, so a session
// started under one profile (e.g. personal) resumes under THAT profile even if the current shell is
// pointed at another (e.g. work). Shell-aware: PowerShell (the default Windows shell) vs POSIX.
// Which shell the user will paste it into: Windows defaults to PowerShell, but Git Bash (MSYSTEM is set
// there) and a SHELL that names a POSIX shell get the POSIX form, which is what they run.
function resumeShell(platform, env) {
  platform = platform || process.platform; env = env || process.env;
  if (platform !== 'win32') return 'posix';
  return (env.MSYSTEM || /(^|[\\/])(ba|z|da|k)?sh(\.exe)?$/i.test(String(env.SHELL || ''))) ? 'posix' : 'powershell';
}
function resumeCmdLine(cfgDir, cwd, sid, shell) {
  if ((shell || resumeShell()) === 'powershell') {
    // Emit PowerShell-native syntax. The old cmd.exe form (`cd /d`, `set`, `&&`) does not paste into
    // PowerShell, where `&&` is not a separator in 5.1 and `set`/`$env:` differ. A single-quoted
    // PowerShell string escapes an inner quote by doubling it.
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const cd = cwd ? 'cd ' + q(cwd) + '; ' : '';
    return cd + '$env:CLAUDE_CONFIG_DIR=' + q(cfgDir) + '; claude --resume ' + sid;
  }
  const cd = cwd ? 'cd ' + shellQuote(cwd) + ' && ' : '';
  return cd + 'CLAUDE_CONFIG_DIR=' + shellQuote(cfgDir) + ' claude --resume ' + sid;
}
// readHead that also decodes a UTF-16 file (Windows PowerShell 5.1's `>` writes UTF-16LE with a BOM)
function readTextHead(p, bytes) {
  let buf; try { const fd = fs.openSync(p, 'r'); buf = Buffer.alloc(bytes); buf = buf.slice(0, fs.readSync(fd, buf, 0, bytes, 0)); fs.closeSync(fd); } catch { return ''; }
  if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf[0] === 0xFE && buf[1] === 0xFF) return Buffer.from(buf.slice(2, 2 + ((buf.length - 2) & ~1))).swap16().toString('utf16le');
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}
function readHead(p, bytes) { try { const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(bytes); const n = fs.readSync(fd, buf, 0, bytes, 0); fs.closeSync(fd); return buf.slice(0, n).toString('utf8'); } catch { return ''; } }
// --board: every session across your worktrees/profiles as a traffic light (opt-in via
// sessionBoard). Each row comes from two records: <sid>.json (the render's heartbeat + usage) and
// <sid>.lamp (the hooks' state stamp). Blocked sorts first: it is the row that needs you.
const LAMPS = {
  blocked: { glyph: '●', word: 'blocked', color: 'red', rank: 0 },
  done: { glyph: '●', word: 'done', color: 'green', rank: 1 },
  working: { glyph: '●', word: 'working', color: 'yellow', rank: 2 },
  ready: { glyph: '○', word: 'ready', color: 'dim', rank: 3 },   // live, not prompted yet
  idle: { glyph: '○', word: 'idle', color: 'dim', rank: 4 },
};
// usage reads like the bar and its folded line: 5h 96% · 7d 71%
const BOARD_COLS = [['state', 14], ['session', 18], ['project', 12], ['profile', 8], ['model', 8], ['usage', 17]];
// Widest line a frame can produce: lamp gutter + every padded column + the padded age cell. Derived
// from BOARD_COLS so it cannot drift, and used to decide whether an in-place redraw is safe.
const BOARD_FRAME_COLS = 4 + BOARD_COLS.reduce((n, [, w]) => n + w, 0) + (BOARD_COLS.length - 1) + 1 + 8;
function boardDecayMs() {
  const n = Number(CONFIG.boardDecayMinutes);
  return (Number.isFinite(n) && n > 0 ? Math.floor(n) : 30) * 60000;
}
// A timestamp from a shared dir can sit in the future (a second machine or VM whose clock is
// ahead). Clamping to now keeps every age non-negative, so a skewed record cannot render a
// nonsense width or dodge the staleness prune by comparing the wrong way round.
function boardAge(now, ts) { return Math.max(0, now - (ts || 0)); }
// the whole state machine, as one pure function of what is on disk
function lampFor(e, lamp, now, decayMs) {
  const age = boardAge(now, e && e.ts);
  const live = age < BOARD_LIVE_MS;
  const st = lamp && LAMP_PRI[lamp.state] ? lamp.state : '';
  // a permission prompt you already answered fires no event, so the red lamp would stick for the
  // rest of the turn. The transcript growing past its size at prompt time means the tool result
  // landed and the session moved on, which self-heals it without a hook on every tool call.
  const healed = st === 'blocked' && typeof lamp.tsize === 'number' && lamp.tsize > 0 && ((e && e.tsize) || 0) > lamp.tsize;
  // blocked and done both outlive the heartbeat by their own window: the bar stops redrawing the
  // moment a session finishes, so gating either on liveness would cap them at BOARD_LIVE_MS and
  // make boardDecayMinutes inert for everything except a value under ten minutes.
  if (st === 'blocked' && !healed) return (live || age < decayMs) ? 'blocked' : 'idle';
  if (st === 'done') return boardAge(now, lamp.since || lamp.at) >= decayMs ? 'idle' : 'done';
  if (!live) return 'idle';
  // no lamp yet: a fresh, /clear-ed or resumed session that has not been prompted is ready, not working
  if (!st) return 'ready';
  return 'working'; // working, or a healed blocked
}
// read + prune the board dir. The session id comes from the FILE NAME and is validated, never from
// the record, so a hand-written record cannot point us at another path.
function boardRows(now) {
  const dir = boardDir(), decay = boardDecayMs(), seen = new Set(), out = [];
  let files = []; try { files = fs.readdirSync(dir); } catch {}
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const sid = f.slice(0, -5);
    const p = path.join(dir, f);
    let e = null; try { e = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
    // File mtime is the backstop: a live session rewrites its record every few seconds, so a
    // stale mtime is decisive even when the record's own `ts` is unusable (a clock ahead of ours).
    let mt = 0; try { mt = fs.statSync(p).mtimeMs; } catch {}
    if (!e || !e.ts || boardAge(now, e.ts) >= BOARD_STALE_MS || (mt && now - mt >= BOARD_STALE_MS)) { try { fs.unlinkSync(p); } catch {} continue; } // prune >1h stale
    if (!SID_RE.test(sid)) continue;
    seen.add(sid);
    const lamp = readLamp(sid);
    out.push({ sid, e, lamp, lampKey: lampFor(e, lamp, now, decay) });
  }
  for (const f of files) { // orphaned lamps: the session ended, or its heartbeat was pruned
    if (!f.endsWith('.lamp') || seen.has(f.slice(0, -5))) continue;
    try { const p = path.join(dir, f); if (now - fs.statSync(p).mtimeMs > BOARD_STALE_MS) fs.unlinkSync(p); } catch {}
  }
  out.sort((a, b) => (LAMPS[a.lampKey].rank - LAMPS[b.lampKey].rank) || ((b.e.ts || 0) - (a.e.ts || 0)));
  return out;
}
function rowLabel(r) { return cleanLabel(r.e.name, 32) || cleanLabel(r.e.project, 32) || r.sid.slice(0, 8); }
// one frame of the board, as a single string ending in a newline, so --watch writes it in one go
function boardFrame(rows, now, useColor) {
  const dim = (s) => (useColor ? c(K.dim, s) : s);
  const L = ['CCRig v' + VERSION + ' session board'];
  if (CONFIG.sessionBoard !== true) L.push('  (The session board is off. Turn it on with  ccrig board on', '   so your sessions show up here.)');
  L.push('');
  if (!rows.length) { L.push('  No sessions are active right now.'); return L.join('\n') + '\n'; }
  L.push(dim('    ' + BOARD_COLS.map(([n, w]) => padCell(n, w)).join(' ') + ' updated'));
  for (const r of rows) {
    const e = r.e, lp = LAMPS[r.lampKey];
    // every field is re-sanitized on the way out: a record can predate the sanitizer or be hand-written
    const vals = [
      lp.word + (r.lampKey === 'blocked' && r.lamp && r.lamp.why ? ' ' + cleanLabel(r.lamp.why, 6) : ''),
      rowLabel(r),
      cleanLabel(e.project, 32),
      cleanLabel((typeof e.profile === 'string' ? e.profile : '').replace(/^\.?claude-?/, ''), 20) || 'default',
      cleanLabel(String(e.model == null ? '' : e.model).split(/[\s(]/)[0], 20),
      '5h ' + Math.round(e.session || 0) + '% · 7d ' + Math.round(e.weekly || 0) + '%',
    ];
    const age = Math.round(boardAge(now, e.ts) / 1000);
    // the age cell is padded like every other one, so no record can widen the frame and desync
    // the in-place redraw's cursor arithmetic
    L.push('  ' + (useColor ? c(K[lp.color], lp.glyph) : lp.glyph) + ' ' +
      BOARD_COLS.map(([, w], i) => padCell(vals[i], w)).join(' ') + ' ' +
      padCell((age < 60 ? age + 's' : Math.round(age / 60) + 'm') + ' ago', 8));
  }
  const nBlocked = rows.filter((r) => r.lampKey === 'blocked').length;
  const nLive = rows.filter((r) => r.lampKey !== 'idle').length;
  const nIdle = rows.length - nLive;
  L.push('');
  L.push('  ' + nLive + ' live ' + plural(nLive, 'session') + (nIdle ? ', ' + nIdle + ' idle' : '') +
    (nBlocked ? ', ' + nBlocked + ' waiting on you' : '') + '.');
  return L.join('\n') + '\n';
}
// which rows deserve a desktop ping this tick. Pure, so the dedupe is testable: one ping per
// blocked STAMP, never one per poll. Keyed on `at` rather than `since`, because a second
// permission prompt in the same chain carries `since` forward, and the sub-second self-healed
// frame between the two is easy for a 2s poll to miss: keying on `since` would swallow that ping.
function lampPings(rows, seen, silent) {
  const out = [];
  for (const r of rows) {
    if (r.lampKey !== 'blocked') { seen.delete(r.sid); continue; }
    const key = (r.lamp && r.lamp.at) || 0;
    if (seen.get(r.sid) === key) continue;
    seen.set(r.sid, key);
    if (!silent) out.push(r);
  }
  return out;
}
// --board --watch: redraw in place until Ctrl+C, and ping when a session starts waiting on you.
// Foreground only, and it writes no pid file, so --status / --disarm / --purge never see it as an
// auto-resume watcher. Nothing here is a hidden daemon.
function runBoardWatch() {
  const ms = Math.max(250, parseInt(process.env.CCBSL_BOARD_INTERVAL_MS, 10) || 2000);
  const maxTicks = parseInt(process.env.CCBSL_BOARD_TICKS, 10) || 0; // test hook: quit after N frames
  const tty = !!(process.stdout && process.stdout.isTTY);
  const useColor = tty && !process.env.NO_COLOR;
  // An in-place redraw needs a frame that cannot wrap, so the width is re-checked EVERY tick, not
  // once: a window dragged narrower mid-watch would wrap each row onto two terminal lines while the
  // cursor-up count still assumed one, and the board would walk down the screen forever.
  const wideEnough = () => tty && (getWidth() - CONFIG.reserveCols) >= BOARD_FRAME_COLS;
  let inPlace = wideEnough();
  const seen = new Map();
  let prevLines = 0, n = 0, done = false;
  const showCursor = () => { if (inPlace) { try { process.stdout.write('\x1b[?25h'); } catch {} } };
  const bye = () => { if (done) return; done = true; showCursor(); try { process.stdout.write('\n'); } catch {} process.exit(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye); process.on('exit', showCursor);
  // Ctrl+Z: give the shell its cursor back, and redraw cleanly on fg
  if (process.platform !== 'win32') {
    process.on('SIGTSTP', () => { showCursor(); process.kill(process.pid, 'SIGSTOP'); });
    process.on('SIGCONT', () => { if (inPlace) { try { process.stdout.write('\x1b[?25l'); } catch {} } prevLines = 0; });
  }
  if (inPlace) process.stdout.write('\x1b[?25l');
  const tick = () => {
    if (done) return;
    const wide = wideEnough();
    if (wide !== inPlace) { // the window was resized: drop the stale cursor math, restart cleanly
      if (inPlace) { try { process.stdout.write('\x1b[?25h'); } catch {} } else { try { process.stdout.write('\x1b[?25l'); } catch {} }
      inPlace = wide; prevLines = 0;
    }
    const now = Date.now();
    const rows = boardRows(now);
    if (CONFIG.boardNotify !== false) {
      for (const r of lampPings(rows, seen, n === 0)) { // the first frame seeds silently: no ping storm
        notify('Claude Code is waiting on you', rowLabel(r) + ' needs a decision to continue.');
      }
    }
    const lines = boardFrame(rows, now, useColor).split('\n');
    let buf = '';
    // a frame taller than the terminal: cursor-up stops at the top row, so redraw from home instead
    if (inPlace && process.stdout.rows && lines.length >= process.stdout.rows) {
      buf = '\x1b[H\x1b[2J' + lines.join('\n'); prevLines = 0;
    } else if (inPlace) {
      if (prevLines) buf += '\x1b[' + prevLines + 'A';   // back to the top of the last frame
      buf += lines.map((l) => l + '\x1b[K').join('\n');  // clear each line as it is drawn: no wipe, no flicker
      if (lines.length - 1 < prevLines) buf += '\x1b[J'; // the frame shrank: clear what is left below
      prevLines = lines.length - 1;
    } else buf = lines.join('\n');
    process.stdout.write(buf);
    n++;
    if (maxTicks && n >= maxTicks) return bye();
    setTimeout(tick, ms);
  };
  tick();
}
function runBoard(watch) {
  if (watch) return runBoardWatch();
  const now = Date.now();
  process.stdout.write(boardFrame(boardRows(now), now, !!(process.stdout && process.stdout.isTTY) && !process.env.NO_COLOR));
  process.exit(0);
}
// --sessions: recent sessions in this profile, newest first, with the resume command
function runSessions() {
  // scan EVERY profile, not just the active one: a session you want back may live under a different
  // profile (personal vs work). Each row is labelled with its profile and its resume command pins it.
  const profiles = detectProfiles();
  const rows = [];
  for (const cfgDir of profiles) {
    const base = path.join(cfgDir, 'projects');
    let projs; try { projs = fs.readdirSync(base); } catch { continue; }
    for (const proj of projs) {
      const pdir = path.join(base, proj);
      let files; try { files = fs.readdirSync(pdir); } catch { continue; }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        const p = path.join(pdir, f);
        try { const st = fs.statSync(p); rows.push({ sid: f.replace(/\.jsonl$/, ''), path: p, size: st.size, mtime: st.mtimeMs, cfgDir }); } catch {}
      }
    }
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  const multi = profiles.length > 1;
  process.stdout.write('CCRig v' + VERSION + ' recent sessions across ' + profiles.length + ' ' + plural(profiles.length, 'profile') + '\n\n');
  if (!rows.length) { process.stdout.write('  No recent sessions found.\n'); process.exit(0); }
  const now = Date.now();
  for (const r of rows.slice(0, 15)) {
    // the head gives the folder and a label: Claude Code's own summary line when it wrote one, else the
    // first thing you asked. Only then the tail, whose last turns are often all tool results.
    let cwd = '', summary = '', first = '';
    for (const line of readHead(r.path, 65536).split('\n')) { // cwd may not be on the very first line; a big first record still yields it
      if (!line) continue; let o; try { o = JSON.parse(line); } catch { continue; }
      if (!o || typeof o !== 'object') continue;
      if (!cwd) cwd = o.cwd || (o.workspace && o.workspace.current_dir) || '';
      if (!summary && o.type === 'summary' && typeof o.summary === 'string') summary = o.summary;
      if (!first) first = humanText(o);
      if (cwd && summary) break;
    }
    const req = cleanLabel(summary || first || latestUserText(r.path) || '', 48) || '(no first request found)';
    const ageM = Math.round((now - r.mtime) / 60000);
    const age = ageM < 60 ? ageM + 'm' : ageM < 1440 ? Math.round(ageM / 60) + 'h' : Math.round(ageM / 1440) + 'd';
    const sz = r.size > 1e6 ? (r.size / 1e6).toFixed(1) + 'MB' : Math.round(r.size / 1e3) + 'KB';
    const prof = multi ? pad('[' + profileLabel(r.cfgDir) + ']', 11) + ' ' : '';
    process.stdout.write('  ' + pad(age + ' ago', 8) + ' ' + prof + pad(sz, 7) + ' ' + pad(path.basename(cwd) || '?', 16) + '  ' + req + '\n');
    process.stdout.write('    ' + resumeCmdLine(r.cfgDir, cwd, r.sid) + (cwd ? '' : "   (run this from the project's folder)") + '\n');
  }
  process.exit(0);
}
// one mode at a time: silently ignoring the second flag misleads the user. This gate sits ABOVE
// the one-shot dispatch so a combined command (e.g. `--purge --install`) is rejected, not half-run.
// --hook/--watch are installer-wired internals, never user-typed, so they are exempt.
const EXCLUSIVE = ['--install', '--install-guardian', '--uninstall', '--uninstall-guardian', '--doctor', '--config', '--demo', '--selftest', '--mode', '--autopilot', '--keep-working', '--board', '--sessions', '--status', '--disarm', '--purge', '--options', '--update', '--check-update', '--whatsnew', '--dismiss-update', '--name', '--collapse', '--expand', '--toggle', '--fetch-fable', '--mod-look', '--mod-config'];
const picked = EXCLUSIVE.filter((m) => argv.includes(m));
if (picked.length > 1) {
  process.stdout.write('pick one of: ' + picked.join(', ') + '\n');
  process.exit(1);
}

// --mod-look: the Claude Code mod's one read in a session whose status line ccrig init wired (no render there)
if (argv.includes('--mod-look')) { process.stdout.write(JSON.stringify({ v: VERSION, ...modLook() })); return; }
if (argv.includes('--mod-config')) { process.stdout.write(JSON.stringify({ config: CONFIG_PATH })); return; } // the file this run reads and writes, for the mod
if (argv.includes('--hook')) { let inp = {}; try { inp = JSON.parse(fs.readFileSync(0, 'utf8')); } catch {} runHook(argv[argv.indexOf('--hook') + 1], inp); }
// `--board --watch` is the board's own redraw loop, not the auto-resume watcher, so --board wins here
if (argv.includes('--watch') && !argv.includes('--board')) { runWatch(argv[argv.indexOf('--watch') + 1]); return; }
if (argv.includes('--status')) runStatus();
if (argv.includes('--disarm')) {
  const v = argv[argv.indexOf('--disarm') + 1];
  // a bare `--disarm` (no value) disarms all; a value must be a real session id, never another flag
  if (v !== undefined && (v.startsWith('--') || !SID_RE.test(v))) { process.stdout.write('usage: --disarm [session-id]\n'); process.exit(1); }
  runDisarm(v);
}
if (argv.includes('--purge')) runPurge();
// --name <label>: the board label for this project (the current folder), saved under ~/.ccrig/names/ and
// never inside the project, so a named repo does not read as dirty. Written by node, so /ccrig:name needs
// no Write tool call at all.
if (argv.includes('--name')) {
  const label = cleanLabel(argv.slice(argv.indexOf('--name') + 1).join(' '), 18);
  if (!label) { process.stdout.write('usage: --name <label>   (up to 18 characters; run it in the project folder)\n'); process.exit(1); }
  const dir = process.cwd(), f = nameFile(dir);
  if (!writeJsonAtomic(f, { dir, label })) { process.stdout.write('could not save the label to ' + f + '\n'); process.exit(1); }
  process.stdout.write('ok  board label -> ' + label + '  for ' + dir + '\n   (saved in ' + namesDir() + ', not in the project)\n');
  if (fs.existsSync(path.join(dir, '.claude', 'ccrig-name'))) process.stdout.write('   ' + path.join(dir, '.claude', 'ccrig-name') + ' is from an older version and no longer needed; delete it if you like.\n');
  process.exit(0);
}
// `--board on|off` is a setter, handled with the others below (it rewires hooks, which are defined later)
const BOARD_SET = argv.includes('--board') && ['on', 'off'].includes(argv[argv.indexOf('--board') + 1]);
if (argv.includes('--board') && !BOARD_SET) { runBoard(argv.includes('--watch')); return; } // watch mode returns to its timer loop
if (argv.includes('--sessions')) runSessions();
// a corporate root CA often lives only in the OS store; the background check already trusts it, so a
// typed --update / --check-update re-runs itself the same way (Node 22.15+ reads NODE_USE_SYSTEM_CA)
if ((argv.includes('--check-update') || argv.includes('--update') || argv.includes('--fetch-fable')) && !process.env.NODE_USE_SYSTEM_CA) {
  const r = require('child_process').spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: Object.assign({}, process.env, { NODE_USE_SYSTEM_CA: '1' }) });
  process.exit(r.status == null ? 1 : r.status);
}
if (argv.includes('--fetch-fable')) { runFetchFable(); return; } // async: exits in its callback
if (argv.includes('--check-update')) { runCheckUpdate(); return; } // async: exits in its callback
if (argv.includes('--update')) { runUpdate(); return; }             // async: exits in its callback
if (argv.includes('--whatsnew')) runWhatsnew();
if (argv.includes('--dismiss-update')) runDismissUpdate();

// ---- --options: print every current setting + its choices (human + agent readable) ----
function runOptions() {
  const box = (v) => (v === false ? '[ ]' : (v === 'auto' ? '[a]' : '[x]'));
  const S = CONFIG.show, tu = CONFIG.thresholds.usage, tc = CONFIG.thresholds.context;
  const order = Array.isArray(CONFIG.order) ? CONFIG.order : DEFAULT_ORDER;
  const labels = CONFIG.profileLabels || {};
  let o = 'CCRig v' + VERSION + ' options\n';
  o += 'config file: ' + CONFIG_PATH + (fs.existsSync(CONFIG_PATH) ? '' : '  (not present: using defaults)') + '\n\n';
  o += 'display mode:   ' + CONFIG.mode + '        choices: ' + MODES.join(' | ') + '\n';
  o += 'reset style:    ' + CONFIG.resetStyle + '        choices: auto (the locale\'s clock) | clock | clock24 | relative\n';
  o += 'glyphs:         ' + CONFIG.glyphs + '      choices: unicode | ascii (for a font without box drawing)\n';
  o += 'ambiguous width: ' + CONFIG.ambiguousWidth + '       auto | narrow | wide  (box-drawing glyphs counted as ' + (AMBIG_WIDE ? '2 cells' : '1 cell') + ' now)\n';
  o += 'look:           ' + CONFIG.style + '        choices: ' + STYLES.join(' | ') + '   (rule line: ' + (CONFIG.rule !== false ? 'on' : 'off') + ')\n';
  o += 'section:        ' + (isCollapsed() ? 'collapsed' : 'expanded') + '        ccrig collapse | expand | toggle  (/ccrig:toggle in a session)\n';
  o += 'resume tickets: ' + (CONFIG.resumeTickets === false ? 'off' : 'on') + '\n';
  o += 'update check:   ' + (CONFIG.updateCheck === false ? 'off' : 'on') + '        once/day background check for a newer version\n';
  o += 'git cache:      ' + (CONFIG.gitCacheMs || 0) + 'ms\n';
  o += 'session board:  ' + (CONFIG.sessionBoard === true ? 'on' : 'off') + '        --board lists every session with a blocked/working/done/idle lamp (ccrig board on|off)\n';
  o += '  done decay:    ' + Math.round(boardDecayMs() / 60000) + 'm       how long a finished session stays green before it goes grey\n';
  o += '  blocked ping:  ' + (CONFIG.boardNotify === false ? 'off' : 'on') + '        desktop ping when a session watched by --board --watch starts waiting on you\n';
  o += '\nguardian (needs --install-guardian to wire the hooks):\n';
  o += '  keep-working:  ' + (cfgKeepWorking() ? 'on' : 'off') + '        keep the session working while todos remain\n';
  o += '  autopilot:     ' + cfgAutopilot() + '        off | notify | resume (auto-relaunch at reset)\n';
  o += '  autopilot buf: ' + (typeof CONFIG.autopilotBuffer === 'number' ? CONFIG.autopilotBuffer : 45) + 's       wait past a reset before relaunching\n';
  o += '  weekly resume: ' + (CONFIG.autopilotWeekly === true ? 'on' : 'off') + '        also auto-relaunch after the 7-day window\n';
  o += '  failover:      ' + (CONFIG.autopilotFailover === true ? 'on' : 'off') + '        continue on a profile with headroom instead of waiting\n';
  o += '  bypass perms:  ' + (CONFIG.autopilotBypassPermissions === true ? 'on' : 'off') + '        the unattended auto-resume relaunch skips permission prompts\n';
  o += '  forecast:      ' + (CONFIG.forecast === false ? 'off' : 'on') + '        predictive time-to-limit + pace in the bar\n';
  o += '  ledger:        ' + (CONFIG.ledger === false ? 'off' : 'on') + '        share this profile\'s usage for cross-profile hints\n\n';
  o += 'segments  ([x] on  [ ] off  [a] auto;  normal mode honors these, minimal/expanded override):\n';
  for (const n of order) o += '  ' + box(S[n]) + ' ' + n + '\n';
  o += '\nthresholds (percent of the window used):\n';
  o += '  context: green<=' + tc.green + '  yellow<' + tc.yellow + '  red>=' + tc.yellow + '\n';
  o += '  (ctx is Claude Code\'s own figure: how full the context is against the point where it auto-compacts)\n';
  o += '  usage:   green<=' + tu.green + '  yellow until warn, then red;  warn>=' + (tu.warn != null ? tu.warn : 90) + '  critical>=' + (tu.critical != null ? tu.critical : 98) + '\n';
  o += '\nprofile labels: ' + (Object.keys(labels).length ? JSON.stringify(labels) : '(none set; derived from dir names)') + '\n';
  o += '\nmore:\n';
  o += '  claudeBin:            ' + claudeBin() + '   the claude auto-resume relaunches\n';
  o += '  continuousCheckpoint: ' + (CONFIG.continuousCheckpoint !== false) + '   refresh the checkpoint every ~10s near a limit\n';
  o += '  downgradeAlert:       ' + (CONFIG.downgradeAlert !== false) + '   flag when Claude Code moves the session to another model by itself\n';
  o += '  fableLimit:           ' + (CONFIG.fableLimit === true) + '   show Fable\'s weekly limit (a background call to Anthropic with your sign-in)\n';
  o += '  reinjectOnCompact:    ' + JSON.stringify(CONFIG.reinjectOnCompact) + '   re-include a rules file after a compaction (true = CLAUDE.md)\n';
  o += '  autoUpdate:           ' + (CONFIG.autoUpdate === true) + '   install new releases from the daily check\n';
  o += '  updatePubkey:         ' + (updatePubkey() ? 'pinned (signed updates required)' : 'none (TLS-only)') + '\n';
  o += '  reserveCols:          ' + CONFIG.reserveCols + '   columns kept free at the right edge, on top of the ' + hostMargin() + ' Claude Code keeps\n';
  o += '  color:                ' + (JSON.stringify(CONFIG.color) === JSON.stringify(DEFAULTS.color) ? 'defaults' : 'custom') + '   ANSI color numbers per role (see the example config)\n';
  o += '\nchange it:\n';
  o += '  in a Claude Code session:   /statusline-config\n';
  o += '  set a mode:                 node "' + __filename + '" --mode <' + MODES.join('|') + '>\n';
  o += '  interactive (a terminal):   node "' + __filename + '" --config\n';
  o += '  or edit:                    ' + CONFIG_PATH + '\n';
  process.stdout.write(o);
  process.exit(0);
}
if (argv.includes('--options')) runOptions();

// ---- push-button install: wire settings.json to this file, backup first ----
function settingsPathOf(dir = CFG) { return path.join(dir, 'settings.json'); }
function isPlainObject(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
// state: 'missing' | 'unreadable' (permissions) | 'invalid' (unparseable) | 'notObject' (an array/number/null) | 'ok'
function readSettingsRaw(dir = CFG) {
  const sp = settingsPathOf(dir);
  if (!fs.existsSync(sp)) return { state: 'missing', value: null };
  let txt, v;
  try { txt = fs.readFileSync(sp, 'utf8'); } catch (e) { return { state: 'unreadable', value: null, code: e.code }; }
  try { v = parseJsonText(txt); } catch { return { state: 'invalid', value: null }; }
  return isPlainObject(v) ? { state: 'ok', value: v } : { state: 'notObject', value: null };
}
function backupSettings(dir = CFG) {
  const sp = settingsPathOf(dir);
  if (!fs.existsSync(sp)) return null;
  const bak = sp + '.bak';
  // protect a pristine pre-CCRig backup: if a .bak exists that predates us (no statusline.js reference),
  // don't clobber it — write the current content to .bak.1 instead, so a user's original custom bar
  // survives repeated installs/guardian-installs.
  try {
    if (fs.existsSync(bak) && !/statusline\.js/.test(fs.readFileSync(bak, 'utf8'))) {
      const bak1 = sp + '.bak.1'; fs.copyFileSync(sp, bak1); return bak1;
    }
  } catch {}
  fs.copyFileSync(sp, bak); return bak;
}
// The commands CCRig installs into <dir>/commands so they appear natively in the Claude Code `/`
// menu: `/ccrig` (a hub) and focused `/ccrig:<name>` actions, plus `/statusline-config` (kept for
// backward compatibility). The script path is baked into each, so they work whether CCRig was
// installed from npm or as a single file.
function slashCommandDir(dir = CFG) { return path.join(dir, 'commands'); }
function slashCommandPath(dir = CFG) { return path.join(slashCommandDir(dir), 'statusline-config.md'); }
// every command file CCRig owns, so --uninstall can remove them all cleanly
function ccrigCommandFiles(dir = CFG) {
  const d = slashCommandDir(dir);
  return ['statusline-config.md', 'ccrig.md', path.join('ccrig', 'config.md'), path.join('ccrig', 'status.md'),
    path.join('ccrig', 'sessions.md'), path.join('ccrig', 'doctor.md'), path.join('ccrig', 'update.md'),
    path.join('ccrig', 'name.md'), path.join('ccrig', 'toggle.md')].map((f) => path.join(d, f));
}
// the interactive config menu, shared by /statusline-config and /ccrig:config
function configMenuDoc(sl) {
  return [
    '---',
    'description: Open an interactive menu to configure your CCRig status line',
    'argument-hint: "[optional: a change to apply directly, e.g. minimal mode]"',
    '---',
    '',
    'Open an INTERACTIVE MENU so the user configures their CCRig by',
    'picking options, not by typing free text. The script is:',
    '',
    '    ' + sl,
    '',
    'Drive every choice with the AskUserQuestion tool (it renders as a selectable menu',
    'in the Claude Code CLI). Do not dump walls of text; surface values inside the menus.',
    '',
    '1. Read the current settings: run `node "' + sl + '" --options` (parse it, do not paste it all).',
    '2. If arguments were given below, apply that directly and skip to step 5. Otherwise open the',
    '   MAIN MENU with AskUserQuestion, header "Status line", question "What do you want to change?",',
    '   options (put the current value in each description):',
    '     - Display mode        (minimal / normal / expanded)',
    '     - Toggle a segment    (turn any segment on or off)',
    '     - Reset time style    (auto / clock / clock24 / relative)',
    '     - Resume tickets      (on / off)',
    '     - Thresholds          (warn %, critical %, color cutoffs)',
    '     - Show current + preview',
    '   (AskUserQuestion always adds an "Other" free-text choice; the user can use it.)',
    '3. Drill in with a follow-up AskUserQuestion menu for the pick, e.g. mode -> minimal/normal/expanded;',
    '   "Toggle a segment" -> a menu of the segments with their on/off state, then which way to set it.',
    '4. Apply the change:',
    '     - Display mode: `node "' + sl + '" --mode <minimal|normal|expanded>`',
    '     - Anything else: edit ' + CONFIG_PATH + ', deep-merging ONLY the keys',
    '       being changed and keeping valid JSON. Never edit statusline.js.',
    '5. Verify with `node "' + sl + '" --doctor` (must pass) and show a fresh `node "' + sl + '" --demo`.',
    '6. Ask with AskUserQuestion "Change something else?" (Yes -> back to the main menu; Done -> stop).',
    '   Loop until the user is done.',
    '7. Briefly summarize what changed. Changes apply live within a couple seconds; no restart.',
    '',
    '$ARGUMENTS',
    '',
  ].join('\n');
}
// a "run one CCRig command and present the result nicely" slash command
function actionDoc(desc, sl, flag, instruction) {
  return ['---', 'description: ' + desc, 'allowed-tools: Bash(node:*)', '---', '', instruction, '',
    '!`node "' + sl + '" ' + flag + '`', ''].join('\n');
}
// /ccrig:name - label THIS project's sessions on the board (writes the file the board reads)
function nameDoc(sl) {
  return ['---', 'description: Name this session so it is easy to spot on the CCRig board',
    'argument-hint: "[the label, for example billing refactor]"',
    'allowed-tools: Bash(node:*)', '---', '',
    'Give this work a short label for the CCRig session board (`node "' + sl + '" --board`).', '',
    'If a label is given below, use it. Otherwise suggest one from what we are working on and confirm it with me first.',
    'Save it by running, from the project root:  node "' + sl + '" --name "<label>"',
    'Keep it plain text, one line, 18 characters at most (the board column width).',
    'Then tell me it applies to every session in this project (it is saved outside the project, so git does not see it), and that setting CCRIG_SESSION_NAME in a',
    'shell overrides it for that one session.', '',
    '$ARGUMENTS', '',
  ].join('\n');
}
// write the whole /ccrig command suite (+ the legacy /statusline-config). Returns the config path
// (a truthy command path) so the caller can report that commands were added; null on failure.
function writeSlashCommands(dir = CFG) {
  try {
    const d = slashCommandDir(dir);
    const sl = __filename;
    fs.mkdirSync(d, { recursive: true });
    const cfg = configMenuDoc(sl);
    fs.writeFileSync(path.join(d, 'statusline-config.md'), cfg);
    // the mod's /ccrig answers at once with no Claude turn; a markdown /ccrig beside it would only collide
    if (modFresh(modMarker())) return path.join(d, 'statusline-config.md');
    fs.mkdirSync(path.join(d, 'ccrig'), { recursive: true });
    fs.writeFileSync(path.join(d, 'ccrig', 'config.md'), cfg);
    fs.writeFileSync(path.join(d, 'ccrig', 'status.md'), actionDoc('Show your CCRig guardian status (auto-resume watchers)', sl, '--status',
      'Run the command below and give me a short, plain summary of my CCRig guardian status: which sessions are watched for auto-resume and when they will fire. If nothing is armed, say so.'));
    fs.writeFileSync(path.join(d, 'ccrig', 'sessions.md'), actionDoc('List your recent Claude Code sessions and how to resume each', sl, '--sessions',
      'Run the command below and show me my recent Claude Code sessions as a clean list, each with the exact command to resume it. Do not change anything.'));
    fs.writeFileSync(path.join(d, 'ccrig', 'doctor.md'), actionDoc('Check that your CCRig status line and guardian are healthy', sl, '--doctor',
      'Run the command below and tell me, in plain language, whether my CCRig setup is healthy. If it flags a problem, explain it and the exact fix.'));
    fs.writeFileSync(path.join(d, 'ccrig', 'update.md'), actionDoc('Check whether a newer CCRig is available', sl, '--check-update',
      'Run the command below and tell me whether a newer CCRig is available and how to get it. Do not update anything without asking me first.'));
    fs.writeFileSync(path.join(d, 'ccrig', 'name.md'), nameDoc(sl));
    fs.writeFileSync(path.join(d, 'ccrig', 'toggle.md'), actionDoc('Collapse or expand the CCRig section of your status line', sl, '--toggle',
      'The command below has already folded or unfolded the CCRig status line. Reply with one short line saying which (collapsed or expanded), and nothing else.'));
    fs.writeFileSync(path.join(d, 'ccrig.md'), ['---',
      'description: CCRig, your Claude Code status line and usage-limit guardian',
      'argument-hint: "[status | sessions | doctor | update | config | name | toggle]"',
      'allowed-tools: Bash(node:*)',
      '---', '',
      "You are helping with CCRig, the user's Claude Code status line and usage-limit guardian.",
      'If an argument is given below, do that action (status, sessions, doctor, update, config, name, or toggle, which folds the bar).',
      'Otherwise, run the status check below, tell the user in a line or two what CCRig is doing right',
      'now, and list what they can run next: /ccrig:status, /ccrig:sessions, /ccrig:doctor,',
      '/ccrig:update, /ccrig:config, /ccrig:name, and /ccrig:toggle (collapse or expand the bar).', '',
      '!`node "' + sl + '" --status`', '',
      '$ARGUMENTS', '',
    ].join('\n'));
    return path.join(d, 'statusline-config.md');
  } catch { return null; }
}
// wire ONE profile. Returns a result the caller reports; never exits, never throws for a
// bad settings.json (so one broken profile can't block the others).
const REFRESH = !!process.env.CCBSL_REFRESH;
// seconds between status line redraws while nothing happens. 5 keeps the clock and git current; 2 cost an
// idle session a Node start (and on Windows a Git Bash start) every 2 seconds for no visible change.
const STATUS_REFRESH_SECS = 5;
function installStatusLineInto(dir, withGuardian) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const sp = settingsPathOf(dir);
    const raw = readSettingsRaw(dir);
    if (raw.state === 'unreadable') return { dir, sp, err: 'settings.json cannot be read (' + raw.code + '); check who owns it (a `sudo claude` run can leave it root-owned)' };
    if (raw.state === 'invalid') return { dir, sp, err: 'settings.json is not valid JSON (fix or delete it, then re-run)' };
    if (raw.state === 'notObject') return { dir, sp, err: 'settings.json is not a JSON object (fix it, then re-run)' };
    const settings = raw.value || {};
    // announce (and via backupSettings, preserve) a foreign status line we are about to replace
    const prevSl = isPlainObject(settings.statusLine) && typeof settings.statusLine.command === 'string' ? settings.statusLine.command : '';
    const replacedForeign = (prevSl && !isOurCmd(prevSl)) ? prevSl : null;
    const bak = backupSettings(dir);
    // Claude Code redraws the bar on every message anyway; the interval only covers the clock and git
    // between messages, and each tick is a Node start (on Windows a Git Bash start too)
    settings.statusLine = { type: 'command', command: ourCommand(''), refreshInterval: STATUS_REFRESH_SECS };
    // an install puts the bar back on its own terms; a Git Bash pause saved before it no longer applies
    try { fs.unlinkSync(pausedFile(dir)); } catch {}
    // The guardian is on by default (SessionStart restore + PreCompact + Stop hooks); --no-guardian
    // installs the bar only. The autopilot MODE (notify vs resume) is config, defaulting to notify.
    // An npm update (postinstall) or a standalone --update runs in REFRESH mode: it re-points a guardian
    // that is already wired at this copy, and never adds or removes one. A --no-guardian you typed takes
    // the guardian out, so "just the bar" is true.
    const hadGuardian = GUARD_EVENTS.some(([Ev, slug]) => isPlainObject(settings.hooks) && Array.isArray(settings.hooks[Ev]) && settings.hooks[Ev].some((g) => groupHasSlug(g, slug)));
    let strippedGuardian = false;
    if (withGuardian || (REFRESH && hadGuardian)) addGuardianHooks(settings);
    else if (hadGuardian) { settings.hooks = stripGuardianHooks(settings.hooks).hooks || {}; strippedGuardian = true; }
    addBoardHooks(settings); // the board lamps follow sessionBoard, with or without the guardian
    if (!writeJsonAtomic(sp, settings)) throw new Error('could not save ' + sp + '; it was left unchanged');
    JSON.parse(fs.readFileSync(sp, 'utf8')); // round-trip validate
    const cmd = writeSlashCommands(dir);
    return { dir, sp, bak, cmd, replacedForeign, guardian: !!withGuardian || (REFRESH && hadGuardian), strippedGuardian, hooksOff: settings.disableAllHooks === true };
  } catch (e) { return { dir, sp: settingsPathOf(dir), err: e.message }; }
}
function refuseModCopy() {
  if (installKind() !== 'mod') return;
  process.stdout.write(MOD_REFUSAL + '\nFor a status line under the prompt, install with npm:  npm install -g ccrig && ccrig init\n');
  process.exit(1);
}
function runInstall() {
  refuseModCopy();
  // By default wire EVERY profile on this machine, so a work + personal setup never ends
  // up with the bar on only one. --this-profile scopes it to the active CLAUDE_CONFIG_DIR.
  const thisOnly = argv.includes('--this-profile');
  const withGuardian = !argv.includes('--no-guardian'); // guardian is on by default; --no-guardian = bar only
  const profiles = thisOnly ? [CFG] : detectProfiles();
  forgetProfileCount(); // the profile badge counts afresh on the next render
  const results = profiles.map((d) => installStatusLineInto(d, withGuardian));
  const okd = results.filter((r) => !r.err);
  const failed = results.filter((r) => r.err);
  for (const r of okd) {
    process.stdout.write('Set up the status line for the ' + profileLabel(r.dir) + ' profile.  (' + r.sp + ')'
      + (r.bak ? '  A backup was saved first.' : '') + '\n');
    if (r.replacedForeign) process.stdout.write('  Replaced the status line that was there before' + (r.bak ? ' (the old one is in the backup)' : '') + '.\n');
    if (r.strippedGuardian) process.stdout.write('  Took the guardian hooks out of it (--no-guardian).\n');
    if (r.hooksOff) process.stdout.write('  Note: "disableAllHooks" is true in this profile, so Claude Code runs neither the bar nor any hook until you turn it off (/hooks).\n');
  }
  const mm = modMarker();
  if (modFresh(mm)) process.stdout.write('The CCRig mod is active (v' + mm.v + ' at ' + mm.root + '), so /ccrig stays the mod\'s and the band above the prompt now shows only limit alerts. Set the band to "always" in /config for the full bar there.\n');
  else if (okd.some((r) => r.cmd)) process.stdout.write('Added the /ccrig commands to Claude Code: /ccrig, /ccrig:status, /ccrig:sessions, /ccrig:doctor, /ccrig:update, /ccrig:config, and /ccrig:name.\n');
  for (const r of failed) process.stdout.write('Could not set up the ' + profileLabel(r.dir) + ' profile (' + r.sp + '): ' + r.err + '\n');
  if (!thisOnly) for (const d of markerlessClaudeDirs()) {
    const how = resumeShell() === 'powershell'
      ? "$env:CLAUDE_CONFIG_DIR='" + d.replace(/'/g, "''") + "'; node \"" + __filename + "\" --install --this-profile; Remove-Item Env:CLAUDE_CONFIG_DIR"
      : 'CLAUDE_CONFIG_DIR=' + shellQuote(d) + ' node "' + __filename + '" --install --this-profile';
    process.stdout.write('Skipped the ' + profileLabel(d) + ' profile: it has no Claude settings yet (log in to it once first). To set it up, run:  ' + how + '\n');
  }
  if (!okd.length) { process.stdout.write('Setup did not finish: no profile could be set up. Run --doctor to see what is wrong.\n'); process.exit(1); }
  if (!thisOnly && profiles.length > 1) {
    // honest summary: only claim "all profiles" when nothing was skipped. Exit stays 0 on a partial
    // success so the one-line curl installer's `&&` chain is not broken.
    process.stdout.write('\nSet up ' + okd.length + ' of ' + profiles.length + ' ' + plural(profiles.length, 'profile')
      + (failed.length ? '. ' + failed.length + ' could not be set up; fix ' + (failed.length === 1 ? 'it' : 'them') + ' and run again.' : '. All your Claude profiles now show the bar.')
      + ' (Add --this-profile to set up just one.)\n');
  }
  // native profile switcher per platform: bash/zsh get claude-profiles.sh, PowerShell gets the .ps1
  const helperSh = path.join(__dirname, 'claude-profiles.sh');
  const helperPs = path.join(__dirname, 'claude-profiles.ps1');
  if (process.platform === 'win32') {
    if (fs.existsSync(helperPs)) process.stdout.write('To switch accounts in PowerShell:  . "' + helperPs + '"\n');
    if (fs.existsSync(helperSh)) process.stdout.write('To switch accounts in Git Bash:  source "' + helperSh.replace(/\\/g, '/') + '"\n');
  } else if (fs.existsSync(helperSh)) {
    process.stdout.write('To switch accounts from your shell:  source "' + helperSh + '"\n');
  }
  process.stdout.write('\nPreview it now:  node "' + __filename + '" --demo\n');
  if (withGuardian) {
    // wiring the guardian hooks turns an autopilot left "off" (by --uninstall-guardian) back to notify
    if (cfgAutopilot() === 'off') { CONFIG.autopilot = 'notify'; saveConfig(); }
    if (cfgAutopilot() === 'resume') process.stdout.write('The guardian is on (autopilot: resume): at a usage limit it checkpoints your work and relaunches the session on its own at the reset.\n');
    else {
      process.stdout.write('The guardian is on (autopilot: notify): at a usage limit it checkpoints your work, keeps that checkpoint fresh, saves a resume ticket, and sends a desktop ping. It never launches anything unattended.\n');
      process.stdout.write('Go hands-free (auto-relaunch at reset):  node "' + __filename + '" --install-guardian --auto\n');
    }
    process.stdout.write('Prefer just the bar? Reinstall with --no-guardian.\n');
  } else if (REFRESH) {
    process.stdout.write('Refreshed the status line' + (okd.some((r) => r.guardian) ? ' and the guardian hooks' : '') + ' for this copy.\n');
  } else {
    // bar only means no limit side effects either: the render-side checkpoint and ping follow autopilot
    if (!detectProfiles().some(profileHasGuardian) && cfgAutopilot() !== 'off') { CONFIG.autopilot = 'off'; CONFIG.keepWorking = false; saveConfig(); }
    process.stdout.write('Installed the status line only (guardian off). Turn it on any time:  node "' + __filename + '" --install-guardian\n');
  }
  // honest one-line privacy note; the render is zero-network, a once-a-day check is the only exception
  process.stdout.write('Privacy: drawing the bar never uses the network. The only exception is a once-a-day update check, which you can turn off with "updateCheck": false (or NO_UPDATE_NOTIFIER=1).\n');
  process.stdout.write('\nRestart Claude Code once, and you are set. After that, changes to your settings apply live.\n');
  process.exit(0);
}

// ---- hook wiring. 'guardian' hooks power Relentless mode + resume (Features 1, 2, 5); 'board'
// hooks only stamp the session-board lamp, so they are wired while "sessionBoard" is on (with or without
// the guardian) and taken out when it is off: see wantedBoardEvents.
// [ClaudeCodeEvent, cliSlug, group, matcher, timeoutSeconds]
const HOOK_EVENTS = [
  ['Stop', 'stop', 'guardian', '', 0],
  ['SessionStart', 'session-start', 'guardian', '', 0],
  ['PreCompact', 'pre-compact', 'guardian', '', 0],
  ['UserPromptSubmit', 'user-prompt', 'board', '', 5],
  ['Notification', 'notification', 'board', NOTIFY_MATCHER, 5],
  // no timeout on SessionEnd: a settings-file timeout RAISES its shared exit budget, which would
  // make quitting Claude Code feel slower than it does today
  ['SessionEnd', 'session-end', 'board', '', 0],
  // the green "done" lamp needs a Stop hook of its own, or a --no-guardian install never shows it
  ['Stop', 'board-stop', 'board', '', 5],
  // a turn that died on a usage limit. The bar only learns usage from this session's own replies, so a
  // limit another session or a background agent used up arrives with no warning render; this is the
  // signal that catches it. Claude Code 2.1.78 added the event; an older one never gets it wired.
  ['StopFailure', 'stop-failure', 'guardian', 'rate_limit', 0, '2.1.78'],
  // Claude Code's own continue at a usage limit (2.1.234+) tells hooks what it did: it continued the task
  // (`fired`) or the limit reset while the computer slept and it now waits for Enter (`stale`). Either way
  // the open session takes the task back, so an armed watcher must not start a second run of it.
  // `disabled` is left out: Claude Code gave up waiting, so the watcher is still the only resume.
  ['Notification', 'quota-resume', 'guardian', QUOTA_RESUME_MATCHER, 0, '2.1.234'],
  // Claude Code moved the session to another model by itself (a safety fallback, at any usage level), or the user
  // switched: `source` tells them apart, so the downgrade alert is exact on 2.1.251+ and a guess from usage before.
  ['PostModelSwitch', 'model-switch', 'guardian', '', 0, '2.1.251'],
];
// can this Claude Code run the hook? (an entry's 6th field is the first version that has its event)
function hookSupported(e) {
  if (!e[5]) return true;
  const v = process.env.CCRIG_CC_VERSION || ccVersion();
  return !!v && /^\d+\.\d+\.\d+/.test(v) && !semverGt(e[5], v.match(/^\d+\.\d+\.\d+/)[0]);
}
const GUARD_EVENTS = HOOK_EVENTS.filter((e) => e[2] === 'guardian');
const BOARD_EVENTS = HOOK_EVENTS.filter((e) => e[2] === 'board');
function guardianHookCommand(slug) { return ourCommand('--hook ' + slug); }
// The command string settings.json runs. Claude Code runs it through Git Bash, or through PowerShell on
// a Windows machine without Git Bash, and PowerShell reads a QUOTED first token as a string, not a
// program ("Unexpected token"). So on Windows the first token is never quoted: the node path in forward
// slashes when it has no spaces, else plain `node` from PATH. Everywhere, a node on PATH that is the same
// binary wins over the versioned real path, so `brew upgrade node` (a new Cellar dir) does not strand it.
function nodeOnPathOrSelf() {
  const exe = process.execPath;
  let real = exe; try { real = fs.realpathSync(exe); } catch {}
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const p = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    try { if (fs.realpathSync(p) === real) return p; } catch {}
  }
  return exe;
}
function nodeForCommand() {
  const node = nodeOnPathOrSelf();
  if (process.platform !== 'win32') return '"' + node + '"';
  const p = node.replace(/\\/g, '/');
  return /\s/.test(p) ? 'node' : p;
}
// ---- hooks without a shell (Windows) ----
// Claude Code runs a shell-form hook through Git Bash on Windows. When Git Bash's runtime is broken (a
// bad Git for Windows install, or security software hooking it), bash.exe hangs on startup and every hook
// stalls until its timeout. Since Claude Code 2.1.139 a hook can name an executable plus an `args` list
// (exec form), which starts node.exe directly. The status line has no such form, so the Git Bash watchdog
// below covers it. CCRIG_HOOK_FORM=exec|shell overrides the choice (tests, and an escape hatch).
const EXEC_HOOKS_SINCE = '2.1.139';
// Since Claude Code 2.1.234 an open session waits at a claude.ai usage limit and continues the task on its
// own after the reset (autoContinueAtUsageLimit, on by default). --doctor reports it next to auto-resume.
const AUTO_CONTINUE_SINCE = '2.1.234';
function ccVersionFile() { return path.join(CFG, '.ccrig-cc-version'); }
// the Claude Code version the status line last received, so install can tell what the hooks may use
function rememberCcVersion(v) {
  if (typeof v !== 'string' || !/^\d+\.\d+\.\d+/.test(v)) return;
  const want = v.match(/^\d+\.\d+\.\d+/)[0];
  try { if (fs.readFileSync(ccVersionFile(), 'utf8').trim() === want) return; } catch {}
  try { fs.writeFileSync(ccVersionFile(), want + '\n'); } catch { return; }
  CC_VERSION_CACHE = want;
  // once per Claude Code version: hooks wired the shell way move to exec form when it is now allowed,
  // and a wired guardian picks up any hook event this version newly supports (StopFailure at 2.1.78)
  try { migrateHooksToExec(); } catch {}
  try { wireNewGuardEvents(); } catch {}
}
function wireNewGuardEvents() {
  const raw = readSettingsRaw();
  if (raw.state !== 'ok' || !isPlainObject(raw.value.hooks)) return false;
  const hk = raw.value.hooks;
  const has = ([Ev, slug]) => Array.isArray(hk[Ev]) && hk[Ev].some((g) => groupHasSlug(g, slug));
  if (!GUARD_EVENTS.some(has)) return false;                                  // the guardian is not wired here
  if (GUARD_EVENTS.filter(hookSupported).every(has)) return false;            // nothing new to add
  backupSettings();
  addGuardianHooks(raw.value);
  return writeJsonAtomic(settingsPathOf(), raw.value);
}
// Rewire the CCRig hook groups that are already wired (and only those), the way an npm update's refresh
// does, when any of them still runs through Git Bash and this Claude Code can start node directly.
function migrateHooksToExec() {
  if (process.platform !== 'win32' || !hookExecForm()) return false;
  const raw = readSettingsRaw();
  if (raw.state !== 'ok' || !isPlainObject(raw.value.hooks)) return false;
  const hk = raw.value.hooks;
  const ours = (ev) => (Array.isArray(hk[ev[0]]) ? hk[ev[0]] : []).flatMap((g) => (g && Array.isArray(g.hooks) ? g.hooks : []))
    .filter((h) => isGuardianHookCmd(h) && hookSlug(hookText(h)) === ev[1]);
  const wiredGuard = GUARD_EVENTS.some((ev) => ours(ev).length);
  const wiredBoard = BOARD_EVENTS.some((ev) => ours(ev).length);
  if (!HOOK_EVENTS.some((ev) => ours(ev).some((h) => !Array.isArray(h.args)))) return false;
  backupSettings();
  if (wiredGuard) addGuardianHooks(raw.value);
  if (wiredBoard) addBoardHooks(raw.value);
  return writeJsonAtomic(settingsPathOf(), raw.value);
}
// Ask the claude CLI for its version, no shell. On Windows an npm shim runs through node (winLaunch);
// elsewhere the binary starts directly (it may be a native executable, so it is never read as text).
function cliVersion() {
  let cmd, pre = [];
  if (process.platform === 'win32') {
    const L = winLaunch(claudeBin());
    if (!L) return null;
    cmd = L.cmd; pre = L.pre;
  } else {
    const b = claudeBin();
    cmd = path.isAbsolute(b) ? b : findBin(b);
    if (!cmd) return null;
  }
  const r = require('child_process').spawnSync(cmd, pre.concat(['--version']), { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const m = /(\d+\.\d+\.\d+)/.exec(String(r.stdout || ''));
  return m ? m[1] : null;
}
let CC_VERSION_CACHE;
function ccVersion() {
  if (CC_VERSION_CACHE !== undefined) return CC_VERSION_CACHE;
  CC_VERSION_CACHE = null;
  try { const v = fs.readFileSync(ccVersionFile(), 'utf8').trim(); if (/^\d+\.\d+\.\d+$/.test(v)) return (CC_VERSION_CACHE = v); } catch {}
  // never rendered under this profile yet: ask the CLI itself
  try { const v = cliVersion(); if (v) CC_VERSION_CACHE = v; } catch {}
  return CC_VERSION_CACHE;
}
function hookExecForm() {
  const f = process.env.CCRIG_HOOK_FORM;
  if (f === 'exec') return true;
  if (f === 'shell') return false;
  if (process.platform !== 'win32') return false;
  const v = ccVersion();
  return !!v && !semverGt(EXEC_HOOKS_SINCE, v);
}
// one text for either hook form, so detection, stripping and path checks read both the same way
function hookText(h) {
  if (!h || typeof h.command !== 'string') return '';
  if (!Array.isArray(h.args)) return h.command;
  // quote paths (so checkCmdPaths sees every one) and anything with a space; `--hook <slug>` stays bare
  const q = (t) => ((/\s/.test(String(t)) || path.isAbsolute(String(t))) ? '"' + String(t) + '"' : String(t));
  return [h.command].concat(h.args).map(q).join(' ');
}
// pnpm resolves __filename into its versioned store (node_modules/.pnpm/ccrig@1.2.3/node_modules/ccrig);
// the global node_modules/ccrig link next to it survives an update, the store dir does not
function stableScriptPath() {
  const m = /^(.*)[\\/]\.pnpm[\\/]ccrig@[^\\/]+[\\/]node_modules[\\/]ccrig[\\/]statusline\.js$/.exec(__filename);
  if (m) { const p = path.join(m[1], 'ccrig', 'statusline.js'); try { if (fs.realpathSync(p) === fs.realpathSync(__filename)) return p; } catch {} }
  return __filename;
}
function pkgUpdateCmd() {
  if (/[\\/]\.?pnpm[\\/]/i.test(__filename)) return 'pnpm add -g ccrig@latest';
  if (/[\\/]\.bun[\\/]/.test(__filename)) return 'bun add -g ccrig@latest';
  if (/[\\/]yarn[\\/]/i.test(__filename)) return 'yarn global add ccrig@latest';
  return 'npm install -g ccrig@latest';
}
function ourCommand(args) {
  const f0 = stableScriptPath();
  const file = process.platform === 'win32' ? f0.replace(/\\/g, '/') : f0;
  return nodeForCommand() + ' "' + file + '"' + (args ? ' ' + args : '');
}
// Add ONE group of our hooks to a settings object. Idempotent: strips any prior copy of THAT group
// first, keeps the user's own hooks, leaves the other group alone. The literal `--hook` token is
// load-bearing: isGuardianHookCmd identifies our entries by it. Pure JSON mutation, so it is
// identical on every OS.
function addHooks(settings, events) {
  settings.hooks = stripOurHooks(isPlainObject(settings.hooks) ? settings.hooks : {}, events).hooks || {};
  const exec = hookExecForm();
  for (const [Event, slug, , matcher, timeout] of events.filter(hookSupported)) {
    const kept = Array.isArray(settings.hooks[Event]) ? settings.hooks[Event] : [];
    const hook = exec
      ? { type: 'command', command: nodeOnPathOrSelf(), args: [stableScriptPath(), '--hook', slug] }
      : { type: 'command', command: guardianHookCommand(slug) };
    if (timeout) hook.timeout = timeout;
    kept.push(matcher ? { matcher, hooks: [hook] } : { hooks: [hook] });
    settings.hooks[Event] = kept;
  }
}
function addGuardianHooks(settings) { addHooks(settings, GUARD_EVENTS); }
// The board hooks a settings object should carry. Each one is a Node start on its event, so they are
// wired only while the board is on: with it off they would only exit. The guardian's own Stop hook
// already stamps the done lamp, so board-stop rides only when the guardian is not wired. On Windows a
// bar-only install keeps board-stop either way: it is the hook that notices a broken Git Bash.
function wantedBoardEvents(settings) {
  const hooks = settings && isPlainObject(settings.hooks) ? settings.hooks : {};
  const guardStop = Array.isArray(hooks.Stop) && hooks.Stop.some((g) => groupHasSlug(g, 'stop'));
  const board = CONFIG.sessionBoard === true;
  return BOARD_EVENTS.filter(([, slug]) => (slug === 'board-stop' ? !guardStop && (board || process.platform === 'win32') : board));
}
// make the board hooks match wantedBoardEvents: add what is missing, take out what no longer applies
function addBoardHooks(settings) {
  settings.hooks = stripOurHooks(isPlainObject(settings.hooks) ? settings.hooks : {}, BOARD_EVENTS).hooks || {};
  addHooks(settings, wantedBoardEvents(settings));
}
// `ccrig board on|off` and a --config save: re-apply the board hooks in every profile CCRig is wired into
// (the status line, a paused one, or any of its hooks), so the lamps follow the setting. Returns how many
// settings.json files changed.
function rewireBoard() {
  let n = 0;
  for (const dir of detectProfiles()) {
    const raw = readSettingsRaw(dir);
    if (raw.state !== 'ok') continue;
    const s = raw.value;
    const wired = (isPlainObject(s.statusLine) && isOurCmd(s.statusLine.command)) || !!readPaused(dir) ||
      HOOK_EVENTS.some(([Ev, slug]) => isPlainObject(s.hooks) && Array.isArray(s.hooks[Ev]) && s.hooks[Ev].some((g) => groupHasSlug(g, slug)));
    if (!wired) continue;
    const before = JSON.stringify(isPlainObject(s.hooks) ? s.hooks : null);
    addBoardHooks(s);
    if (!Object.keys(s.hooks).length) delete s.hooks;
    if (JSON.stringify(isPlainObject(s.hooks) ? s.hooks : null) === before) continue;
    backupSettings(dir);
    if (writeJsonAtomic(settingsPathOf(dir), s)) n++;
  }
  return n;
}
// paths a settings command references (quoted tokens first, then whitespace-split bare tokens)
function cmdPaths(cmd) {
  const quoted = [...String(cmd).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  return quoted.concat(String(cmd).split(/\s+/));
}
// does the command reference a statusline.js path at all — i.e. THIS tool by name, any install
// (existence-agnostic). Used to strip guardian hooks even from a moved/deleted copy (reversibility).
function refsStatuslineJs(cmd) {
  if (typeof cmd !== 'string') return false;
  if (cmd.includes(__filename) || cmd.includes(__filename.replace(/\\/g, '/'))) return true;
  return cmdPaths(cmd).some((t) => /(^|[\/\\])statusline\.js$/.test(t));
}
// does this statusLine command belong to THIS install to REMOVE safely? our exact file, OR a
// stale reference to a now-MISSING statusline.js (a moved/partial install) — never a LIVE foreign
// script that merely shares the name. Guards --uninstall against deleting someone else's bar.
// NTFS and default APFS ignore case, and Windows tools disagree on the drive letter's (c:\ vs C:\)
function foldPath(p) { p = String(p); return (process.platform === 'win32' || process.platform === 'darwin') ? p.toLowerCase() : p; }
function expandHomeToken(t) { return String(t).replace(/^(~|\$HOME|\$\{HOME\}|%USERPROFILE%)(?=[\\/])/i, () => HOME); }
function isOurCmd(cmd) {
  if (typeof cmd !== 'string') return false;
  const low = foldPath(cmd);
  if (low.includes(foldPath(__filename)) || low.includes(foldPath(__filename.replace(/\\/g, '/')))) return true;
  let selfReal; try { selfReal = fs.realpathSync(__filename); } catch { selfReal = __filename; }
  for (const t0 of cmdPaths(cmd)) {
    if (/(^|[\/\\])statusline\.js$/.test(t0)) {
      const t = expandHomeToken(t0);
      // a relative path is somebody else's command, never a copy we wrote (we always write absolute)
      if (!path.isAbsolute(t)) return false;
      // symlink-aware same-file check (a symlinked TMPDIR spells our own path two ways); a MISSING
      // absolute path is a stale reference to a moved/deleted copy of ours, so still ours to clean.
      try { const real = foldPath(fs.realpathSync(t)); return real === foldPath(selfReal) || real === foldPath(__filename); }
      catch { return true; }
    }
  }
  return false;
}
// a guardian hook of ours: the --hook convention + any statusline.js reference (any install).
function isGuardianHookCmd(h) { const t = hookText(h); return !!t && t.includes('--hook') && refsStatuslineJs(t); }
// remove ONLY our individual hook entries, per-hook, so a user's hook that shares a
// group object with ours is never dropped. Empty groups (and events) are pruned.
// Returns the possibly-emptied hooks object (undefined if now empty) + a removed count.
// the `--hook <slug>` of one of our commands (Stop carries both a guardian and a board hook)
function hookSlug(cmd) { const m = /--hook\s+(\S+)/.exec(String(cmd || '')); return m ? m[1] : null; }
function groupHasSlug(g, slug) { return !!(g && Array.isArray(g.hooks) && g.hooks.some((h) => isGuardianHookCmd(h) && hookSlug(hookText(h)) === slug)); }
function stripOurHooks(hooks, events) {
  if (!isPlainObject(hooks)) return { hooks, removed: 0 };
  let removed = 0;
  const slugs = new Set(events.map((e) => e[1]));
  const ours = (h) => isGuardianHookCmd(h) && (hookSlug(hookText(h)) === null || slugs.has(hookSlug(hookText(h))));
  for (const [Event] of events) {
    if (!Array.isArray(hooks[Event])) continue;
    const kept = [];
    for (const g of hooks[Event]) {
      if (g && Array.isArray(g.hooks)) {
        const before = g.hooks.length;
        g.hooks = g.hooks.filter((h) => !ours(h));
        removed += before - g.hooks.length;
        if (!g.hooks.length) continue; // this group held only our hook(s) -> drop it
      }
      kept.push(g);
    }
    if (kept.length) hooks[Event] = kept; else delete hooks[Event];
  }
  return { hooks: Object.keys(hooks).length ? hooks : undefined, removed };
}
function stripGuardianHooks(hooks) { return stripOurHooks(hooks, GUARD_EVENTS); }
// wire the guardian hooks into ONE profile. Returns a result; never exits/throws.
function installGuardianInto(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const sp = settingsPathOf(dir);
    const raw = readSettingsRaw(dir);
    if (raw.state === 'unreadable') return { dir, sp, err: 'settings.json cannot be read (' + raw.code + '); check who owns it (a `sudo claude` run can leave it root-owned)' };
    if (raw.state === 'invalid') return { dir, sp, err: 'settings.json is not valid JSON (fix it, then re-run)' };
    if (raw.state === 'notObject') return { dir, sp, err: 'settings.json is not a JSON object (fix it, then re-run)' };
    const settings = raw.value || {};
    const bak = backupSettings(dir);
    if (!isPlainObject(settings.statusLine) || typeof settings.statusLine.command !== 'string') {
      settings.statusLine = { type: 'command', command: ourCommand(''), refreshInterval: STATUS_REFRESH_SECS };
      try { fs.unlinkSync(pausedFile(dir)); } catch {}
    }
    // strip any prior guardian hooks surgically (keeps the user's own), then add fresh
    addGuardianHooks(settings);
    addBoardHooks(settings); // the guardian's Stop now stamps the done lamp, so a board-stop beside it goes
    if (!writeJsonAtomic(sp, settings)) throw new Error('could not save ' + sp + '; it was left unchanged');
    JSON.parse(fs.readFileSync(sp, 'utf8')); // round-trip validate
    writeSlashCommands(dir);
    return { dir, sp, bak };
  } catch (e) { return { dir, sp: settingsPathOf(dir), err: e.message }; }
}
function runInstallGuardian() {
  refuseModCopy();
  const thisOnly = argv.includes('--this-profile');
  const profiles = thisOnly ? [CFG] : detectProfiles();
  const results = profiles.map(installGuardianInto);
  const okd = results.filter((r) => !r.err);
  const failed = results.filter((r) => r.err);
  for (const r of okd) {
    process.stdout.write('Set up the guardian for the ' + profileLabel(r.dir) + ' profile (Stop, SessionStart, PreCompact' + (hookSupported(GUARD_EVENTS.find((e) => e[0] === 'StopFailure')) ? ', and StopFailure hooks)' : ' hooks)')
      + (CONFIG.sessionBoard === true ? ', plus the session-board lamp hooks' : '') + '.  (' + r.sp + ')'
      + (r.bak ? '  A backup was saved first.' : '') + '\n');
  }
  for (const r of failed) process.stdout.write('Could not set up the ' + profileLabel(r.dir) + ' profile (' + r.sp + '): ' + r.err + '\n');
  if (!okd.length) { process.stdout.write('Guardian setup did not finish: no profile could be set up. Run --doctor to see what is wrong.\n'); process.exit(1); }
  // config (keep-working + autopilot) is shared across profiles — set it once
  const want = argv.includes('--auto') ? 'resume' : (cfgAutopilot() === 'off' ? 'notify' : cfgAutopilot());
  CONFIG.keepWorking = CONFIG.keepWorking || true; // keep custom loop-guard limits
  CONFIG.autopilot = want;
  if (!saveConfig()) process.stdout.write('The hooks are wired, but keep-working and autopilot could not be saved to ' + CONFIG_PATH + ', so they keep their old values.\n');
  if (!thisOnly && profiles.length > 1) {
    process.stdout.write('\nSet up the guardian for ' + okd.length + ' ' + plural(okd.length, 'profile')
      + (failed.length ? '. ' + failed.length + ' could not be set up.' : '.') + ' (Add --this-profile to set up just one.)\n');
  }
  process.stdout.write('Relentless mode is on: the session keeps working while todos remain.\n');
  process.stdout.write('Limit Autopilot: ' + want + (want === 'resume'
    ? '. It restarts your session on its own the moment the limit resets.'
    : '. It saves your place and sends a desktop alert; add --auto to have it restart on its own.') + '\n');
  process.stdout.write('\nAdjust it any time:  --autopilot <off|notify|resume>   --keep-working <on|off>\n');
  process.stdout.write('Remove it with:  node "' + __filename + '" --uninstall-guardian\n');
  process.stdout.write('\nRestart Claude Code once so the hooks load.\n');
  process.exit(0);
}
// remove the guardian hooks from ONE profile. Returns a result; never exits/throws.
// stop every armed auto-resume watcher of one profile, so an uninstall never leaves one to fire later
function disarmWatchersIn(dir) {
  const gd = path.join(dir, 'guardian');
  let n = 0;
  try {
    for (const f of fs.readdirSync(gd)) {
      if (!f.endsWith('.watch.pid')) continue;
      const s = f.slice(0, -'.watch.pid'.length);
      let pid = 0; try { pid = parseInt(fs.readFileSync(path.join(gd, f), 'utf8'), 10) || 0; } catch {}
      if (isOurWatcher(pid, s)) { try { process.kill(pid); n++; } catch {} }
      try { fs.unlinkSync(path.join(gd, f)); } catch {}
    }
  } catch {}
  return n;
}
function uninstallGuardianFrom(dir) {
  disarmWatchersIn(dir);
  try {
    const sp = settingsPathOf(dir);
    const raw = readSettingsRaw(dir);
    if (raw.state === 'missing') return { dir, sp, removed: 0 };
    if (raw.state !== 'ok') return { dir, sp, removed: 0, err: 'settings.json ' + (raw.state === 'unreadable' ? 'cannot be read (' + raw.code + ')' : 'does not parse') + ', so any CCRig hooks in it are still there; fix it, then run this again' };
    const settings = raw.value;
    const res = stripGuardianHooks(settings.hooks);
    if (!res.removed) return { dir, sp, removed: 0 };
    const bak = backupSettings(dir);
    if (res.hooks === undefined) delete settings.hooks; else settings.hooks = res.hooks;
    // the guardian's Stop hook was also the board's done lamp (and on Windows the Git Bash check): put
    // board-stop back where the board or the watchdog still needs it
    addBoardHooks(settings);
    if (!Object.keys(settings.hooks).length) delete settings.hooks;
    if (!writeJsonAtomic(sp, settings)) throw new Error('could not save ' + sp + '; it was left unchanged');
    return { dir, sp, removed: res.removed, bak };
  } catch (e) { return { dir, sp: settingsPathOf(dir), removed: 0, err: e.message }; }
}
function runUninstallGuardian() {
  const thisOnly = argv.includes('--this-profile');
  const profiles = thisOnly ? [CFG] : detectProfiles();
  const results = profiles.map(uninstallGuardianFrom);
  const removedAny = results.filter((r) => r.removed);
  for (const r of removedAny) process.stdout.write('Removed ' + r.removed + ' guardian ' + plural(r.removed, 'hook') + ' from the ' + profileLabel(r.dir) + ' profile.  (' + r.sp + ')' + (r.bak ? '  A backup was saved first.' : '') + '\n');
  for (const r of results.filter((r) => r.err)) process.stdout.write('The ' + profileLabel(r.dir) + ' profile ran into a problem: ' + r.err + '\n');
  const errs = results.filter((r) => r.err).length;
  if (!removedAny.length) { if (errs) process.exit(1); process.stdout.write('There is nothing to remove: no profile has guardian hooks.\n'); process.exit(0); }
  // the config is shared by every profile: turn the guardian's behavior off only once no profile has its hooks
  const still = detectProfiles().filter(profileHasGuardian);
  if (still.length) {
    process.stdout.write('Left autopilot and keep-working as they are, since the ' + still.map(profileLabel).join(', ') + ' ' + plural(still.length, 'profile') + ' still ' + (still.length === 1 ? 'has' : 'have') + ' the guardian. The status line itself stays in place.\n');
    process.exit(errs ? 1 : 0);
  }
  CONFIG.keepWorking = false; CONFIG.autopilot = 'off';
  if (!saveConfig()) { process.stdout.write('The hooks are gone, but autopilot and keep-working could not be switched off in ' + CONFIG_PATH + '.\n'); process.exit(1); }
  process.stdout.write('Turned off Relentless mode and Autopilot. The status line itself stays in place.\n');
  process.exit(errs ? 1 : 0);
}
function profileHasGuardian(dir) {
  const raw = readSettingsRaw(dir);
  const hooks = raw.state === 'ok' && isPlainObject(raw.value.hooks) ? raw.value.hooks : {};
  return GUARD_EVENTS.some(([Ev, slug]) => Array.isArray(hooks[Ev]) && hooks[Ev].some((g) => groupHasSlug(g, slug)));
}
// remove OUR status line (+ guardian hooks + slash command) from ONE profile. Never
// touches a third-party status line. Returns a result; never exits/throws.
function uninstallFrom(dir) {
  disarmWatchersIn(dir);
  try {
    const sp = settingsPathOf(dir);
    const raw = readSettingsRaw(dir);
    // strip BOTH groups: --uninstall removes everything we ever wired. The second call's return is
    // the definitive shape, since it saw the first call's edits.
    const gres = raw.state === 'ok' ? stripOurHooks(raw.value.hooks, GUARD_EVENTS) : { removed: 0 };
    const bres = raw.state === 'ok' ? stripOurHooks(raw.value.hooks, BOARD_EVENTS) : { removed: 0 };
    // only remove a statusLine that is THIS script's, so we never delete a third-party
    // status line the user switched to (a statusLine with no readable command is treated
    // as ours: it's almost certainly a stale/partial entry from a moved install).
    const sl = raw.state === 'ok' ? raw.value.statusLine : undefined;
    const slCmd = isPlainObject(sl) && typeof sl.command === 'string' ? sl.command : (sl ? '' : null);
    const ownsStatusLine = slCmd != null && (slCmd === '' || isOurCmd(slCmd));
    const foreign = !!(sl && !ownsStatusLine);
    // these two files are unconditionally OURS regardless of statusLine ownership: clean them even
    // when the user switched status lines and runs --uninstall just to tidy up (hoisted above the early return).
    let removedCmd = false;
    try {
      for (const cf of ccrigCommandFiles(dir)) { try { if (fs.existsSync(cf)) { fs.unlinkSync(cf); removedCmd = true; } } catch {} }
      try { fs.rmdirSync(path.join(slashCommandDir(dir), 'ccrig')); } catch {} // drop the now-empty /ccrig subdir
    } catch {}
    try { fs.unlinkSync(path.join(dir, '.ccbsl-update.json')); } catch {}
    // a status line paused for a broken Git Bash must never come back after an uninstall
    try { fs.unlinkSync(pausedFile(dir)); } catch {}
    if (raw.state === 'unreadable' || raw.state === 'invalid' || raw.state === 'notObject') return { dir, sp, err: 'settings.json ' + (raw.state === 'unreadable' ? 'cannot be read (' + raw.code + ')' : 'does not parse') + ', so the CCRig status line and hooks in it are still there; fix it, then run --uninstall again' };
    if (raw.state !== 'ok' || (!ownsStatusLine && !gres.removed && !bres.removed)) return { dir, sp, removedSL: false, removedHooks: 0, removedBoard: 0, foreign, removedCmd };
    const settings = raw.value;
    const bak = backupSettings(dir);
    if (ownsStatusLine) delete settings.statusLine;
    if (gres.removed || bres.removed) { if (bres.hooks === undefined) delete settings.hooks; else settings.hooks = bres.hooks; }
    if (!writeJsonAtomic(sp, settings)) throw new Error('could not save ' + sp + '; it was left unchanged');
    return { dir, sp, removedSL: ownsStatusLine, removedHooks: gres.removed, removedBoard: bres.removed, foreign, bak, removedCmd };
  } catch (e) { return { dir, sp: settingsPathOf(dir), err: e.message }; }
}
function runUninstall() {
  const thisOnly = argv.includes('--this-profile');
  const profiles = thisOnly ? [CFG] : detectProfiles();
  forgetProfileCount();
  const results = profiles.map(uninstallFrom);
  const errs = results.filter((r) => r.err);
  let touched = 0;
  for (const r of results) {
    if (r.err) { process.stdout.write('Could not remove CCRig from the ' + profileLabel(r.dir) + ' profile: ' + r.err + '\n'); continue; }
    if (r.removedSL) { process.stdout.write('Removed the status line from the ' + profileLabel(r.dir) + ' profile.  (' + r.sp + ')' + (r.bak ? '  A backup was saved first.' : '') + '\n'); touched++; }
    else if (r.foreign) process.stdout.write('Left the ' + profileLabel(r.dir) + " profile's status line alone, since it belongs to another tool.\n");
    if (r.removedHooks) { process.stdout.write('Removed ' + r.removedHooks + ' guardian ' + plural(r.removedHooks, 'hook') + ' from the ' + profileLabel(r.dir) + ' profile.\n'); touched++; }
    if (r.removedBoard) { process.stdout.write('Removed ' + r.removedBoard + ' session-board ' + plural(r.removedBoard, 'hook') + ' from the ' + profileLabel(r.dir) + ' profile.\n'); touched++; }
    if (r.removedCmd) { process.stdout.write('Removed the /ccrig commands from the ' + profileLabel(r.dir) + ' profile.\n'); touched++; }
  }
  if (!touched) {
    if (errs.length) process.exit(1); // a real permission/IO failure, not a clean no-op
    process.stdout.write('There is nothing to remove: no profile has our status line or our hooks.\n');
    if (modFresh(modMarker())) process.stdout.write(MOD_UNINSTALL_NOTE);
    process.exit(0);
  }
  process.stdout.write('This file and statusline.config.json were left in place. You can delete them if you like.\n');
  if (modFresh(modMarker())) process.stdout.write(MOD_UNINSTALL_NOTE);
  process.exit(errs.length ? 1 : 0);
}

// paths a command references that must exist on disk: prefer quoted absolute tokens; if NONE are
// quoted, fall back to whitespace-split absolute tokens, so an unquoted dead path is still caught.
function checkCmdPaths(cmd) {
  if (typeof cmd !== 'string') return { checked: 0, missing: [] };
  const quoted = [...cmd.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  // Prefer quoted tokens; fall back to whitespace-split ONLY when there are no quoted tokens at all,
  // so an unquoted dead path is caught but an `sh -c "node /path"` wrapper is not mis-split into a
  // fake absolute token (the quoted `node /path` is one non-absolute token, so nothing is checked).
  const toks = (quoted.length ? quoted : cmd.split(/\s+/)).filter((t) => !t.startsWith('-') && path.isAbsolute(t));
  const missing = toks.filter((t) => { try { return !fs.existsSync(t); } catch { return true; } });
  return { checked: toks.length, missing };
}
// ---- doctor: diagnose the failure modes users actually hit ----
// out: collect the lines instead of printing them, and return the number of problems. report: the run behind
// --report, which changes nothing (no shells ended, no paused bar restored) and leaves out values a pasted
// report should not carry (another status line's command, the config parser's quote, Fable numbers and errors).
function runDoctor(out, report) {
  const w = out || ((t) => process.stdout.write(t));
  let fails = 0;
  const ok = (m) => w('  ok    ' + m + '\n');
  const bad = (m, fix) => { fails++; w('  FAIL  ' + m + (fix ? '\n        fix: ' + fix : '') + '\n'); };
  const info = (m) => w('  info  ' + m + '\n');
  w('CCRig v' + VERSION + ' doctor\n');
  w('  script:  ' + __filename + '\n  profile: ' + CFG + '\n\n');
  // legacy conhost (no Windows Terminal, no VS Code) usually draws in Consolas, which lacks some of the bar's glyphs
  if (process.platform === 'win32' && !process.env.WT_SESSION && !process.env.TERM_PROGRAM && CONFIG.glyphs !== 'ascii' && isRefined()) info('this looks like the legacy Windows console; if the bar shows boxes, set "glyphs": "ascii" (or use Windows Terminal)');
  if (AMBIG_WIDE) info('box-drawing glyphs are counted 2 cells wide (ambiguousWidth: ' + CONFIG.ambiguousWidth + '); set "ambiguousWidth": "narrow" if the bar looks too short');

  const mm = modMarker();
  const modOn = modFresh(mm);
  if (modOn) ok('mod ccrig v' + mm.v + ' active ' + ageText(Date.now() - mm.at) + ' (' + mm.root + ')');
  else if (mm && typeof mm.at === 'number') info('mod: last seen ' + ageText(Date.now() - mm.at));
  else info('mod: not seen (it installs in Claude Code with /plugin install ccrig@ccrig)');
  const major = parseInt(process.versions.node, 10);
  if (major >= 18) ok('node ' + process.versions.node); else bad('node ' + process.versions.node + ' is too old', 'use Node 18 or newer');

  const sp = settingsPathOf();
  const raw = readSettingsRaw();
  if (raw.state === 'missing') bad('no settings.json at ' + sp, 'run: node "' + __filename + '" --install');
  else if (raw.state === 'unreadable') bad('settings.json cannot be read (' + raw.code + ')', 'check who owns it; a `sudo claude` run can leave it root-owned');
  else if (raw.state === 'invalid') bad('settings.json is not valid JSON', 'fix or delete it, then re-run --install');
  else if (raw.state === 'notObject') bad('settings.json parses but is not a JSON object', 'fix it, then re-run --install');
  else ok('settings.json parses');
  if (raw.state === 'ok') {
    const sl = isPlainObject(raw.value.statusLine) ? raw.value.statusLine : {};
    const cmd = typeof sl.command === 'string' ? sl.command : '';
    if (raw.value.statusLine && !isPlainObject(raw.value.statusLine)) bad('statusLine is not an object', 're-run: node "' + __filename + '" --install');
    else if (sl.command != null && typeof sl.command !== 'string') bad('statusLine.command is not a string', 're-run: node "' + __filename + '" --install');
    else if (!cmd && modOn) info('statusLine not wired: the mod draws the bar in the band above the prompt, so there is nothing to wire');
    else if (!cmd && readPaused()) info('statusLine paused by CCRig because Git Bash was not starting (see below)');
    else if (!cmd) bad('statusLine is not configured', installKind() === 'mod' ? 'install with npm (npm install -g ccrig && ccrig init), or let the mod draw the bar' : 'run: node "' + __filename + '" --install');
    else {
      ok('statusLine is configured');
      if (!isOurCmd(cmd)) info(report ? 'statusLine points at a different command (not shown in a report)' : 'statusLine points at a different script: ' + cmd);
      // check the absolute paths (node binary AND script); an UNQUOTED dead path is caught too
      const slp = checkCmdPaths(cmd);
      if (slp.missing.length) bad('path(s) in the statusLine command do not exist: ' + (report && !isOurCmd(cmd) ? '(another command, not shown)' : slp.missing.join(', ')) + ' (moved? node upgrade?)', 're-run: node "' + __filename + '" --install');
      else if (slp.checked) ok('command paths exist (' + slp.checked + ' checked)');
      else info('no absolute paths in the command to check');
      if (sl.refreshInterval) ok('refreshInterval: ' + sl.refreshInterval + 's'); else info('refreshInterval not set: bars update only on session events');
    }
  }
  if (fs.existsSync(CONFIG_PATH)) {
    try { parseJsonText(fs.readFileSync(CONFIG_PATH, 'utf8')); ok('statusline.config.json parses'); }
    catch (e) { bad('statusline.config.json is invalid JSON' + (report ? '' : ' (' + e.message + ')') + '; defaults are in use', 'fix it or delete it'); }
  } else info('no statusline.config.json: defaults in use (customize with --config)');
  if (findBin('git')) ok('git found'); else info('git not found: the git segment stays hidden');
  info('box-drawing glyphs counted ' + (AMBIG_WIDE ? '2 cells wide' : '1 cell wide') + ' (ambiguousWidth: ' + CONFIG.ambiguousWidth + (process.env.CCRIG_AMBIGUOUS ? ', CCRIG_AMBIGUOUS=' + process.env.CCRIG_AMBIGUOUS : '') + ')' + (AMBIG_WIDE ? '' : '; if lines run past the edge in a Japanese, Chinese or Korean terminal, set it to "wide"'));
  // Windows: Claude Code runs every status line (and every shell-form hook) through Git Bash
  if (process.platform === 'win32' || process.env.CCRIG_TEST_BASH_ARGV) {
    const h = gitBashHealth();
    if (!h.bash) info('no Git Bash: Claude Code runs the status line and hooks through PowerShell');
    else if (h.ok) {
      ok('Git Bash starts (' + h.ms + 'ms, ' + h.bash + ')');
      if (h.ms > 3000) info('Git Bash takes ' + (h.ms / 1000).toFixed(1) + 's to start, and Claude Code pays that on every status line refresh; security software scanning it is the usual cause');
    } else {
      bad('Git Bash ' + h.why + ' (' + h.bash + '). Claude Code runs every status line through it, so each refresh would leave a stuck bash.exe; CCRig pauses its bar until Git Bash works again',
        'reboot; if it persists, repair or reinstall Git for Windows, or ask IT whether security software is blocking it');
    }
    const ended = h.bash && !report ? endPids(stuckCcrigShells()) : 0;
    if (ended) info('ended ' + ended + ' stuck ' + plural(ended, 'shell') + ' (bash.exe) left by earlier refreshes');
    const p = readPaused();
    if (p && h.ok && report) info('Git Bash works again; ccrig --doctor turns the paused status line back on');
    else if (p && h.ok) { if (restoreStatusLine(p)) ok('Git Bash works again, so the paused status line is back on'); }
    else if (p) info('status line paused since ' + new Date(p.at).toLocaleString() + '; it comes back by itself once Git Bash works (or run --install)');
    if (h.bash && raw.state === 'ok') {
      const hk = isPlainObject(raw.value.hooks) ? raw.value.hooks : {};
      const shellForm = HOOK_EVENTS.some(([Ev, slug]) => (Array.isArray(hk[Ev]) ? hk[Ev] : []).some((g) => g && Array.isArray(g.hooks) && g.hooks.some((x) => isGuardianHookCmd(x) && hookSlug(hookText(x)) === slug && !Array.isArray(x.args))));
      const v = ccVersion();
      if (shellForm) info('CCRig hooks run through Git Bash; ' + (v && !semverGt(EXEC_HOOKS_SINCE, v) ? 're-run --install so they start node directly' : 'Claude Code ' + EXEC_HOOKS_SINCE + ' or newer can run them without it'));
    }
  }
  // subscription-only features: Claude Code puts rate_limits in stdin only for Claude.ai Pro, Max and Ultra
  // (session/weekly windows) or behind a Claude apps gateway with a spend limit (spend_limit), after the first reply
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) info('API key detected: session/weekly bars, forecast, and auto-resume need a Claude.ai Pro, Max or Ultra plan; behind a Claude apps gateway with a spend limit you get the spend bar; you still get context/git/cost/model');
  else info('session/weekly bars, forecast, and auto-resume need a Claude.ai Pro, Max or Ultra plan (rate_limits in stdin, after the first reply); behind a Claude apps gateway with a spend limit you get the spend bar; if they stay blank on one of those, the stdin schema may have changed');
  // guardian: report which lifecycle hooks are wired, and whether claude is reachable for auto-resume
  if (raw.state === 'ok') {
    const hooks = isPlainObject(raw.value.hooks) ? raw.value.hooks : {};
    const wired = GUARD_EVENTS.filter(([Event, slug]) => Array.isArray(hooks[Event]) && hooks[Event].some((g) => groupHasSlug(g, slug))).map(([Event]) => Event);
    const supported = GUARD_EVENTS.filter(hookSupported);
    const unsupported = GUARD_EVENTS.filter((e) => !hookSupported(e)).map((e) => e[0] + ' (Claude Code ' + e[5] + '+)');
    if (wired.length && supported.every(([Event]) => wired.includes(Event))) ok('guardian hooks wired (' + wired.join(', ') + ')' + (unsupported.length ? '; not on this Claude Code: ' + unsupported.join(', ') : ''));
    else if (wired.length) info('guardian partly wired (' + wired.join(', ') + '); re-run --install-guardian to wire them all');
    else info('guardian hooks not wired (no Relentless mode, no resume-time context); enable with --install-guardian');
    if (raw.value.disableAllHooks === true) bad('"disableAllHooks" is true, so Claude Code runs neither the status line nor any hook', 'set it to false (or turn hooks back on in /hooks)');
    if (cfgKeepWorking() && !wired.includes('Stop')) info('keep-working is on, but no guardian Stop hook is wired, so it does nothing; run --install-guardian');
    if (wired.length) {
      // path-check the hook commands too (doctor only checked statusLine before): after a node-version
      // upgrade, --install fixes statusLine but the hooks still point at a dead node path.
      const hookCmds = [];
      for (const [Event, slug] of GUARD_EVENTS) for (const g of (Array.isArray(hooks[Event]) ? hooks[Event] : [])) for (const h of (g && Array.isArray(g.hooks) ? g.hooks : [])) if (isGuardianHookCmd(h) && hookSlug(hookText(h)) === slug) hookCmds.push(hookText(h));
      const hookMissing = [];
      for (const hc of hookCmds) for (const m of checkCmdPaths(hc).missing) if (!hookMissing.includes(m)) hookMissing.push(m);
      // --install re-points every wired command at this copy without touching keep-working or autopilot
      if (hookMissing.length) bad('path(s) in guardian hook commands do not exist: ' + hookMissing.join(', '), 're-run: node "' + __filename + '" --install');
      info('  keep-working: ' + (cfgKeepWorking() ? 'on' : 'off') + '   autopilot: ' + cfgAutopilot());
      if (cfgKeepWorking()) info('  keep-working acts only in sessions that have Claude\'s task tools. Current models leave them out unless you start Claude Code with CLAUDE_CODE_ENABLE_TODO_TOOLS=1');
    }
    // auto-resume arms from the render, hooks or not, so check the relaunch target whenever it is on
    if (cfgAutopilot() === 'resume') {
      if (claudeResolves(claudeBin())) ok('"' + claudeBin() + '" found (auto-resume can relaunch)');
      else bad('autopilot is "resume" but "' + claudeBin() + '" was not found' + (process.platform === 'win32' ? ' as claude.exe or an npm shim' : ' on PATH'), 'set "claudeBin" in config to the full path of claude' + (process.platform === 'win32' ? '.exe' : ''));
    }
    // Claude Code's own continue: read from user settings only here (managed settings and --settings
    // can also set it, and a project file that sets it turns it off when neither user nor managed does)
    const ac = raw.value.autoContinueAtUsageLimit;
    const acv = ((process.env.CCRIG_CC_VERSION || ccVersion() || '').match(/^\d+\.\d+\.\d+/) || [])[0];
    const acHead = 'Claude Code\'s own continue at a usage limit: ';
    const acOld = acv ? '' : ' if your Claude Code is ' + AUTO_CONTINUE_SINCE + ' or newer';
    if (acv && semverGt(AUTO_CONTINUE_SINCE, acv)) info(acHead + 'not in Claude Code ' + acv + ' (' + AUTO_CONTINUE_SINCE + ' or newer)');
    else if (ac === true) info(acHead + 'on' + acOld + ' (autoContinueAtUsageLimit is true in settings.json; managed settings can still turn it off)');
    else if (ac === false) info(acHead + 'off (autoContinueAtUsageLimit is false in settings.json)');
    else if (ac !== undefined) info(acHead + 'autoContinueAtUsageLimit in settings.json is not true or false');
    else info(acHead + 'on' + acOld + ' (Claude Code\'s default; managed settings or a project\'s .claude settings can turn it off)');
  }
  // session board: the lamp hooks, and the shared dir the rows are read from. The lamps need four events;
  // the guardian's own Stop hook stamps the done lamp, so it counts for Stop.
  const bh = raw.state === 'ok' && isPlainObject(raw.value.hooks) ? raw.value.hooks : {};
  const hasSlug = (Ev, slug) => Array.isArray(bh[Ev]) && bh[Ev].some((g) => groupHasSlug(g, slug));
  const lampEvents = [['UserPromptSubmit', 'user-prompt'], ['Notification', 'notification'], ['SessionEnd', 'session-end'], ['Stop', 'board-stop']];
  if (CONFIG.sessionBoard !== true) {
    // an install from before the lamps followed the setting: hooks that start Node only to exit
    const idle = lampEvents.filter(([Ev, slug]) => Ev !== 'Stop' && hasSlug(Ev, slug)).length;
    info('session board: off (ccrig board on turns it on)' + (idle ? '; ' + idle + ' of its lamp hooks are still wired and only start Node to exit, so run  ccrig board off  to take them out' : ''));
  } else {
    const bw = lampEvents.filter(([Ev, slug]) => hasSlug(Ev, slug) || (Ev === 'Stop' && hasSlug('Stop', 'stop'))).map(([Ev]) => Ev);
    if (bw.length === lampEvents.length) ok('session board lamps wired (' + bw.join(', ') + ')');
    else if (!bw.length && modOn) ok('session board lamps stamped by the mod');
    // name the events that ARE wired the same way the guardian block does, so the list never reads
    // as if it were naming the missing ones
    else if (bw.length) info('session board lamps partly wired (' + bw.join(', ') + '); run  ccrig board on  to wire them all');
    else info('session board is on but its lamp hooks are not wired; run  ccrig board on  so blocked and done rows light up');
    const bdir = boardDir();
    let bst = null; try { bst = fs.lstatSync(bdir); } catch {}
    if (bst && bst.isSymbolicLink()) bad('the session board dir is a symlink (' + bdir + ')', 'delete it: the board expects plain files there');
    // a plain file there makes every board write fail silently, and the row count below would
    // otherwise report a healthy, empty board
    else if (bst && !bst.isDirectory()) bad('the session board path is not a directory (' + bdir + ')', 'delete or move it: every board write is failing');
    else {
      let bn = 0; try { bn = fs.readdirSync(bdir).filter((f) => f.endsWith('.json')).length; } catch {}
      info('session board: on, ' + bn + ' ' + plural(bn, 'record') + ' in ' + bdir);
    }
    info('  done decay: ' + Math.round(boardDecayMs() / 60000) + 'm   blocked ping: ' + (CONFIG.boardNotify === false ? 'off' : 'on'));
  }
  // Fable weekly limit: report the background check's last result (no network here; reads the cache)
  if (CONFIG.fableLimit !== true) info('fable limit: off (set "fableLimit": true to show Fable\'s weekly limit)');
  else {
    const fi = readFableInfo(), fw = fableWindow(fi);
    if (!fi || !fi.checkedAt) info('fable limit: on (not checked yet; the next render starts a background check)');
    else if (fi.error) info('fable limit: on, last check failed' + (report ? '' : ': ' + fi.error + (fw.pct != null ? ' (showing ' + Math.round(fw.pct) + '% from earlier)' : '')));
    else if (fi.none) info('fable limit: on, this plan has no separate Fable limit');
    else if (fw.pct != null) info('fable limit: on, ' + (report ? 'a recent number is saved' : Math.round(fw.pct) + '% used' + (fw.reset ? ', resets ' + fmtReset(fw.reset) : '')));
    else info('fable limit: on, the last number is over 30 minutes old');
  }
  // update system: report the check state + any available version (no network here; reads the cache)
  if (CONFIG.updateCheck === false) info('update check: off');
  else {
    const u = readUpdateInfo();
    if (!u) info('update check: on (not run yet; a daily background check will populate it)');
    else if (u.latest && semverGt(u.latest, VERSION)) info('update check: on, v' + u.latest + ' available (run ' + (installKind() === 'mod' ? MOD_UPDATE_CMD : isNpmInstall() ? pkgUpdateCmd() : '--update') + '); you have v' + VERSION);
    else info('update check: on, up to date (v' + VERSION + ')');
  }
  // the /statusline-config command bakes in the script path; flag a stale one after a move
  try {
    const scp = slashCommandPath();
    if (fs.existsSync(scp)) {
      const m = fs.readFileSync(scp, 'utf8').split('\n').map((l) => l.trim()).find((l) => path.isAbsolute(l) && /statusline\.js$/.test(l));
      if (m && !fs.existsSync(m)) bad('the /statusline-config command points at a missing script (' + m + ')', 're-run: node "' + __filename + '" --install');
    }
  } catch {}
  if (modOn && (fs.existsSync(path.join(slashCommandDir(), 'ccrig.md')) || fs.existsSync(path.join(slashCommandDir(), 'ccrig')))) {
    info('the /ccrig:* markdown commands are superseded by the mod\'s /ccrig; delete ' + path.join(slashCommandDir(), 'ccrig.md') + ' and ' + path.join(slashCommandDir(), 'ccrig') + ' to drop them');
  }
  try { render(demoInput(), 80, DEMO_GIT()); ok('test render'); }
  catch (e) { bad('rendering throws: ' + e.message, 'update this file, or report it'); }
  const elog = path.join(CFG, 'statusline-error.log');
  if (fs.existsSync(elog)) info('a previous run errored; see ' + elog + ' (delete it to clear this note)');

  w(fails ? '\n' + fails + ' problem(s) found.\n' : '\nAll checks passed.\n');
  if (out) return fails;
  process.exit(fails ? 1 : 0);
}

// ---- doctor --report: a summary to paste into a bug report. It prints, and that is all: no network, no file. ----
// pure: hide what a pasted report must not carry. ctx: { home, cfg, cwd, user }. The home folder becomes ~,
// a profile dir that is not the default becomes <profile dir>, the folder it ran from becomes <cwd> (longest
// path first, so a cwd above home never splits it), .claude-<name> becomes .claude-<profile>, a transcript's
// project folder (projects/<cwd>) becomes projects/<project>, any uuid (session ids) becomes <id>, and the user
// name after home/ or Users/ becomes <user>. Paths match in either slash style, any letter case, and the Git
// Bash, WSL and Cygwin spellings of a drive path; only as a whole folder name, so /home/al keeps /home/alex.
function maskReport(text, ctx = {}) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const END = '(?=$|[\\\\/]|[^A-Za-z0-9._-])';
  const trim = (p) => (typeof p === 'string' ? p.replace(/[\\/]+$/, '') : '');
  const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
  const forms = (p) => {
    const out = [p, p.replace(/\\/g, '/'), p.replace(/\//g, '\\')];
    const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
    if (m) { const rest = m[2].replace(/\\/g, '/'); for (const pre of ['/', '/mnt/', '/cygdrive/']) out.push(pre + m[1] + '/' + rest); }
    return out;
  };
  const home = trim(ctx.home), cfg = trim(ctx.cfg), cwd = trim(ctx.cwd);
  const swaps = [];
  if (home.length > 3) swaps.push([home, '~']);
  if (cfg.length > 3 && norm(cfg) !== norm(home) + '/.claude') swaps.push([cfg, '<profile dir>']);
  if (cwd.length > 3 && norm(cwd) !== norm(home)) swaps.push([cwd, '<cwd>']);
  const all = swaps.flatMap(([p, to]) => [...new Set(forms(p))].map((v) => [v, to])).sort((x, y) => y[0].length - x[0].length);
  let s = String(text == null ? '' : text);
  s = s.replace(/((?:^|[\\/])Users[\\/])[^\\/\s'"`]*~\d+/gi, '$1<user>'); // 8.3 short names (C:\Users\JOHNSM~1), before a cwd above home cuts the path
  for (const [v, to] of all) s = s.replace(new RegExp(esc(v) + END, 'gi'), to);
  s = s.replace(/\.claude-(?!(?:rig-sessions|usage-ledger)(?![^\s\\/'"`),;:]))[^\s\\/'"`),;:]+/g, '.claude-<profile>');
  s = s.replace(/(projects[\\/])[^\\/\s'"`]+/g, '$1<project>');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>');
  const names = [...new Set([ctx.user, home.replace(/\\/g, '/').split('/').pop()].filter((n) => typeof n === 'string' && n.length > 1))];
  for (const n of names) s = s.replace(new RegExp('((?:^|[\\\\/])(?:home|Users)[\\\\/])' + esc(n) + END, 'gi'), '$1<user>');
  return s;
}
// pure: the newest usage sample (the forecast's history) as one line: which windows Claude Code sent, and
// when. Never the percentages: a report says whether the data arrives, not how much of a plan someone used.
function reportSampleLine(smp, nowSec) {
  if (!isPlainObject(smp) || typeof smp.t !== 'number') return 'usage data: none saved yet (the forecast is off, or Claude Code has not sent usage limits: it sends them on Pro, Max and Ultra plans after the first reply)';
  const has = (v) => (typeof v === 'number' ? 'sent' : 'missing');
  return 'usage data: last saved ' + ageText((nowSec - smp.t) * 1000) + '; session window ' + has(smp.s) + ', weekly window ' + has(smp.w);
}
// the newest saved usage sample, read without creating anything (the cache dir rules of cacheDir()), and never
// the one --demo writes, which would read as real data from Claude Code
function newestSample() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const demo = 'ccbsl-usage-' + strHash('ccbsl-demo') + '.jsonl';
  let best = null;
  for (const d of [path.join(os.tmpdir(), 'ccrig-' + (uid == null ? 'user' : uid)), path.join(CFG, '.cache')]) {
    try {
      const st = fs.lstatSync(d);
      if (!st.isDirectory() || st.isSymbolicLink() || (uid != null && st.uid !== uid)) continue;
      for (const f of fs.readdirSync(d)) {
        if (!f.startsWith('ccbsl-usage-') || !f.endsWith('.jsonl') || f === demo) continue;
        try { const p = path.join(d, f), m = fs.statSync(p).mtimeMs; if (!best || m > best.m) best = { p, m }; } catch {}
      }
    } catch {}
  }
  if (!best) return null;
  try { const ls = fs.readFileSync(best.p, 'utf8').split('\n').filter(Boolean); return parseJsonText(ls[ls.length - 1]); } catch { return null; }
}
function runReport() {
  const doc = [];
  try { runDoctor((t) => doc.push(t), true); } catch (e) { doc.push('doctor crashed: ' + e.message + '\n'); }
  let cc = null; try { cc = cliVersion(); } catch {}
  const mm = modMarker();
  let keys = 'none (defaults in use)';
  try {
    const o = parseJsonText(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const k = isPlainObject(o) ? Object.keys(o).filter((x) => !x.startsWith('_')).sort() : [];
    if (k.length) keys = k.join(', ') + ' (values not shown)';
  } catch (e) { if (e && e.code !== 'ENOENT') keys = 'the file cannot be read'; }
  const term = process.env.TERM_PROGRAM || (process.env.WT_SESSION ? 'Windows Terminal' : '') || process.env.TERM || 'unknown';
  const body = [
    'ccrig ' + VERSION + ' (' + installKind() + ' install)',
    'node ' + process.versions.node + ', ' + process.platform + ' ' + os.release() + ' ' + process.arch + ', terminal ' + term,
    'Claude Code ' + (cc || 'not found (' + claudeBin() + ' --version printed no version)'),
    'mod: ' + (modFresh(mm) ? 'active, v' + mm.v : mm && typeof mm.at === 'number' ? 'last seen ' + ageText(Date.now() - mm.at) : 'not seen'),
    'config keys set: ' + keys,
    reportSampleLine(newestSample(), Math.floor(Date.now() / 1000)),
    '',
    doc.join('').replace(/\n+$/, ''),
  ].join('\n');
  let user = ''; try { user = os.userInfo().username; } catch {}
  process.stdout.write('Copy the block below into your issue. Your home folder, profile names, project folders and session ids are masked; read it once before you post.\n\n' +
    '```text\n' + maskReport(body, { home: HOME, cfg: CFG, cwd: process.cwd(), user }) + '\n```\n');
  process.exit(0);
}

// what turning the board on or off did to the wired hooks, for the setter and the --config save
function boardRewireNote(on, changed) {
  if (installKind() === 'mod') return 'The mod stamps the lamps itself, so no settings.json changed.\n';
  if (!changed) return on ? 'Its lamp hooks were already wired.\n' : '';
  return (on ? 'Wired its lamp hooks in ' : 'Took its lamp hooks out of ') + changed + ' ' + plural(changed, 'profile') + '. Restart Claude Code once so ' + (on ? 'they load' : 'the change applies') + '.\n';
}
// ---- --board on|off: the session board, saved to config, with its lamp hooks wired to match ----
if (BOARD_SET) {
  const on = argv[argv.indexOf('--board') + 1] === 'on';
  CONFIG.sessionBoard = on;
  if (!saveConfig()) process.exit(1);
  const changed = installKind() === 'mod' ? 0 : rewireBoard();
  process.stdout.write('ok  session board -> ' + (on ? 'on' : 'off') + '  (' + CONFIG_PATH + ')\n' + boardRewireNote(on, changed));
  process.exit(0);
}
// ---- --autopilot / --keep-working: one-command toggles for the guardian, saved to config ----
if (argv.includes('--autopilot')) {
  const want = argv[argv.indexOf('--autopilot') + 1];
  if (!['off', 'notify', 'resume'].includes(want)) {
    process.stdout.write('usage: --autopilot <off|notify|resume>' + (want ? '  (got "' + want + '")' : '') + '\n');
    process.exit(1);
  }
  CONFIG.autopilot = want;
  if (!saveConfig()) process.exit(1);
  process.stdout.write('ok  autopilot -> ' + want + '  (' + CONFIG_PATH + ')\n');
  process.exit(0);
}
if (argv.includes('--keep-working')) {
  const want = argv[argv.indexOf('--keep-working') + 1];
  if (!['on', 'off'].includes(want)) {
    process.stdout.write('usage: --keep-working <on|off>' + (want ? '  (got "' + want + '")' : '') + '\n');
    process.exit(1);
  }
  // `on` keeps custom loop-guard limits ({maxContinues, maxStuck}) instead of resetting them
  CONFIG.keepWorking = want === 'on' ? (CONFIG.keepWorking || true) : false;
  if (!saveConfig()) process.exit(1);
  process.stdout.write('ok  keep-working -> ' + want + '  (' + CONFIG_PATH + ')\n');
  process.exit(0);
}

// ---- --mode <minimal|normal|expanded>: one-command display density, saved to config ----
if (argv.includes('--collapse') || argv.includes('--expand') || argv.includes('--toggle')) {
  const want = argv.includes('--collapse') ? true : argv.includes('--expand') ? false : !isCollapsed();
  CONFIG.collapsed = want;
  if (!saveConfig()) process.exit(1);
  process.stdout.write(want
    ? 'ok  CCRig collapsed to one line. It applies on the next redraw. Open it again with: ccrig expand  (or /ccrig:toggle)\n'
    : 'ok  CCRig expanded. It applies on the next redraw. Fold it with: ccrig collapse  (or /ccrig:toggle)\n');
  process.exit(0);
}

if (argv.includes('--mode')) {
  const want = argv[argv.indexOf('--mode') + 1];
  if (!MODES.includes(want)) {
    process.stdout.write('usage: --mode <' + MODES.join('|') + '>' + (want ? '  (got "' + want + '")' : '') + '\n');
    process.exit(1);
  }
  CONFIG.mode = want;
  if (!saveConfig()) process.exit(1);
  process.stdout.write('ok  display mode -> ' + want + '  (' + CONFIG_PATH + ')\nPreview:  node "' + __filename + '" --demo\n');
  process.exit(0);
}

if (argv.includes('--install')) runInstall();
if (argv.includes('--install-guardian')) runInstallGuardian();
if (argv.includes('--uninstall-guardian')) runUninstallGuardian();
if (argv.includes('--uninstall')) runUninstall();
if (argv.includes('--doctor')) {
  try { if (argv.includes('--report')) runReport(); else runDoctor(); } catch (e) { process.stdout.write('doctor crashed: ' + e.message + '\n'); process.exit(1); }
}

if (argv.includes('--demo')) {
  const ci = argv.indexOf('--cols');
  const cols = ci >= 0 ? parseInt(argv[ci + 1], 10) : null;
  DEMO_UPDATE_LATEST = '2.9.9';        // showcase the ⬆ update badge in the preview
  DEMO_AGENTS = 3;                     // showcase the 🤖 subagents segment
  DEMO_DOWNGRADE = ['Opus 5.5', 'Sonnet 5.5']; // showcase the ⬇ downgrade alert
  DEMO_FABLE = { fetchedAt: Date.now(), pct: 72, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400, name: 'Fable' }; // showcase the fable meter
  const demo = demoInput();
  // seed a short burn history so the ⏳ forecast segment shows in the preview
  try {
    const now = Math.floor(Date.now() / 1000);
    fs.writeFileSync(sampleFile(demo.session_id), [
      JSON.stringify({ t: now - 150, s: 51, w: 90 }),
      JSON.stringify({ t: now - 120, s: 54, w: 91 }),
      JSON.stringify({ t: now - 80, s: 58, w: 92 }),
      JSON.stringify({ t: now, s: 63, w: 93 }),
    ].join('\n') + '\n');
  } catch {}
  const widths = cols ? [cols] : [120, 80, 50];
  for (const w of widths) {
    process.stdout.write(`\n\x1b[2m── ${w} cols ──\x1b[0m\n`);
    process.stdout.write(render(demo, Math.max(1, w - hostMargin() - CONFIG.reserveCols), DEMO_GIT()) + '\n');
  }
  process.stdout.write('\n');
  process.exit(0);
}

if (argv.includes('--config')) {
  runConfigEditor(); // owns the process lifecycle; normal path below is guarded off
}

if (argv.includes('--selftest')) {
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    'empty stdin': {},
    'minimal': { model: { display_name: 'Sonnet 5.5' } },
    'no upstream repo': { model: { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5' }, context_window: { used_percentage: 5 } },
    'full': {
      workspace: { current_dir: '/tmp/x', project_dir: '/tmp/x' },
      model: { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5 (1M context)' },
      effort: { level: 'xhigh' }, context_window: { used_percentage: 99 },
      fast_mode: false, thinking: { enabled: false },
      rate_limits: { five_hour: { used_percentage: 10, resets_at: now + 3600 }, seven_day: { used_percentage: 50, resets_at: now + 3 * 86400 } },
    },
    'near-limit': {
      model: { display_name: 'Sonnet 5.5' },
      rate_limits: { five_hour: { used_percentage: 96, resets_at: now + 900 }, seven_day: { used_percentage: 40, resets_at: now + 4 * 86400 } },
    },
    'cjk names': {
      workspace: { current_dir: '/tmp/日本語プロジェクト', project_dir: '/tmp/日本語プロジェクト' },
      model: { display_name: 'Opus 5.5' }, session_name: '中文会话名称一二三四五六七八',
      context_window: { used_percentage: 30 },
    },
  };
  let ok = true;
  for (const [name, input] of Object.entries(cases)) {
    for (const w of [140, 60, 30]) {
      try {
        const r = render(input, w, '');
        let wrapBug = false, tooWide = false;
        for (const l of r.split('\n')) {
          if (dispWidth(l) > w) {
            tooWide = true;
            if (l.replace(/\x1b\[[0-9;]*m/g, '').includes('│')) wrapBug = true;
          }
        }
        const tag = wrapBug ? 'FAIL' : tooWide ? 'note' : 'ok  ';
        process.stdout.write(`${tag}  ${name} @${w}${tooWide && !wrapBug ? ' (unsplittable segment: expected)' : ''}\n`);
        if (wrapBug) ok = false;
      } catch (e) { process.stdout.write(`FAIL  ${name} @${w}: ${e.message}\n`); ok = false; }
    }
  }
  process.stdout.write(ok ? '\nAll self-tests passed.\n' : '\nSome self-tests failed.\n');
  process.exit(ok ? 0 : 1);
}

// ---- interactive config editor: toggle segments, live preview, save ----
// keep only what differs from DEFAULTS, so persisting config doesn't freeze every default
// value against future updates (arrays are atomic: kept only if not deep-equal).
function diffFromDefaults(cur, def) {
  if (Array.isArray(def) || Array.isArray(cur)) return JSON.stringify(cur) === JSON.stringify(def) ? undefined : clone(cur);
  if (def && typeof def === 'object' && cur && typeof cur === 'object') {
    const out = {};
    for (const k of Object.keys(cur)) { const d = diffFromDefaults(cur[k], k in def ? def[k] : undefined); if (d !== undefined) out[k] = d; }
    return Object.keys(out).length ? out : undefined;
  }
  return cur === def ? undefined : clone(cur);
}
function saveConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      // a config we could not parse was ignored at load; saving now would replace it with defaults
      try { parseJsonText(fs.readFileSync(CONFIG_PATH, 'utf8')); }
      catch { throw new Error(CONFIG_PATH + ' is not valid JSON, so it was left as is. Fix or delete it, then run this again'); }
      fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bak');
    }
    // persist only overrides, never a full snapshot, so future default changes still reach the user
    // a color that only repeats the active style's palette was never the user's choice: don't freeze it
    const snap = clone(CONFIG), pal = CONFIG.style === 'classic' ? CLASSIC_COLOR : DEFAULTS.color;
    for (const k of Object.keys(DEFAULTS.color)) if (snap.color[k] === pal[k]) snap.color[k] = DEFAULTS.color[k];
    const sparse = diffFromDefaults(snap, DEFAULTS) || {};
    // a CCRIG_STYLE override is this run's choice, not the saved one: keep whatever the file said
    if (STYLES.includes(process.env.CCRIG_STYLE)) { let saved; try { saved = parseJsonText(fs.readFileSync(CONFIG_PATH, 'utf8')).style; } catch {} if (STYLES.includes(saved) && saved !== 'refined') sparse.style = saved; else delete sparse.style; }
    if (!writeJsonAtomic(CONFIG_PATH, sparse)) throw new Error('could not save ' + CONFIG_PATH + '; it was left unchanged');
    JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); // validate round-trip
    return true;
  } catch (e) { process.stdout.write(`save failed: ${e.message}\n`); return false; }
}
async function runConfigEditor() {
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  // buffer lines so none are lost when a piped stdin delivers them faster than we ask
  const queue = [], waiters = [];
  let closed = false;
  rl.on('line', (l) => { const w = waiters.shift(); if (w) w(l); else queue.push(l); });
  rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()(''); });
  const ask = (q) => new Promise((res) => {
    process.stdout.write(q);
    if (queue.length) return res(queue.shift());
    if (closed) return res('');
    waiters.push(res);
  });
  const order = Array.isArray(CONFIG.order) ? CONFIG.order : DEFAULT_ORDER;
  const boardWas = CONFIG.sessionBoard === true;
  while (true) {
    let out = '\n\x1b[1mstatusline config\x1b[0m   (edits go to statusline.config.json)\n\n';
    out += 'Preview:\n  ' + render(demoInput(), 96, DEMO_GIT()).split('\n').join('\n  ') + '\n\nSegments:\n';
    order.forEach((n, i) => {
      const v = CONFIG.show[n];
      const box = (v === false) ? '[ ]' : '[x]';
      out += `  ${String(i + 1).padStart(2)}) ${box} ${n}${n === 'profile' ? ` (mode: ${v})` : ''}\n`;
    });
    out += `\n   m) mode: ${CONFIG.mode}  (minimal / normal / expanded)\n`;
    out += `   y) look: ${CONFIG.style}  (refined / classic)\n`;
    out += `   c) section: ${isCollapsed() ? 'collapsed' : 'expanded'}  (fold the bar to one line)\n`;
    out += `   r) reset-time style: ${CONFIG.resetStyle}\n`;
    out += `   b) session board: ${CONFIG.sessionBoard === true ? 'on' : 'off'}  (lamps in --board)\n`;
    out += `   d) done decay: ${Math.round(boardDecayMs() / 60000)}m  (a finished session goes grey after this)\n`;
    out += `   p) board ping: ${CONFIG.boardNotify !== false ? 'on' : 'off'}  (--board --watch pings when a session waits on you)\n`;
    out += `   s) save & quit    q) quit without saving\n`;
    if (CONFIG.mode !== 'normal') out += `   note: mode is ${CONFIG.mode}, so the segment toggles above only take effect in normal mode.\n`;
    process.stdout.write(out);
    const a = (await ask('\n> ')).trim().toLowerCase();
    if (a === 'q' || a === '') { process.stdout.write('No changes saved.\n'); break; }
    if (a === 's') {
      if (saveConfig()) {
        process.stdout.write(`Saved → ${CONFIG_PATH}\n`);
        // the board's lamp hooks follow the setting, so a toggle here rewires them like `ccrig board on|off`
        const on = CONFIG.sessionBoard === true;
        if (on !== boardWas) process.stdout.write('Session board ' + (on ? 'on' : 'off') + '. ' + boardRewireNote(on, installKind() === 'mod' ? 0 : rewireBoard()));
      }
      break;
    }
    if (a === 'm') { CONFIG.mode = MODES[(MODES.indexOf(CONFIG.mode) + 1) % MODES.length]; continue; }
    if (a === 'c') { CONFIG.collapsed = !isCollapsed(); continue; }
    if (a === 'y') { setStyle(CONFIG.style === 'classic' ? 'refined' : 'classic'); continue; }
    if (a === 'r') { const st = ['auto', 'clock', 'clock24', 'relative']; CONFIG.resetStyle = st[(st.indexOf(CONFIG.resetStyle) + 1) % st.length]; continue; }
    if (a === 'b') { CONFIG.sessionBoard = CONFIG.sessionBoard !== true; continue; }
    if (a === 'p') { CONFIG.boardNotify = CONFIG.boardNotify === false; continue; }
    if (a === 'd') { const steps = [15, 30, 60, 120]; CONFIG.boardDecayMinutes = steps[(steps.indexOf(Math.round(boardDecayMs() / 60000)) + 1) % steps.length]; continue; }
    if (/^\d+$/.test(a)) {
      const n = order[parseInt(a, 10) - 1];
      if (!n) { process.stdout.write('No such segment.\n'); continue; }
      if (n === 'profile') CONFIG.show.profile = CONFIG.show.profile === 'auto' ? true : (CONFIG.show.profile === true ? false : 'auto');
      else CONFIG.show[n] = !CONFIG.show[n];
      continue;
    }
    process.stdout.write('Enter a segment number, b, c, d, m, p, r, y, s, or q.\n');
  }
  rl.close();
  process.exit(0);
}

// strict unknown-flag rejection: a typo like `--instal` should error, not silently render a bar.

// ===========================================================================
// normal path: Claude Code pipes the status JSON on stdin
// ===========================================================================
if (!argv.includes('--config')) {
  // tty.isatty, not process.stdin.isTTY: touching process.stdin opens fd 0 non-blocking, and the blocking
  // read below then fails with EAGAIN if Claude Code has not written the JSON yet (the bar renders `{}`).
  // A pipe or a file is never a terminal, so only a character device pays for loading tty.
  let stdin0 = null; try { stdin0 = fs.fstatSync(0); } catch {}
  if ((!stdin0 || stdin0.isCharacterDevice()) && require('tty').isatty(0)) {
    // a human ran this bare in a terminal: don't block on stdin, show help
    process.stdout.write(helpText());
    process.exit(0);
  }
  try {
    let input = {};
    try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch {}
    // JSON.parse('null')/'42'/'[]' all succeed and overwrite the {} fallback; render() reads
    // input.workspace etc, so coerce anything that is not a plain object back to {}.
    if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
    // the Claude Code version decides which hooks install can wire (every platform); on Windows a draw is
    // also the Git Bash watchdog's evidence that the bar is drawing
    if (!MOD_HOST) { rememberCcVersion(input.version); if (process.platform === 'win32') markRendered(); }
    // the mod lays the segments out itself, so it can wrap them to the band and color them natively
    if (MOD_HOST) {
      const w = drawWidth();
      const r = collectItems(input, w);
      const segs = isCollapsed() ? collapsedSummary(r, w, false) : r.items.map((it) => it.v[0]);
      // `lines`: the bar already laid out for this width (groups, compact forms, '…' cuts), so the band
      // matches the status line; `segments` stays for a mod older than `lines`. No rule: the band is
      // its own region above the prompt.
      const lines = isCollapsed() ? segs : isRefined() ? layoutItems(r.items, w) : wrapSegments(classicSegs(r.items, w), w).split('\n').filter(Boolean);
      writeModMarker(input);
      writeOut(JSON.stringify({ v: VERSION, segments: segs, widths: segs.map(dispWidth), sep: dispWidth(SEP), lines, width: w, state: modState(input) }));
    } else writeOut(render(input, drawWidth()));
  } catch (e) {
    // the status line must never die silently: leave a trail and a next step
    try { fs.writeFileSync(path.join(CFG, 'statusline-error.log'), new Date().toISOString() + '\n' + (e.stack || e.message) + '\n'); } catch {}
    process.stdout.write(c(K.dim, 'statusline error: run node statusline.js --doctor'));
  }
}
