// Pure helpers for the CCRig mod. Nothing here calls the mods API, so tests import these directly
// and the hooks module (ccrig.ts) stays a thin layer of event handlers.

export type Span = { text: string; color?: string; bold?: boolean }
export type Seg = { spans: Span[]; width: number }
export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }
export type Usage = {
  context?: { tokens?: number; window?: number; percent?: number }
  rateLimits?: readonly RateLimit[]
  cost?: { usd: number }
}
export type Thresholds = { green: number; yellow: number; warn: number; critical: number }
export type Alert = { kind: string; label: string; pct: number; level: 'warn' | 'critical'; resetsAt?: string }
// What statusline.js decided, printed beside the segments under CCRIG_HOST=mod (see modState there).
// The mod reads it instead of recomputing; an older statusline.js prints none and configFrom fills in.
export type ModState = {
  thresholds: Thresholds
  mode?: string
  autopilot: string
  keepWorking: boolean
  sessionBoard: boolean
  forecast?: { window: string; etaSec: number; safe: boolean; text: string } | null
  resume?: { armed: boolean; window: string; resetsAt: number | null }
  update?: { latest: string | null; hint: string }
  // Fable's weekly window from the opt-in background check ("fableLimit": true); Claude Code never reports it
  fable?: { pct: number; resetsAt?: string } | null
  // the day/month layout of the user's locale, read by statusline.js (the mod's runtime may report en-US whatever the locale)
  date?: DateParts
  // how the bar writes a reset (its resetStyle, else the locale's clock) and the locale's short weekday names
  clock?: ClockLook
}

const BOM = String.fromCharCode(0xfeff)

// CCRig's default (refined) 256-color palette, so the fallback line matches the full one. A test reads
// statusline.js's DEFAULTS.color and fails when these drift.
export const COLOR = { dim: 245, model: 140, green: 71, yellow: 178, red: 167, sep: 240, track: 243 }
export const DEFAULT_THRESHOLDS: Thresholds = { green: 50, yellow: 80, warn: 90, critical: 95 }
const CONTEXT_THRESHOLDS = { green: 50, yellow: 70 }

// ---- color -------------------------------------------------------------------------------------

const BASE16 = ['000000', '800000', '008000', '808000', '000080', '800080', '008080', 'c0c0c0',
  '808080', 'ff0000', '00ff00', 'ffff00', '0000ff', 'ff00ff', '00ffff', 'ffffff']

// an xterm 256-color index as #rrggbb, which the terminal and the Desktop app both draw
export function xterm256(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 255) return '#c0c0c0'
  if (n < 16) return '#' + BASE16[n]
  const hex = (v: number) => v.toString(16).padStart(2, '0')
  if (n < 232) {
    const level = [0, 95, 135, 175, 215, 255]
    const i = n - 16
    return '#' + hex(level[Math.floor(i / 36)] ?? 0) + hex(level[Math.floor(i / 6) % 6] ?? 0) + hex(level[i % 6] ?? 0)
  }
  const v = 8 + (n - 232) * 10
  return '#' + hex(v) + hex(v) + hex(v)
}

// ---- ANSI -> spans -----------------------------------------------------------------------------

// CCRig draws with SGR escapes (38;5;N colors, 1 for bold, 0 to reset). A mod draws Text elements
// instead, so turn one escaped string into styled runs. Any other escape or control byte is dropped.
export function ansiToSpans(s: string): Span[] {
  const out: Span[] = []
  let color: string | undefined
  let bold = false
  const push = (raw: string) => {
    const text = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    if (!text) return
    const prev = out[out.length - 1]
    if (prev && prev.color === color && !!prev.bold === bold) { prev.text += text; return }
    const span: Span = { text }
    if (color) span.color = color
    if (bold) span.bold = true
    out.push(span)
  }
  const re = /\x1b\[([0-9;]*)m/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    push(s.slice(last, m.index))
    last = re.lastIndex
    const params = m[1] ?? ''
    const codes = params === '' ? [0] : params.split(';').map(Number)
    for (let i = 0; i < codes.length; i++) {
      const k = codes[i]
      if (k === undefined) break
      if (k === 0) { color = undefined; bold = false }
      else if (k === 1) bold = true
      else if (k === 22) bold = false
      else if (k === 39) color = undefined
      else if (k === 38 && codes[i + 1] === 5) { color = xterm256(codes[i + 2] ?? -1); i += 2 }
      else if (k === 38 && codes[i + 1] === 2) {
        const hex = (v: number) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')
        color = '#' + hex(codes[i + 2] ?? 0) + hex(codes[i + 3] ?? 0) + hex(codes[i + 4] ?? 0); i += 4
      } else if (k >= 30 && k <= 37) color = xterm256(k - 30)
      else if (k >= 90 && k <= 97) color = xterm256(k - 82)
    }
  }
  push(s.slice(last))
  return out
}

