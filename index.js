/**
 * dsh-selfwake · v2 宿主半端
 * 一个「闹钟 + 自主醒来」内核：
 *   - 定时到点把指定会话叫醒；醒来后醒来后由 agent 自己用 self_wake 排下一跳
 *   - 能否醒由代码闸门（时间段 / 峰谷计价 / 每日上限 / 最小间隔）决定
 *   - 面板通过 /api/selfwake/* 读写同一个内核（UI 与工具同源）
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'selfwake'
export const inject = ['schedule', 'tools']

const TITLE = '自唤醒'
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))

const DEFAULTS = {
  enabled: true,
  pausedUntil: null,
  targetSessionId: '',
  windows: [
    { days: [1, 2, 3, 4, 5], from: '08:00', to: '23:30' },
    { days: [0, 6], from: '08:00', to: '23:30' },
  ],
  defaultIntervalMinutes: 120,
  minIntervalMinutes: 0,
  maxPerDay: 6,
  peakValley: {
    mode: 'factor',
    peakWindows: [
      { days: [1, 2, 3, 4, 5], from: '09:00', to: '12:00' },
      { days: [1, 2, 3, 4, 5], from: '14:00', to: '18:00' },
    ],
    weekendValley: true,
    holidays: [],
    peakIntervalFactor: 1.5,
    peakCapFactor: 0.5,
    valleyIntervalFactor: 1,
    autoDetect: true,
  },
  wakeRules: '',
  wakeAdvice: '',
  bootCatchUp: true,
}

let ctx = null
let bootConfig = null
let cfg = { ...DEFAULTS }
let state = { day: '', count: 0, lastWakeAt: null, pendingAt: null, pendingId: null, pendingKind: null, log: [] }
let paths = null
let bootTimer = null
let tickTimer = null

// ---------- 时间 ----------
const pad = (n) => String(n).padStart(2, '0')
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const dayMinutes = (d) => d.getHours() * 60 + d.getMinutes()
const nowIso = () => new Date().toISOString()

function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim())
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 24 || mi > 59) return null
  return h * 60 + mi
}

function normalizeDays(days) {
  if (Array.isArray(days)) {
    const out = [...new Set(days.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))]
    return out.length ? out : [0, 1, 2, 3, 4, 5, 6]
  }
  if (typeof days === 'string') {
    const s = days.trim().toLowerCase()
    if (s === 'all' || s === '每天' || s === '') return [0, 1, 2, 3, 4, 5, 6]
    if (s === 'wd' || s === 'mon-fri') return [1, 2, 3, 4, 5]
    if (s === 'we' || s === 'sat-sun') return [0, 6]
    const map = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
    const out = [...new Set([...s.matchAll(/[a-z]{3}/g)].map((m) => map[m[0]]).filter((x) => x != null))]
    if (out.length) return out
  }
  return [0, 1, 2, 3, 4, 5, 6]
}

function inWindowAt(win, d) {
  const from = parseHM(win.from)
  const to = parseHM(win.to)
  if (from == null || to == null) return false
  const t = dayMinutes(d)
  const today = d.getDay()
  const days = normalizeDays(win.days)
  if (from === to) return days.includes(today) // 00:00-00:00 = 全天
  if (from < to) return t >= from && t < to && days.includes(today)
  // 跨午夜：今天的尾段 或 昨夜的延续段
  if (t >= from) return days.includes(today)
  if (t < to) return days.includes((today + 6) % 7)
  return false
}

function inAnyWindow(d) {
  if (!cfg.windows || cfg.windows.length === 0) return true
  return cfg.windows.some((w) => inWindowAt(w, d))
}

function nextOpening(d) {
  if (!cfg.windows || cfg.windows.length === 0) return d
  for (let i = 1; i <= 8 * 24 * 60; i++) {
    const x = new Date(d.getTime() + i * 60000)
    if (inAnyWindow(x)) return x
  }
  return null
}

function isPeak(d) {
  const pv = cfg.peakValley || {}
  if (pv.mode === 'off') return false
  if (pv.weekendValley !== false && (d.getDay() === 0 || d.getDay() === 6)) return false
  if ((pv.holidays || []).includes(dayKey(d))) return false
  return (pv.peakWindows || []).some((w) => inWindowAt(w, d))
}

function nextValleyStart(d) {
  const pv = cfg.peakValley || {}
  if (!isPeak(d)) return d
  for (let i = 1; i <= 8 * 24 * 60; i++) {
    const x = new Date(d.getTime() + i * 60000)
    if (!isPeak(x)) return x
  }
  return d
}

// ---------- 配置 / 状态 ----------
function ensureDataDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

function initPaths(pluginConfig) {
  const base = (pluginConfig && pluginConfig.dataDir) || PLUGIN_DIR
  ensureDataDir(base)
  paths = {
    config: join(base, 'selfwake.json'),
    state: join(base, 'selfwake.state.json'),
    log: join(base, 'selfwake.log'),
  }
  return paths
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object') return base
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      base[k] = deepMerge(base[k], v)
    } else if (v !== undefined) {
      base[k] = v
    }
  }
  return base
}

function normalizeConfig(raw) {
  const c = JSON.parse(JSON.stringify(raw || {}))
  const out = deepMerge(JSON.parse(JSON.stringify(DEFAULTS)), c)
  out.targetSessionId = String(out.targetSessionId || '').trim()
  out.windows = Array.isArray(out.windows)
    ? out.windows
        .map((w) => ({ days: normalizeDays(w && w.days), from: String((w && w.from) || '08:00'), to: String((w && w.to) || '23:30') }))
        .filter((w) => parseHM(w.from) != null && parseHM(w.to) != null)
    : []
  out.defaultIntervalMinutes = clampInt(out.defaultIntervalMinutes, 0, 60 * 24 * 30, 120)
  out.minIntervalMinutes = clampInt(out.minIntervalMinutes, 0, 60 * 24 * 30, 0)
  out.maxPerDay = clampInt(out.maxPerDay, 0, 1000, 6)
  out.wakeRules = String(out.wakeRules || '')
  out.wakeAdvice = String(out.wakeAdvice || '')
  out.pausedUntil = out.pausedUntil ? String(out.pausedUntil) : null
  const pv = out.peakValley = out.peakValley || {}
  pv.mode = ['factor', 'defer', 'off'].includes(pv.mode) ? pv.mode : 'factor'
  pv.peakWindows = Array.isArray(pv.peakWindows)
    ? pv.peakWindows
        .map((w) => ({ days: normalizeDays(w && w.days), from: String((w && w.from) || '09:00'), to: String((w && w.to) || '12:00') }))
        .filter((w) => parseHM(w.from) != null && parseHM(w.to) != null)
    : []
  pv.holidays = Array.isArray(pv.holidays) ? pv.holidays.map((x) => String(x).trim()).filter(Boolean) : []
  pv.peakIntervalFactor = clampNum(pv.peakIntervalFactor, 1, 20, 1.5)
  pv.peakCapFactor = clampNum(pv.peakCapFactor, 0.05, 1, 0.5)
  pv.valleyIntervalFactor = clampNum(pv.valleyIntervalFactor, 0.05, 20, 1)
  pv.autoDetect = pv.autoDetect !== false
  out.peakValley = pv
  return out
}

function clampInt(v, min, max, dflt) {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return dflt
  return Math.min(max, Math.max(min, n))
}
function clampNum(v, min, max, dflt) {
  const n = Number(v)
  if (!Number.isFinite(n)) return dflt
  return Math.min(max, Math.max(min, n))
}

function loadConfig() {
  let raw = {}
  if (paths && existsSync(paths.config)) {
    try {
      raw = JSON.parse(readFileSync(paths.config, 'utf8'))
    } catch (e) {
      raw = {}
    }
  } else if (bootConfig) {
    raw = bootConfig
  }
  cfg = normalizeConfig(raw)
  if (bootConfig && bootConfig.sessionId && !cfg.targetSessionId) cfg.targetSessionId = String(bootConfig.sessionId)
  if (paths && (!existsSync(paths.config) || raw.sessionId === undefined)) saveConfig()
  return cfg
}

function saveConfig() {
  try {
    writeFileSync(paths.config, JSON.stringify(cfg, null, 2), 'utf8')
  } catch (e) {
    log('config_write_failed', { error: String(e && e.message) })
  }
}

function loadState() {
  if (paths && existsSync(paths.state)) {
    try {
      const s = JSON.parse(readFileSync(paths.state, 'utf8'))
      state = { day: '', count: 0, lastWakeAt: null, pendingAt: null, pendingId: null, pendingKind: null, log: [], ...s }
    } catch (e) {
      /* 坏文件就重来 */
    }
  }
  state.log = Array.isArray(state.log) ? state.log.slice(-60) : []
  return state
}

function saveState() {
  try {
    writeFileSync(paths.state, JSON.stringify(state, null, 2), 'utf8')
  } catch (e) {
    /* 忽略 */
  }
}

function log(kind, extra = {}) {
  const entry = { ts: nowIso(), kind, ...extra }
  try {
    appendFileSync(paths.log, JSON.stringify(entry) + '\n', 'utf8')
  } catch (e) {
    /* 忽略 */
  }
  state.log = (state.log || []).concat(entry).slice(-60)
}

function resetDay() {
  const day = dayKey(new Date())
  if (state.day !== day) {
    state.day = day
    state.count = 0
    saveState()
  }
}

function todayCount() {
  resetDay()
  return state.count
}

function bumpCount(at) {
  resetDay()
  state.count += 1
  state.lastWakeAt = at || nowIso()
  saveState()
  return state.count
}

// ---------- 闸门 ----------
function gate(want) {
  const now = Date.now()
  if (!cfg.enabled) return { ok: false, blockedBy: '开关已关闭' }
  if (cfg.pausedUntil && Date.parse(cfg.pausedUntil) > now) {
    return { ok: false, blockedBy: `暂停到 ${fmt(new Date(cfg.pausedUntil))}` }
  }
  if (!cfg.targetSessionId) return { ok: false, blockedBy: '未设置目标会话' }

  let at = new Date(want)
  if (!Number.isFinite(at.getTime())) at = new Date(now + 3000)
  const adjusted = []
  if (at.getTime() < now + 3000) {
    at = new Date(now + 3000)
    adjusted.push('已过点→立刻')
  }

  // 时间段
  if (cfg.windows.length) {
    if (!inAnyWindow(at)) {
      const o = nextOpening(at)
      if (!o) return { ok: false, blockedBy: '时间段内没有可醒窗口' }
      at = o
      adjusted.push('窗口外→推到下一个窗口')
    }
  }

  // 峰谷
  const pv = cfg.peakValley
  let intervalScale = 1
  let capScale = 1
  if (pv.mode === 'factor') {
    if (isPeak(at)) {
      intervalScale = pv.peakIntervalFactor
      capScale = pv.peakCapFactor
      adjusted.push(`峰段（间隔×${pv.peakIntervalFactor}）`)
    } else {
      intervalScale = pv.valleyIntervalFactor
    }
  } else if (pv.mode === 'defer' && isPeak(at)) {
    at = nextValleyStart(at)
    adjusted.push('峰段→推到谷段')
  }

  // 每日上限
  if (cfg.maxPerDay > 0) {
    const cap = Math.max(1, Math.floor(cfg.maxPerDay * capScale))
    if (todayCount() >= cap) return { ok: false, blockedBy: `每日上限（今天 ${todayCount()}/${cap}）` }
  }

  // 最小间隔
  if (cfg.minIntervalMinutes > 0 && state.lastWakeAt) {
    const earliest = Date.parse(state.lastWakeAt) + cfg.minIntervalMinutes * 60000
    if (at.getTime() < earliest) {
      at = new Date(earliest)
      adjusted.push('最小间隔')
      if (cfg.windows.length && !inAnyWindow(at)) {
        const o = nextOpening(at)
        if (o) at = o
      }
    }
  }

  return { ok: true, at, adjusted, intervalScale, capScale }
}