export function plainText(s: string): string {
  return ansiToSpans(s).map((x) => x.text).join('')
}

// ---- layout ------------------------------------------------------------------------------------

// Pack segments into lines no wider than `width`, joined by a dim separator, the way the status line
// wraps (a segment never splits, and a line never starts with a separator).
export function packLines(segs: readonly Seg[], width: number, sepWidth = 3): Span[][] {
  const sep: Span = { text: ' │ ', color: xterm256(COLOR.sep) }
  const lines: Span[][] = []
  let cur: Span[] = []
  let curW = 0
  for (const seg of segs) {
    if (!seg.spans.length) continue
    const add = cur.length ? sepWidth + seg.width : seg.width
    if (cur.length && curW + add > width) {
      lines.push(cur)
      cur = [...seg.spans]
      curW = seg.width
    } else {
      if (cur.length) cur.push(sep)
      cur.push(...seg.spans)
      curW += add
    }
  }
  if (cur.length) lines.push(cur)
  return lines
}

// What `node statusline.js` prints under CCRIG_HOST=mod: { v, segments, widths, state }. Null when the
// output is not that, so the caller falls back to the native line instead of drawing garbage. `state`
// is null from a statusline.js older than the contract.
// `lines` (1.9.1+) is the bar already laid out for `width` columns, so the band shows the same groups,
// compact forms and cuts as the status line; it is null from an older statusline.js.
export function parseRigOutput(stdout: string): { segs: Seg[]; state: ModState | null; lines: Span[][] | null; width: number | null } | null {
  let o: unknown
  try { o = JSON.parse(stdout) } catch { return null }
  if (!o || typeof o !== 'object') return null
  const { segments, widths, state, lines, width } = o as { segments?: unknown; widths?: unknown; state?: unknown; lines?: unknown; width?: unknown }
  if (!Array.isArray(segments) || !segments.every((x) => typeof x === 'string')) return null
  const segs = segments.map((s: string, i: number) => {
    const w = Array.isArray(widths) && typeof widths[i] === 'number' ? widths[i] : plainText(s).length
    return { spans: ansiToSpans(s), width: w }
  })
  const laid = Array.isArray(lines) && lines.length && lines.every((x) => typeof x === 'string') && typeof width === 'number'
    ? (lines as string[]).map(ansiToSpans) : null
  return { segs, state: validState(state), lines: laid, width: laid ? (width as number) : null }
}

function validState(x: unknown): ModState | null {
  if (!x || typeof x !== 'object') return null
  const s = x as Record<string, unknown>
  const t = s.thresholds as Record<string, unknown> | undefined
  if (!t || !['green', 'yellow', 'warn', 'critical'].every((k) => typeof t[k] === 'number')) return null
  return {
    thresholds: { green: t.green as number, yellow: t.yellow as number, warn: t.warn as number, critical: t.critical as number },
    mode: typeof s.mode === 'string' ? s.mode : undefined,
    autopilot: typeof s.autopilot === 'string' ? s.autopilot : 'notify',
    keepWorking: s.keepWorking === true,
    sessionBoard: s.sessionBoard === true,
    forecast: s.forecast && typeof s.forecast === 'object' ? (s.forecast as ModState['forecast']) : null,
    resume: s.resume && typeof s.resume === 'object' ? (s.resume as ModState['resume']) : undefined,
    update: s.update && typeof s.update === 'object' ? (s.update as ModState['update']) : undefined,
    // an older statusline.js sends no fable key: leave it out rather than add a null
    ...(s.fable === undefined ? {} : { fable: validFable(s.fable) }),
    // an older statusline.js sends no date layout; an unsound one is dropped
    ...(validDateParts(s.date) ? { date: { first: s.date.first, sep: s.date.sep, end: s.date.end } } : {}),
    // the same for the clock: an older statusline.js sends none, an unsound one is dropped
    ...(validClock(s.clock) ? { clock: copyClock(s.clock) } : {}),
  }
}

function validFable(x: unknown): ModState['fable'] {
  if (!x || typeof x !== 'object') return null
  const f = x as Record<string, unknown>
  if (typeof f.pct !== 'number' || !Number.isFinite(f.pct)) return null
  const pct = Math.max(0, Math.min(100, f.pct))
  return typeof f.resetsAt === 'string' && Number.isFinite(Date.parse(f.resetsAt)) ? { pct, resetsAt: f.resetsAt } : { pct }
}