// ---------- 醒 / 排 ----------
function buildPrompt(kind, intent) {
  const n = todayCount()
  const lines = []
  lines.push(`（自唤醒 · 第 ${n + 1} 次）`)
  lines.push('醒来了。不必只做一件，想干什么就干什么；不想干就继续睡。中间想换事、想停、想接着干，都行。')
  if (kind === 'catchup') lines.push('注意：你原来的闹钟被跳过了（DSH 未打开等不可抗原因），这是补醒，不是新的一跳。')
  if (intent) lines.push(`\n上一跳留下的意图：${intent}`)
  if (cfg.wakeRules && cfg.wakeRules.trim()) lines.push(`\n必须遵守：\n${cfg.wakeRules.trim()}`)
  if (cfg.wakeAdvice && cfg.wakeAdvice.trim()) lines.push(`\n可以往这些方向想（只是建议）：\n${cfg.wakeAdvice.trim()}`)
  lines.push(`\n现在 ${fmt(new Date())}，今天已醒 ${n} 次。用 self_wake 排下一次（in_minutes / at；0 = 做完立刻再醒）。`)
  return lines.join('\n')
}

async function cancelPending() {
  const id = state.pendingId
  state.pendingId = null
  state.pendingAt = null
  state.pendingKind = null
  saveState()
  if (!id) return
  try {
    await ctx.schedule.edit({ id, action: 'delete' })
  } catch (e) {
    /* 可能已被外部删掉 */
  }
}