// Claude Code's usage plus the Fable window CCRig read itself, as one more rate limit, so the pane,
// the summary, the spinner, the band alert and the toasts treat it like the others
export function withFable(usage: Usage | null, s: ModState | null): Usage | null {
  const f = s?.fable
  if (!f) return usage
  const rest = (usage?.rateLimits ?? []).filter((r) => r.kind !== 'fable')
  const row: RateLimit = f.resetsAt ? { kind: 'fable', percentUsed: f.pct, resetsAt: f.resetsAt } : { kind: 'fable', percentUsed: f.pct }
  return { ...(usage ?? {}), rateLimits: [...rest, row] }
}

// ---- formatting --------------------------------------------------------------------------------

export function windowLabel(kind: string): string {
  if (kind === 'five_hour') return 'session'
  if (kind === 'seven_day') return 'weekly'
  if (kind === 'spend_limit') return 'spend'
  if (kind === 'fable') return 'fable'
  return kind.replace(/_/g, ' ')
}

// A date as day and month in the locale's own order and marks, as the status line writes it: 11/30 in en-US,
// 30/11 in en-GB, 30.11. in de-DE. The digits stay ASCII; anything unsound falls back to month/day.
export interface DateParts { first: 'm' | 'd'; sep: string; end: string }
const DATE_MD: DateParts = { first: 'm', sep: '/', end: '' }

function validDateParts(p: unknown): p is DateParts {
  if (!p || typeof p !== 'object') return false
  const o = p as Record<string, unknown>
  return (o.first === 'm' || o.first === 'd') && typeof o.sep === 'string' && typeof o.end === 'string' &&
    /^[^\d\p{Cc}\p{Cf}]{1,3}$/u.test(o.sep) && /^[^\d\p{Cc}\p{Cf}]{0,2}$/u.test(o.end)
}

export function fmtDayMonth(d: Date, parts?: unknown): string {
  const p = validDateParts(parts) ? parts : DATE_MD
  const m = d.getMonth() + 1
  const day = d.getDate()
  return (p.first === 'd' ? day + p.sep + m : m + p.sep + day) + p.end
}

export function localeDateParts(locale?: string): DateParts {
  try {
    const f = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' })
    // an empty LC_ALL leaves ICU on its root locale, which writes 11-30: no locale means month/day
    if (f.resolvedOptions().locale === 'und') return { ...DATE_MD }
    const parts = f.formatToParts(new Date(2026, 10, 30, 12))
    let first: 'm' | 'd' = 'm'
    let sep = ''
    let end = ''
    let seen = 0
    for (const x of parts) {
      if (x.type === 'month' || x.type === 'day') {
        if (!seen) first = x.type === 'month' ? 'm' : 'd'
        seen++
      } else if (x.type !== 'literal') return { ...DATE_MD }
      else if (seen === 1) sep += x.value
      else if (seen === 2) end += x.value
    }
    // bidi and other invisible marks (ar: U+200F before the slash) go; a trailing space has nothing to separate
    const clean = (v: string) => v.replace(/[\p{Cc}\p{Cf}]/gu, '')
    const o: DateParts = { first, sep: clean(sep), end: clean(end).trimEnd() }
    return seen === 2 && validDateParts(o) ? o : { ...DATE_MD }
  } catch {
    return { ...DATE_MD }
  }
}

let LOCALE_DATE: DateParts | null = null

// the layout statusline.js read from the user's locale; until it arrives (or with no Node, as in the Desktop app)
// the runtime's own locale decides
export function useDateParts(p: unknown): void {
  if (validDateParts(p)) LOCALE_DATE = { first: p.first, sep: p.sep, end: p.end }
}

// How the status line writes a reset: its resetStyle (or, on 'auto', the locale's clock) and the locale's short
// weekday names, Sunday first. statusline.js reads them; the mod's runtime may not see the locale. `week` false:
// the bar (classic style) dates a reset later this week instead of naming its weekday; an older statusline.js
// sends no `week`, and the weekday stays.
export interface ClockLook { style: 'clock' | 'clock24' | 'relative'; days: string[]; week?: boolean }
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// a weekday name is 1 to 12 characters with no control character, line or paragraph separator, or invisible
// format character other than the zero-width non-joiner and joiner (Persian writes one in Tuesday)
function validClock(p: unknown): p is ClockLook {
  if (!p || typeof p !== 'object') return false
  const o = p as Record<string, unknown>
  return (o.style === 'clock' || o.style === 'clock24' || o.style === 'relative') && (o.week === undefined || typeof o.week === 'boolean') &&
    Array.isArray(o.days) && o.days.length === 7 &&
    o.days.every((x) => typeof x === 'string' && [...x].length >= 1 && [...x].length <= 12 && !/[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u.test(x))
}

function copyClock(p: ClockLook): ClockLook {
  return { style: p.style, days: p.days.slice(), ...(typeof p.week === 'boolean' ? { week: p.week } : {}) }
}

let LOCALE_CLOCK: ClockLook | null = null

// the clock statusline.js sent; until it arrives (or from an older statusline.js) a reset reads 8:53a with English days
export function useClock(p: unknown): void {
  if (validClock(p)) LOCALE_CLOCK = copyClock(p)
}

// What `statusline.js --mod-look` prints: the date layout and the clock alone, for a session whose status line
// ccrig init wired, where the mod never renders the bar. Each sound half is kept; anything else is null.
export function parseLook(stdout: string): { date?: DateParts; clock?: ClockLook } | null {
  let o: unknown
  try { o = JSON.parse(stdout) } catch { return null }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null
  const { date, clock } = o as { date?: unknown; clock?: unknown }
  return {
    ...(validDateParts(date) ? { date: { first: date.first, sep: date.sep, end: date.end } } : {}),
    ...(validClock(clock) ? { clock: copyClock(clock) } : {}),
  }
}

// the reset as the status line writes it: 8:53a (or 20:53, or 2h14m) today, Tue 8:53a this week, 7/22 6:53a later
// (the date in the locale's order)
export function fmtReset(resetsAt: string | undefined, nowMs: number, dateParts?: DateParts, clockLook?: ClockLook): string {
  if (!resetsAt) return ''
  const t = Date.parse(resetsAt)
  if (!Number.isFinite(t)) return ''
  if (t <= nowMs) return 'now'
  const look = clockLook ?? LOCALE_CLOCK
  if (look?.style === 'relative') {
    let s = Math.floor((t - nowMs) / 1000)
    const days = Math.floor(s / 86400)
    s -= days * 86400
    const h = Math.floor(s / 3600)
    s -= h * 3600
    const m = Math.floor(s / 60)
    if (days > 0) return h ? days + 'd' + h + 'h' : days + 'd'
    if (h > 0) return m ? h + 'h' + m + 'm' : h + 'h'
    return m + 'm'
  }
  const d = new Date(t)
  const now = new Date(nowMs)
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  let clock: string
  if (look?.style === 'clock24') clock = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  else {
    let h = d.getHours()
    const ap = h >= 12 ? 'p' : 'a'
    h = h % 12 || 12
    clock = h + ':' + String(d.getMinutes()).padStart(2, '0') + ap
  }
  if (sameDay) return clock
  // a reset inside the coming week reads as its weekday, the way the refined status line writes it
  if (look?.week !== false && t - nowMs < 6 * 86400000) return (look?.days ?? WEEKDAYS_EN)[d.getDay()] + ' ' + clock
  return fmtDayMonth(d, dateParts ?? (LOCALE_DATE ??= localeDateParts())) + ' ' + clock
}

// "claude-opus-5-5[1m]" reads as "Opus 5.5"; anything else is shown as given, minus the window tag
export function displayModel(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?/i.exec(model || '')
  if (m) {
    const [, family = '', major = '', minor] = m
    return family.charAt(0).toUpperCase() + family.slice(1) + ' ' + major + (minor ? '.' + minor : '')
  }
  return String(model || '').replace(/\s*\[1m\]/i, '').replace(/\s*\(1M context\)/i, '').trim()
}

// the status line's thin meter: heavy ━ filled, a thin ─ track, half-cell resolution (╸); any use shows a
// sliver and only a true 100% fills it
function barSpans(pct: number, width: number, t: { green: number; yellow: number }, redAt: number): Span[] {
  const p = Math.max(0, Math.min(100, pct))
  const units = width * 2
  let n = Math.round((p / 100) * units)
  if (p > 0 && n < 1) n = 1
  if (p < 100 && n >= units) n = units - 1
  const full = n >> 1, half = n & 1, rest = width - full - half
  const col = p <= t.green ? COLOR.green : p < redAt ? COLOR.yellow : COLOR.red
  const out: Span[] = []
  if (full + half) out.push({ text: '━'.repeat(full) + (half ? '╸' : ''), color: xterm256(col) })
  if (rest) out.push({ text: '─'.repeat(rest), color: xterm256(COLOR.track) })
  return out
}
// the number beside a meter: never 100% before the window is full, never 0% once anything is used
export function pctText(p: number): string {
  const r = Math.round(p)
  return r >= 100 && p < 100 ? '99%' : r === 0 && p > 0 ? '<1%' : r + '%'
}

const dim = (text: string): Span => ({ text, color: xterm256(COLOR.dim) })

// the usage windows that still apply (a passed reset means the window has refreshed)
export function liveLimits(usage: Usage | null, nowMs: number): RateLimit[] {
  return (usage?.rateLimits ?? []).filter((r) => {
    if (typeof r.percentUsed !== 'number') return false
    const t = r.resetsAt ? Date.parse(r.resetsAt) : NaN
    return !Number.isFinite(t) || t > nowMs
  })
}

export function usageSeg(r: RateLimit, t: Thresholds, nowMs: number, barWidth = 10): Seg {
  const pct = pctText(Math.max(0, Math.min(100, r.percentUsed)))
  const near = r.percentUsed >= t.warn
  const label = windowLabel(r.kind)
  const red = xterm256(COLOR.red)
  const spans: Span[] = [
    near ? { text: '▲ ' + label, color: red, bold: true } : dim(label),
    { text: ' ' },
    ...barSpans(r.percentUsed, barWidth, t, t.warn),
    near ? { text: ' ' + pct, color: red, bold: true } : { text: ' ' + pct },
  ]
  const reset = fmtReset(r.resetsAt, nowMs)
  if (reset) spans.push(dim(' ↺ ' + reset))
  return { spans, width: spans.reduce((n, s) => n + s.text.length, 0) }
}

// The line drawn when the full CCRig render is not available (no Node on PATH, or the Desktop app,
// where a mod cannot start processes): model, context, the usage windows and cost, from Claude Code's
// own figures.
export function nativeSegments(model: string, usage: Usage | null, t: Thresholds, nowMs: number): Seg[] {
  const segs: Seg[] = []
  const name = displayModel(model)
  if (name) {
    const oneM = (usage?.context?.window ?? 0) >= 1000000
    const spans: Span[] = [{ text: name, color: xterm256(COLOR.model) }]
    if (oneM) spans.push(dim(' 1M'))
    segs.push({ spans, width: spans.reduce((n, s) => n + s.text.length, 0) })
  }
  const pct = usage?.context?.percent
  if (typeof pct === 'number') {
    const spans = [dim('ctx '), ...barSpans(pct, 10, CONTEXT_THRESHOLDS, CONTEXT_THRESHOLDS.yellow), { text: ' ' + pctText(Math.max(0, Math.min(100, pct))) }]
    segs.push({ spans, width: spans.reduce((n, s) => n + s.text.length, 0) })
  }
  for (const r of liveLimits(usage, nowMs)) segs.push(usageSeg(r, t, nowMs))
  if (usage?.cost && typeof usage.cost.usd === 'number') {
    segs.push({ spans: [dim('$' + usage.cost.usd.toFixed(2))], width: ('$' + usage.cost.usd.toFixed(2)).length })
  }
  return segs
}

// one plain line for /ccrig with no arguments
// who Claude Code sends rate_limits to (its status line docs): subscribers, or a gateway that sets a spend limit
export const USAGE_PLANS = 'a Pro, Max or Ultra plan, or behind a Claude apps gateway with a spend limit'

export function summaryLine(model: string, usage: Usage | null, nowMs: number): string {
  const parts: string[] = []
  const name = displayModel(model)
  if (name) parts.push(name)
  const pct = usage?.context?.percent
  if (typeof pct === 'number') parts.push('ctx ' + Math.round(pct) + '%')
  for (const r of liveLimits(usage, nowMs)) {
    const reset = fmtReset(r.resetsAt, nowMs)
    parts.push(windowLabel(r.kind) + ' ' + Math.round(r.percentUsed) + '%' + (reset ? ' (resets ' + reset + ')' : ''))
  }
  if (usage?.cost && typeof usage.cost.usd === 'number') parts.push('$' + usage.cost.usd.toFixed(2))
  if (!liveLimits(usage, nowMs).length) parts.push('no plan usage yet (it appears after the first reply on ' + USAGE_PLANS + ')')
  return parts.join(' · ')
}

// ---- thresholds and alerts ---------------------------------------------------------------------

// The fallback when no render has printed `state` yet (no Node, the Desktop app, or an older
// statusline.js): CCRig's own config file, read the way statusline.js reads it, with its defaults.
export function configFrom(configText: string | null | undefined): ModState {
  const out: ModState = { thresholds: { ...DEFAULT_THRESHOLDS }, autopilot: 'notify', keepWorking: false, sessionBoard: false }
  if (!configText) return out
  let cfg: Record<string, unknown> | null = null
  try { cfg = JSON.parse(configText.split(BOM).join('')) } catch { return out }
  if (!cfg || typeof cfg !== 'object') return out
  const u = (cfg.thresholds as { usage?: Record<string, unknown> } | undefined)?.usage
  if (u && typeof u === 'object') {
    for (const k of ['green', 'yellow', 'warn', 'critical'] as const) {
      const v = Number(u[k])
      if (Number.isFinite(v) && v > 0 && v <= 100) out.thresholds[k] = v
    }
  }
  if (cfg.autopilot === 'off' || cfg.autopilot === 'notify' || cfg.autopilot === 'resume') out.autopilot = cfg.autopilot
  out.keepWorking = !!cfg.keepWorking
  out.sessionBoard = cfg.sessionBoard === true
  if (typeof cfg.mode === 'string') out.mode = cfg.mode
  return out
}

export function thresholdsFrom(configText: string | null | undefined): Thresholds {
  return configFrom(configText).thresholds
}

// the window most in need of attention, or null while every window is under the warn line
export function alertFor(usage: Usage | null, t: Thresholds, nowMs: number): Alert | null {
  let best: Alert | null = null
  for (const r of liveLimits(usage, nowMs)) {
    if (r.percentUsed < t.warn) continue
    if (best && r.percentUsed <= best.pct) continue
    best = {
      kind: r.kind,
      label: windowLabel(r.kind),
      pct: r.percentUsed,
      level: r.percentUsed >= Math.max(t.critical, t.warn) ? 'critical' : 'warn',
      resetsAt: r.resetsAt,
    }
  }
  return best
}

// a key that changes when an alert gets worse, so hiding one alert does not hide the next
export function alertKey(a: Alert): string {
  return a.kind + ':' + a.level + ':' + (a.resetsAt ?? '')
}

// the thresholds a window just crossed, comparing the last reading with this one
export function crossings(prev: Record<string, number>, usage: Usage | null, t: Thresholds, nowMs: number): Alert[] {
  const out: Alert[] = []
  for (const r of liveLimits(usage, nowMs)) {
    const before = prev[r.kind] ?? 0
    for (const [level, at] of [['critical', t.critical], ['warn', t.warn]] as const) {
      if (before < at && r.percentUsed >= at) {
        out.push({ kind: r.kind, label: windowLabel(r.kind), pct: r.percentUsed, level, resetsAt: r.resetsAt })
        break
      }
    }
  }
  return out
}

export function resumeCommand(sessionId: string): string {
  return /^[A-Za-z0-9-]+$/.test(sessionId) ? 'claude --resume ' + sessionId : 'claude --continue'
}

// ---- settings and hooks ------------------------------------------------------------------------

type HookEntry = { hooks?: { command?: unknown; args?: unknown }[] }
const OURS = /statusline\.js|\bccrig\b/i
type SettingsShape = { statusLine?: { command?: unknown }; hooks?: Record<string, HookEntry[] | undefined> }

// A hook is shell form (one command string) or exec form (an executable plus `args`, which CCRig uses
// on Windows so its hooks never start Git Bash). Read both as one line: the executable first.
function hookLine(h: { command?: unknown; args?: unknown } | null | undefined): string {
  if (!h || typeof h.command !== 'string') return ''
  if (!Array.isArray(h.args)) return h.command
  const q = (t: unknown) => (/\s/.test(String(t)) ? '"' + String(t) + '"' : String(t))
  return [h.command, ...h.args].map(q).join(' ')
}

function ourHookCommands(s: SettingsShape): string[] {
  const out: string[] = []
  for (const entries of Object.values(s.hooks ?? {})) {
    for (const entry of Array.isArray(entries) ? entries : []) {
      for (const h of Array.isArray(entry?.hooks) ? entry.hooks : []) {
        const line = hookLine(h)
        if (line && OURS.test(line)) out.push(line)
      }
    }
  }
  return out
}

// What `ccrig init` (npm or standalone) already wired: the status line, and each CCRig hook by its
// --hook slug (stop, board-stop, session-start, pre-compact, user-prompt, notification, session-end).
// The mod runs a slug only when settings.json does not, so no hook ever runs twice.
export function detectWiring(settings: unknown): { statusLine: boolean; hooks: string[] } {
  const s = (settings && typeof settings === 'object' ? settings : {}) as SettingsShape
  const statusLine = typeof s.statusLine?.command === 'string' && OURS.test(s.statusLine.command)
  const hooks = new Set<string>()
  for (const cmd of ourHookCommands(s)) {
    const m = /--hook\s+([a-z-]+)/.exec(cmd)
    if (m?.[1]) hooks.add(m[1])
  }
  return { statusLine, hooks: [...hooks].sort() }
}

// The node a wired CCRig command already runs with: `ccrig init` pins an absolute node path because a
// Claude Code started from a GUI may not have the shell's PATH. Null when nothing CCRig is wired.
export function nodeFromSettings(settings: unknown): string | null {
  const s = (settings && typeof settings === 'object' ? settings : {}) as SettingsShape
  const cmds: string[] = []
  if (typeof s.statusLine?.command === 'string' && OURS.test(s.statusLine.command)) cmds.push(s.statusLine.command)
  cmds.push(...ourHookCommands(s))
  for (const cmd of cmds) {
    const t = cmd.trim()
    const first = t.startsWith('"') ? t.slice(1, t.indexOf('"', 1)) : t.split(/\s+/)[0]
    if (first && /(^|[\\/])node(\.exe)?$/i.test(first)) return first
  }
  return null
}

// The config file a wired standalone or git copy of statusline.js reads: the one beside that script (an
// npm install reads ~/.ccrig/statusline.config.json, as the mod does by default). Null when the wired
// script is an npm install, or when no wired command names a script path the mod can resolve: a bare
// `ccrig`, a relative path, or one that needs the shell ($HOME). A wired CCRig status line decides alone:
// hooks left over from another install never move the config away from the bar.
export function standaloneConfig(settings: unknown, home: string): { script: string; config: string } | null {
  const s = (settings && typeof settings === 'object' ? settings : {}) as SettingsShape
  const line = typeof s.statusLine?.command === 'string' && OURS.test(s.statusLine.command) ? s.statusLine.command : ''
  const cmds = line ? [line] : ourHookCommands(s)
  for (const cmd of cmds) {
    const m = /"([^"]*statusline\.js)"|(?:^|\s)([^\s"]*statusline\.js)(?=\s|$)/i.exec(cmd)
    let script = m ? m[1] ?? m[2] ?? '' : ''
    if (/^~[\\/]/.test(script)) script = home ? home.replace(/[\\/]+$/, '') + script.slice(1) : ''
    if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(script)) continue
    if (/[\\/]node_modules[\\/]/.test(script)) return null
    return { script, config: script.replace(/[^\\/]+$/, 'statusline.config.json') }
  }
  return null
}