async function createWake(atDate, kind, opts = {}) {
  const g = gate(atDate)
  if (!g.ok) {
    log('blocked', { kind, why: g.blockedBy })
    return { ok: false, why: g.blockedBy }
  }
  await cancelPending()
  const at = g.at
  const secs = Math.max(3, Math.round((at.getTime() - Date.now()) / 1000))
  const prompt = buildPrompt(kind, opts.intent)
  let created = null
  try {
    created = await ctx.schedule.create({
      title: TITLE,
      prompt,
      timing: { kind: 'after', after_seconds: secs },
      target: { kind: 'session', sessionId: cfg.targetSessionId },
    })
  } catch (e) {
    log('arm_failed', { at: at.toISOString(), error: String(e && e.message) })
    return { ok: false, why: `排程失败：${String(e && e.message)}` }
  }
  state.pendingId = created && created.id ? created.id : null
  state.pendingAt = at.toISOString()
  state.pendingKind = kind
  saveState()
  log('arm', { at: state.pendingAt, id: state.pendingId, kind, adjusted: g.adjusted })
  return { ok: true, at: at.toISOString(), adjusted: g.adjusted, id: state.pendingId }
}

async function armFallback(fromMs, kind = 'fallback') {
  const base = cfg.defaultIntervalMinutes > 0 ? cfg.defaultIntervalMinutes : 0
  let at = new Date(fromMs + base * 60000)
  const g = gate(at)
  if (!g.ok) {
    log('blocked', { kind, why: g.blockedBy })
    return { ok: false, why: g.blockedBy }
  }
  return createWake(g.at, kind)
}

function deliverNow(kind, intent) {
  // 立刻醒：不走闸门的时间段/峰谷推后，但开关/暂停/目标会话仍要检查
  if (!cfg.enabled) return Promise.resolve({ ok: false, why: '开关已关闭' })
  if (cfg.pausedUntil && Date.parse(cfg.pausedUntil) > Date.now()) return Promise.resolve({ ok: false, why: '暂停中' })
  if (!cfg.targetSessionId) return Promise.resolve({ ok: false, why: '未设置目标会话' })
  const at = new Date(Date.now() + 3000)
  return createWake(at, kind, { intent })
}

async function tick() {
  try {
    resetDay()
    if (!cfg.enabled) return
    const due = state.pendingAt ? Date.parse(state.pendingAt) : null
    if (due && due <= Date.now() + 1000) {
      state.pendingAt = null
      state.pendingId = null
      state.pendingKind = null
      bumpCount(new Date(due).toISOString())
      log('wake', { at: new Date(due).toISOString() })
      await armFallback(Date.now(), 'fallback')
      return
    }
    if (!state.pendingAt) {
      await armFallback(Date.now(), 'fallback')
    }
  } catch (e) {
    log('tick_error', { error: String(e && e.message) })
  }
}

async function boot() {
  try {
    loadConfig()
    loadState()
    resetDay()
    // 接管已存在的自唤醒任务（重启后 schedule 库还在）
    let adopted = null
    try {
      const r = await ctx.schedule.list({ active: true, limit: 100 })
      const items = Array.isArray(r) ? r : (r && r.items) || []
      adopted = items.find((x) => x && x.title === TITLE && (!cfg.targetSessionId || (x.target && x.target.sessionId) === cfg.targetSessionId))
    } catch (e) {
      /* 读不到就按状态文件走 */
    }
    if (adopted) {
      state.pendingId = adopted.id
      state.pendingAt = adopted.scheduledAt || adopted.scheduled_at || state.pendingAt
      saveState()
      log('adopt', { id: adopted.id, at: state.pendingAt })
      return
    }
    const missed = state.pendingAt && Date.parse(state.pendingAt) <= Date.now()
    if (missed && cfg.bootCatchUp) {
      log('catchup', { missedAt: state.pendingAt })
      state.pendingAt = null
      state.pendingId = null
      bumpCount(state.pendingAt || nowIso())
      await deliverNow('catchup')
      return
    }
    await armFallback(Date.now(), 'boot')
  } catch (e) {
    log('boot_error', { error: String(e && e.message) })
  }
}