// What `statusline.js --mod-config` prints: the config file the bar reads and writes, symlinks resolved. Only an
// absolute path to a statusline.config.json counts; anything else is null.
export function parseConfigPath(stdout: string): string | null {
  let o: unknown
  try { o = JSON.parse(stdout) } catch { return null }
  const c = o && typeof o === 'object' ? (o as { config?: unknown }).config : null
  return typeof c === 'string' && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(c) && /[\\/]statusline\.config\.json$/.test(c) ? c : null
}

// another tool's status line can be named statusline.js too: only a CCRig copy reads a config beside it
export function isCcrigScript(text: string): boolean {
  return /\bccrig\b/i.test(text) && text.includes('statusline.config.json')
}

// The status-line JSON Claude Code would hand CCRig, built from what a mod can read. Feeding it to
// statusline.js keeps one renderer, and its guardian, for both installs.
export function statusInput(d: {
  sessionId: string
  transcriptPath: string
  cwd: string
  projectDir: string
  model: string
  version: string
  effort: string
  sessionName: string
  usage: Usage | null
}): Record<string, unknown> {
  const rate: Record<string, { used_percentage: number; resets_at?: number }> = {}
  for (const r of d.usage?.rateLimits ?? []) {
    // the windows Claude Code hands a status line; the spend limit comes from a Claude apps gateway
    if (r.kind !== 'five_hour' && r.kind !== 'seven_day' && r.kind !== 'spend_limit') continue
    if (typeof r.percentUsed !== 'number') continue
    const t = r.resetsAt ? Date.parse(r.resetsAt) : NaN
    rate[r.kind] = Number.isFinite(t)
      ? { used_percentage: r.percentUsed, resets_at: Math.floor(t / 1000) }
      : { used_percentage: r.percentUsed }
  }
  const input: Record<string, unknown> = {
    session_id: d.sessionId,
    cwd: d.cwd,
    workspace: { current_dir: d.cwd, project_dir: d.projectDir || d.cwd },
    model: { id: d.model, display_name: displayModel(d.model) },
    version: d.version,
    rate_limits: rate,
  }
  if (d.transcriptPath) input.transcript_path = d.transcriptPath
  if (d.effort) input.effort = { level: d.effort }
  if (d.sessionName) input.session_name = d.sessionName
  const ctx = d.usage?.context
  if (ctx && typeof ctx.window === 'number') {
    const cw: Record<string, number> = { context_window_size: ctx.window }
    if (typeof ctx.percent === 'number') cw.used_percentage = ctx.percent
    if (typeof ctx.tokens === 'number') cw.total_input_tokens = ctx.tokens
    input.context_window = cw
  }
  if (d.usage?.cost && typeof d.usage.cost.usd === 'number') input.cost = { total_cost_usd: d.usage.cost.usd }
  return input
}

// A settings hook answers in JSON on stdout; a mod's classic.* hook answers with ClassicResult.
// Translate the two fields CCRig's hooks use, and keep what earlier hooks already decided.
export function classicResult(stdout: string, base: Record<string, unknown> = {}): Record<string, unknown> {
  let o: { decision?: unknown; reason?: unknown; hookSpecificOutput?: { additionalContext?: unknown } } | null = null
  try { o = stdout.trim() ? JSON.parse(stdout) : null } catch { o = null }
  if (!o || typeof o !== 'object') return base
  const out: Record<string, unknown> = { ...base }
  if (o.decision === 'block' && typeof o.reason === 'string' && !out.block) out.block = o.reason
  const ctx = o.hookSpecificOutput?.additionalContext
  if (typeof ctx === 'string' && ctx) {
    const prev = Array.isArray(base.additionalContext) ? base.additionalContext : []
    out.additionalContext = [...prev, ctx]
  }
  return out
}

// ---- /ccrig ------------------------------------------------------------------------------------

// The CLI commands /ccrig passes through to statusline.js, each with the exact arguments it takes.
// Install, the in-place --update and the interactive editor are left out: /plugin installs and updates the
// mod, and a mod cannot drive a TTY menu. `/ccrig update` only checks, and names the /plugin command. No token starting with "-" ever reaches the CLI, so text typed after
// /ccrig can never become a flag such as --watch or --hook.
const BARE = new Set(['status', 'doctor', 'sessions', 'version', 'whatsnew', 'options', 'check-update', 'disarm', 'collapse', 'expand', 'toggle'])
// Maps, not plain objects: a plain object also answers for `constructor`, `toString` and `__proto__`.
const CHOICES: ReadonlyMap<string, readonly string[]> = new Map([
  ['mode', ['minimal', 'normal', 'expanded']],
  ['autopilot', ['off', 'notify', 'resume']],
  ['keep-working', ['on', 'off']],
])
export const USAGE: ReadonlyMap<string, string> = new Map([
  ['mode', 'usage: /ccrig mode <minimal|normal|expanded>'],
  ['autopilot', 'usage: /ccrig autopilot <off|notify|resume>'],
  ['keep-working', 'usage: /ccrig keep-working <on|off>'],
  ['name', 'usage: /ccrig name <label>  (up to 18 characters)'],
])