// ---------- 工具 ----------
const WAKE_TOOL = {
  name: 'self_wake',
  description:
    '排下一次自主唤醒（会替换已有的自唤醒任务，永远只保留一条）。in_minutes 或 at 至少给一个。0 分钟 = 做完这轮立刻再醒。越界会被推到最近的可醒时间。',
  parameters: {
    type: 'object',
    properties: {
      in_minutes: { type: 'integer', description: '多少分钟后醒（0 = 立刻）', minimum: 0 },
      at: { type: 'string', description: '绝对时间：HH:MM（今天/已过则立即）或 YYYY-MM-DD HH:MM' },
      intent: { type: 'string', description: '这一跳打算干什么（写进唤醒消息）' },
    },
    additionalProperties: false,
  },
}

const STATUS_TOOL = {
  name: 'self_wake_status',
  description: '看自唤醒状态：下次几点、今天醒了几次、卡在哪、目标会话是否在线。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
}

function parseAt(atStr) {
  if (!atStr) return null
  const s = String(atStr).trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/.exec(s)
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
  m = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (m) {
    const d = new Date()
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    return d
  }
  return null
}

async function toolSelfWake(args = {}) {
  loadConfig()
  resetDay()
  const intent = typeof args.intent === 'string' ? args.intent : ''
  let want = null
  if (args.in_minutes != null && Number.isFinite(Number(args.in_minutes))) {
    const scale = isPeak(new Date()) ? cfg.peakValley.peakIntervalFactor : cfg.peakValley.valleyIntervalFactor
    const mins = Number(args.in_minutes) * (cfg.peakValley.mode === 'factor' ? scale : 1)
    want = new Date(Date.now() + Math.max(0, mins) * 60000)
  } else if (args.at) {
    want = parseAt(args.at)
    if (!want) return { ok: false, why: `看不懂的时间：${args.at}` }
  } else {
    return { ok: false, why: 'in_minutes 或 at 至少给一个' }
  }
  const r = await createWake(want, 'self', { intent })
  if (!r.ok) return { ok: false, why: r.why, state: await statusPayload() }
  return { ok: true, at: r.at, adjusted: r.adjusted, id: r.id }
}

function liveSessions() {
  try {
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const list = agents && typeof agents.list === 'function' ? agents.list() : []
    return (list || []).map((a) => ({
      id: a && a.id,
      cwd: a && a.session && a.session.header && a.session.header.cwd,
      alive: true,
    }))
  } catch (e) {
    return []
  }
}

function describePending() {
  if (!state.pendingAt) return null
  const d = new Date(state.pendingAt)
  return { at: state.pendingAt, local: fmt(d), kind: state.pendingKind, in_minutes: Math.round((d.getTime() - Date.now()) / 60000) }
}

async function statusPayload() {
  loadConfig()
  resetDay()
  const target = liveSessions().find((s) => s.id === cfg.targetSessionId) || null
  const g = state.pendingAt ? gate(new Date(state.pendingAt)) : null
  return {
    enabled: cfg.enabled,
    pausedUntil: cfg.pausedUntil,
    targetSessionId: cfg.targetSessionId,
    targetAlive: !!target,
    today: { day: dayKey(new Date()), count: state.count, cap: cfg.maxPerDay > 0 ? cfg.maxPerDay : null },
    lastWakeAt: state.lastWakeAt,
    pending: describePending(),
    blockedBy: g && !g.ok ? g.blockedBy : null,
    next: g && g.ok ? { at: g.at.toISOString(), local: fmt(g.at), adjusted: g.adjusted } : null,
    liveSessions: liveSessions(),
    peakValley: cfg.peakValley,
    windows: cfg.windows,
    defaultIntervalMinutes: cfg.defaultIntervalMinutes,
    minIntervalMinutes: cfg.minIntervalMinutes,
    maxPerDay: cfg.maxPerDay,
    wakeRulesLen: cfg.wakeRules.length,
    wakeAdviceLen: cfg.wakeAdvice.length,
    now: nowIso(),
  }
}