export function cliArgs(sub: string, rest: readonly string[]): { argv: string[] } | { error: string } {
  if (BARE.has(sub)) return rest.length ? { error: 'usage: /ccrig ' + sub + '  (it takes no arguments)' } : { argv: [sub] }
  const choices = CHOICES.get(sub)
  if (choices) {
    const pick = rest[0]
    return rest.length === 1 && pick !== undefined && choices.includes(pick) ? { argv: [sub, pick] } : { error: USAGE.get(sub) ?? '' }
  }
  // `update` reads naturally; under the mod it checks and names the /plugin command that updates
  if (sub === 'update') return rest.length ? { error: 'usage: /ccrig update  (it takes no arguments)' } : { argv: ['check-update'] }
  if (sub === 'name') {
    const label = rest.join(' ')
    if (!rest.length || rest.some((t) => t.startsWith('-')) || label.length > 18) return { error: USAGE.get('name') ?? '' }
    return { argv: ['name', ...rest] }
  }
  return { error: 'No /ccrig ' + sub + '.' }
}

// the commands that change what the bar shows, so the band redraws after them
export const CHANGES_BAR = new Set(['mode', 'autopilot', 'keep-working', 'name', 'collapse', 'expand', 'toggle'])

export function splitArgs(args: string): string[] {
  return String(args || '').trim().split(/\s+/).filter(Boolean)
}

export const HELP = [
  '/ccrig                 one line: model, context, plan usage, cost',
  '/ccrig usage           a pane with the usage bars, reset times and the pace forecast',
  '/ccrig board           a pane with every session as a traffic light (needs "sessionBoard": true)',
  '/ccrig mode <m>        minimal | normal | expanded',
  '/ccrig collapse        fold the bar to one line (expand, toggle to open it again)',
  '/ccrig autopilot <m>   off | notify | resume',
  '/ccrig update          check for a newer CCRig and say how to install it',
  '/ccrig keep-working <on|off>, name <label>, status, sessions, doctor, options, whatsnew, version, disarm',
  'The band above the prompt, the spinner readout and the toasts are set in /config (the ccrig rows).',
].join('\n')