async function toolStatus() {
  return statusPayload()
}

// ---------- HTTP ----------
function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
  })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve) => {
    let buf = ''
    req.on('data', (c) => {
      buf += c
      if (buf.length > 1024 * 512) req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(buf ? JSON.parse(buf) : {})
      } catch (e) {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

async function handle(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
    })
    res.end()
    return
  }
  const url = new URL(req.url, 'http://127.0.0.1')
  const p = url.pathname.replace(/^\/api\/selfwake/, '').replace(/\/+$/, '') || '/'
  try {
    if (req.method === 'GET' && p === '/state') return send(res, 200, await statusPayload())
    if (req.method === 'GET' && p === '/config') return send(res, 200, loadConfig())
    if (req.method === 'GET' && p === '/log') {
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 20)))
      return send(res, 200, { items: (state.log || []).slice(-limit) })
    }
    if (req.method === 'POST' && p === '/config') {
      const patch = await readBody(req)
      const before = JSON.parse(JSON.stringify(cfg))
      cfg = normalizeConfig(deepMerge(before, patch || {}))
      saveConfig()
      log('config', { keys: Object.keys(patch || {}) })
      const keepPending = !!(state.pendingAt && Date.parse(state.pendingAt) > Date.now() + 30000)
      let r = { ok: true, why: null }
      if (!keepPending) {
        await cancelPending()
        r = await armFallback(Date.now(), 'config')
      } else {
        log('config_keep_pending', { at: state.pendingAt })
      }
      return send(res, 200, { ok: true, blockedBy: r.ok ? null : r.why, config: cfg })
    }
    if (req.method === 'POST' && p === '/wake') {
      const r = await deliverNow('manual')
      if (r.ok) bumpCount(nowIso())
      return send(res, r.ok ? 200 : 409, r)
    }
    if (req.method === 'POST' && p === '/pause') {
      const body = await readBody(req)
      const until = body && body.until ? new Date(body.until).toISOString() : null
      cfg.pausedUntil = until
      saveConfig()
      log('pause', { until })
      await cancelPending()
      return send(res, 200, { ok: true, pausedUntil: cfg.pausedUntil })
    }
    if (req.method === 'POST' && p === '/resume') {
      cfg.pausedUntil = null
      saveConfig()
      const r = await armFallback(Date.now(), 'resume')
      return send(res, 200, { ok: true, blockedBy: r.ok ? null : r.why })
    }
    if (req.method === 'POST' && p === '/clear-today') {
      resetDay()
      state.count = 0
      state.lastWakeAt = null
      saveState()
      log('clear_today', {})
      return send(res, 200, { ok: true })
    }
    return send(res, 404, { ok: false, error: 'not found', path: p })
  } catch (e) {
    log('http_error', { path: p, error: String(e && e.message) })
    return send(res, 500, { ok: false, error: String(e && e.message) })
  }
}

// 工具按 DSH 契约注册：register(definition, options?)，definition 必须带 output+execute（见 tools 服务契约）
function registerTool(tctx, def, handler) {
  tctx.effect(() =>
    tctx.get('tools').register({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
      },
      execute: async (args) => handler(args || {}),
    }),
  )
  return 'ok'
}

// ---------- 组装 ----------
export function apply(cordisCtx, pluginConfig = {}) {
  ctx = cordisCtx
  bootConfig = { ...(pluginConfig || {}) }
  initPaths(pluginConfig)
  loadConfig()
  loadState()
  resetDay()

  ctx.inject(['tools'], (tctx) => {
    registerTool(tctx, WAKE_TOOL, (args) => toolSelfWake(args))
    registerTool(tctx, STATUS_TOOL, () => toolStatus())
  })

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() =>
      webCtx.get('webServer').register({ kind: 'prefix', path: '/api/selfwake', handler: (req, res) => handle(req, res) }),
    )
  })

  ctx.effect(() => {
    bootTimer = setTimeout(() => boot(), 1500)
    tickTimer = setInterval(() => tick(), 20000)
    return () => {
      if (bootTimer) clearTimeout(bootTimer)
      if (tickTimer) clearInterval(tickTimer)
    }
  }, 'selfwake-clock')

  log('ready', { dataDir: pluginConfig && pluginConfig.dataDir ? pluginConfig.dataDir : PLUGIN_DIR })
}

export default { name, inject, apply }
