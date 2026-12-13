/**
 * dsh-selfwake · 浏览器半端（v2）
 * - 设置 › 插件 › 自唤醒：完整面板
 * - 侧栏底部：一行状态（下次几点 / 暂停 / 断链）+ 浮层快捷操作
 * 通信：宿主的 /api/selfwake/*（同源，无需 token）
 */
window.__ModuleLoader__.load({
  id: 'dsh-selfwake',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const API = '/api/selfwake'
    const DAYS = [
      ['一', 1],
      ['二', 2],
      ['三', 3],
      ['四', 4],
      ['五', 5],
      ['六', 6],
      ['日', 0],
    ]

    const asJson = async (res) => {
      if (!res.ok) {
        let msg = ''
        try {
          const b = await res.json()
          msg = b && b.why ? b.why : b && b.error ? b.error : ''
        } catch (e) {
          /* ignore */
        }
        throw new Error(msg || 'HTTP ' + res.status)
      }
      return res.json()
    }
    const jget = (p) => fetch(API + p, { credentials: 'same-origin' }).then(asJson)
    const jpost = (p, body) =>
      fetch(API + p, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(asJson)

    const hm = (iso) => {
      if (!iso) return '—'
      const d = new Date(iso)
      if (!Number.isFinite(d.getTime())) return '—'
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    }
    const dayLabel = (iso) => {
      if (!iso) return ''
      const d = new Date(iso)
      const t = new Date()
      const same = d.toDateString() === t.toDateString()
      const y = new Date(t.getTime() - 86400000)
      if (same) return '今天'
      if (d.toDateString() === y.toDateString()) return '明天'
      return `${d.getMonth() + 1}/${d.getDate()}`
    }
    const relMinutes = (iso) => {
      if (!iso) return ''
      const m = Math.round((new Date(iso).getTime() - Date.now()) / 60000)
      if (m < 0) return `${-m} 分钟前`
      if (m < 60) return `${m} 分钟后`
      if (m < 60 * 24) return `${Math.floor(m / 60)} 小时后`
      return `${Math.floor(m / 1440)} 天后`
    }

    function Dot({ kind }) {
      return h('span', { className: 'sw-dot sw-dot-' + kind })
    }

    function WindowEditor({ windows, onChange }) {
      const set = (i, patch) => onChange(windows.map((w, idx) => (idx === i ? { ...w, ...patch } : w)))
      const remove = (i) => onChange(windows.filter((_, idx) => idx !== i))
      const add = () => onChange([...(windows || []), { days: [1, 2, 3, 4, 5], from: '08:00', to: '23:30' }])
      return h(
        'div',
        { className: 'sw-win-list' },
        (windows || []).map((w, i) =>
          h(
            'div',
            { className: 'sw-win-row', key: i },
            h(
              'div',
              { className: 'sw-days' },
              DAYS.map(([label, v]) =>
                h(
                  'button',
                  {
                    key: v,
                    type: 'button',
                    className: 'sw-day' + (w.days && w.days.includes(v) ? ' on' : ''),
                    onClick: () =>
                      set(i, {
                        days: w.days && w.days.includes(v) ? w.days.filter((x) => x !== v) : [...(w.days || []), v],
                      }),
                  },
                  label,
                ),
              ),
            ),
            h('input', {
              type: 'time',
              className: 'sw-time',
              value: w.from || '08:00',
              onChange: (e) => set(i, { from: e.target.value }),
            }),
            h('span', { className: 'sw-sep' }, '–'),
            h('input', {
              type: 'time',
              className: 'sw-time',
              value: w.to || '23:30',
              onChange: (e) => set(i, { to: e.target.value }),
            }),
            h('button', { type: 'button', className: 'sw-btn sw-btn-ghost', onClick: () => remove(i), title: '删除' }, '×'),
          ),
        ),
        h('button', { type: 'button', className: 'sw-btn sw-btn-ghost', onClick: add }, '+ 加一段'),
      )
    }

    function Num({ label, value, onChange, min, max, step, suffix }) {
      return h(
        'label',
        { className: 'sw-num' },
        h('span', null, label),
        h(
          'span',
          { className: 'sw-num-box' },
          h('input', {
            type: 'number',
            value: value,
            min: min,
            max: max,
            step: step || 1,
            onChange: (e) => onChange(Number(e.target.value)),
          }),
          suffix ? h('em', null, suffix) : null,
        ),
      )
    }

    function StatusCard({ s }) {
      const dot = !s ? 'idle' : !s.enabled ? 'off' : s.blockedBy ? 'warn' : s.pending ? 'ok' : 'error'
      const nextText = s && s.pending ? `${dayLabel(s.pending.at)} ${String(s.pending.local || '').slice(11)}` : '—'
      return h(
        'div',
        { className: 'sw-card sw-status' },
        h(
          'div',
          { className: 'sw-status-main' },
          h(Dot, { kind: dot }),
          h('div', { className: 'sw-status-line' }, h('b', null, nextText), s && s.pending ? h('span', { className: 'sw-muted' }, ` · ${relMinutes(s.pending.at)}`) : null),
          h('div', { className: 'sw-muted sw-small' }, s && s.pending ? `原因：${s.pending.kind || '—'}` : '没有排程（链路断）'),
        ),
        h(
          'div',
          { className: 'sw-status-meta' },
          h('div', null, '今天 ', h('b', null, s ? s.today.count : '?'), s && s.today.cap ? ` / ${s.today.cap}` : ' / 不限', ' 次'),
          h('div', { className: 'sw-muted' }, s && s.lastWakeAt ? `上次 ${relMinutes(s.lastWakeAt)}` : '还没醒过'),
          h('div', { className: 'sw-muted' }, s && s.pausedUntil ? `暂停到 ${hm(s.pausedUntil)}` : s && !s.enabled ? '已关闭' : '运行中'),
        ),
        s && s.blockedBy ? h('div', { className: 'sw-blocked' }, '卡在哪：', s.blockedBy) : null,
        s && s.targetSessionId && !s.targetAlive
          ? h('div', { className: 'sw-blocked' }, '目标会话不在线：', String(s.targetSessionId).slice(0, 24) + '…')
          : null,
      )
    }

    function Panel() {
      const [s, setS] = useState(null)
      const [cfg, setCfg] = useState(null)
      const [log, setLog] = useState([])
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState(null)
      const [pauseAt, setPauseAt] = useState('')
      const alive = useRef(true)

      const flash = (text, kind) => {
        setMsg({ text, kind: kind || 'ok' })
        setTimeout(() => {
          if (alive.current) setMsg(null)
        }, 3200)
      }

      const loadState = useCallback(async () => {
        try {
          const r = await jget('/state')
          if (alive.current) setS(r)
        } catch (e) {
          if (alive.current) setS((prev) => prev || { error: String(e && e.message) })
        }
      }, [])
      const loadCfg = useCallback(async () => {
        const r = await jget('/config')
        if (alive.current) setCfg(r)
      }, [])
      const loadLog = useCallback(async () => {
        try {
          const r = await jget('/log?limit=12')
          if (alive.current) setLog(r.items || [])
        } catch (e) {
          /* ignore */
        }
      }, [])

      useEffect(() => {
        alive.current = true
        loadState()
        loadCfg()
        loadLog()
        const t = setInterval(() => {
          loadState()
        }, 5000)
        return () => {
          alive.current = false
          clearInterval(t)
        }
      }, [])

      const put = (patch) => setCfg((prev) => ({ ...(prev || {}), ...patch }))
      const putPV = (patch) => setCfg((prev) => ({ ...(prev || {}), peakValley: { ...((prev && prev.peakValley) || {}), ...patch } }))

      const save = async () => {
        if (!cfg) return
        setBusy(true)
        try {
          await jpost('/config', {
            enabled: cfg.enabled,
            pausedUntil: cfg.pausedUntil || null,
            targetSessionId: cfg.targetSessionId,
            windows: cfg.windows,
            defaultIntervalMinutes: cfg.defaultIntervalMinutes,
            minIntervalMinutes: cfg.minIntervalMinutes,
            maxPerDay: cfg.maxPerDay,
            peakValley: cfg.peakValley,
            wakeRules: cfg.wakeRules,
            wakeAdvice: cfg.wakeAdvice,
          })
          await loadState()
          await loadLog()
          flash('已保存，下一跳按新配置算')
        } catch (e) {
          flash('保存失败：' + (e && e.message), 'err')
        } finally {
          setBusy(false)
        }
      }

      const act = async (p, body, okText) => {
        setBusy(true)
        try {
          const r = await jpost(p, body)
          await loadState()
          await loadLog()
          flash(r && r.why ? r.why : okText || '已完成', r && r.ok === false ? 'err' : 'ok')
        } catch (e) {
          flash('失败：' + (e && e.message), 'err')
        } finally {
          setBusy(false)
        }
      }

      const pause30 = () => {
        const d = new Date(Date.now() + 30 * 60000).toISOString()
        act('/pause', { until: d }, '暂停 30 分钟')
      }
      const pauseTomorrow = () => {
        const d = new Date()
        d.setDate(d.getDate() + 1)
        d.setHours(8, 0, 0, 0)
        act('/pause', { until: d.toISOString() }, '暂停到明天 08:00')
      }

      if (!cfg) {
        return h('div', { className: 'sw-root' }, h('div', { className: 'sw-muted' }, s && s.error ? '读不到状态：' + s.error : '加载中…'))
      }

      const pv = cfg.peakValley || {}
      return h(
        'div',
        { className: 'sw-root' },
        h(
          'div',
          { className: 'sw-head' },
          h('div', null, h('h3', null, '自唤醒'), h('div', { className: 'sw-muted sw-small' }, '醒来只做一件事，做完自己排下一跳；间隔 0 = 立刻换一件。')),
          h(
            'button',
            { type: 'button', className: 'sw-btn' + (cfg.enabled ? ' sw-on' : ''), onClick: () => put({ enabled: !cfg.enabled }) },
            cfg.enabled ? '开' : '关',
          ),
        ),

        h(StatusCard, { s }),

        h(
          'div',
          { className: 'sw-card' },
          h('div', { className: 'sw-card-title' }, '节奏'),
          h(
            'div',
            { className: 'sw-row' },
            h('div', { className: 'sw-label' }, '暂停到'),
            h('input', {
              type: 'datetime-local',
              className: 'sw-input',
              value: pauseAt,
              onChange: (e) => setPauseAt(e.target.value),
            }),
            h(
              'button',
              { type: 'button', className: 'sw-btn', onClick: () => act('/pause', { until: pauseAt ? new Date(pauseAt).toISOString() : null }, '已暂停') },
              '暂停',
            ),
            h('button', { type: 'button', className: 'sw-btn', onClick: () => act('/resume', {}, '已继续') }, '继续'),
            h('button', { type: 'button', className: 'sw-btn sw-btn-ghost', onClick: pause30 }, '停 30 分'),
            h('button', { type: 'button', className: 'sw-btn sw-btn-ghost', onClick: pauseTomorrow }, '停到明早'),
          ),
          h(
            'div',
            { className: 'sw-row sw-row-top' },
            h('div', { className: 'sw-label' }, '时间段'),
            h(WindowEditor, { windows: cfg.windows || [], onChange: (w) => put({ windows: w }) }),
          ),
          h('div', { className: 'sw-muted sw-small' }, '空表 = 24 小时全放行；支持跨午夜（如 23:30–01:00）。'),
          h(
            'div',
            { className: 'sw-row' },
            h(Num, { label: '每次醒后重排', value: cfg.defaultIntervalMinutes, onChange: (v) => put({ defaultIntervalMinutes: v }), min: 0, max: 43200, suffix: '分钟' }),
            h(Num, { label: '最小间隔', value: cfg.minIntervalMinutes, onChange: (v) => put({ minIntervalMinutes: v }), min: 0, max: 43200, suffix: '分钟' }),
            h(Num, { label: '每天最多', value: cfg.maxPerDay, onChange: (v) => put({ maxPerDay: v }), min: 0, max: 1000, suffix: '次' }),
          ),
          h('div', { className: 'sw-muted sw-small' }, '重排=兜底值，醒来时可用 self_wake 覆盖；0 = 不限。'),
        ),

        h(
          'div',
          { className: 'sw-card' },
          h('div', { className: 'sw-card-title' }, '峰谷（计价）'),
          h(
            'div',
            { className: 'sw-row' },
            h('div', { className: 'sw-label' }, '模式'),
            h(
              'select',
              { className: 'sw-input', value: pv.mode || 'factor', onChange: (e) => putPV({ mode: e.target.value }) },
              h('option', { value: 'factor' }, 'factor：峰段间隔×倍、上限×倍'),
              h('option', { value: 'defer' }, 'defer：峰段一律推到谷段'),
              h('option', { value: 'off' }, 'off：不看峰谷'),
            ),
            h(
              'label',
              { className: 'sw-check' },
              h('input', { type: 'checkbox', checked: pv.weekendValley !== false, onChange: (e) => putPV({ weekendValley: e.target.checked }) }),
              '周末算谷',
            ),
          ),
          h(
            'div',
            { className: 'sw-row sw-row-top' },
            h('div', { className: 'sw-label' }, '峰段'),
            h(WindowEditor, { windows: pv.peakWindows || [], onChange: (w) => putPV({ peakWindows: w }) }),
          ),
          h(
            'div',
            { className: 'sw-row' },
            h(Num, { label: '峰段间隔×', value: pv.peakIntervalFactor, onChange: (v) => putPV({ peakIntervalFactor: v }), min: 1, max: 20, step: 0.1 }),
            h(Num, { label: '峰段上限×', value: pv.peakCapFactor, onChange: (v) => putPV({ peakCapFactor: v }), min: 0.05, max: 1, step: 0.05 }),
            h(Num, { label: '谷段间隔×', value: pv.valleyIntervalFactor, onChange: (v) => putPV({ valleyIntervalFactor: v }), min: 0.05, max: 20, step: 0.05 }),
          ),
          h(
            'div',
            { className: 'sw-row' },
            h('div', { className: 'sw-label' }, '节假日'),
            h('input', {
              className: 'sw-input sw-wide',
              placeholder: 'YYYY-MM-DD，逗号分隔；这些天算谷',
              value: (pv.holidays || []).join(', '),
              onChange: (e) => putPV({ holidays: e.target.value.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean) }),
            }),
          ),
        ),

        h(
          'div',
          { className: 'sw-card' },
          h('div', { className: 'sw-card-title' }, '醒来做什么'),
          h('div', { className: 'sw-muted sw-small' }, '两档都会原样写进唤醒消息：第一档是必须遵守，第二档只是方向。'),
          h('textarea', {
            className: 'sw-text',
            rows: 4,
            placeholder: '硬性要求：必须做 / 不许做的事',
            value: cfg.wakeRules || '',
            maxLength: 2000,
            onChange: (e) => put({ wakeRules: e.target.value }),
          }),
          h('textarea', {
            className: 'sw-text',
            rows: 4,
            placeholder: '建议：可以往这些方向想（不强制）',
            value: cfg.wakeAdvice || '',
            maxLength: 2000,
            onChange: (e) => put({ wakeAdvice: e.target.value }),
          }),
        ),

        h(
          'div',
          { className: 'sw-card' },
          h('div', { className: 'sw-card-title' }, '目标会话'),
          h(
            'div',
            { className: 'sw-row' },
            h('input', {
              className: 'sw-input sw-wide',
              placeholder: 'session-…',
              value: cfg.targetSessionId || '',
              onChange: (e) => put({ targetSessionId: e.target.value }),
            }),
            h(
              'select',
              {
                className: 'sw-input',
                value: '',
                onChange: (e) => {
                  if (e.target.value) put({ targetSessionId: e.target.value })
                },
              },
              h('option', { value: '' }, '从在线会话里选…'),
              ((s && s.liveSessions) || []).map((x) => h('option', { key: x.id, value: x.id }, String(x.id).slice(0, 20) + '…')),
            ),
          ),
          s && s.targetSessionId && !s.targetAlive
            ? h('div', { className: 'sw-blocked' }, '这个会话现在不在线；写错或归档了就换一个。')
            : null,
        ),

        h(
          'div',
          { className: 'sw-actions' },
          h('button', { type: 'button', className: 'sw-btn sw-primary', disabled: busy, onClick: save }, busy ? '保存中…' : '保存配置'),
          h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: () => act('/wake', {}, '立刻叫醒一次') }, '立即醒一次'),
          h('button', { type: 'button', className: 'sw-btn sw-btn-ghost', disabled: busy, onClick: () => act('/resume', {}, '已重排') }, '重排'),
          h('button', { type: 'button', className: 'sw-btn sw-btn-ghost', disabled: busy, onClick: () => act('/clear-today', {}, '今天计数已清零') }, '清空今天'),
          msg ? h('span', { className: 'sw-msg ' + (msg.kind === 'err' ? 'sw-msg-err' : '') }, msg.text) : null,
        ),

        h(
          'div',
          { className: 'sw-card' },
          h('div', { className: 'sw-card-title' }, '最近'),
          (log || []).length === 0
            ? h('div', { className: 'sw-muted' }, '还没有记录')
            : log
                .slice()
                .reverse()
                .map((it, i) =>
                  h(
                    'div',
                    { className: 'sw-log-row', key: i },
                    h('span', { className: 'sw-log-time' }, hm(it.ts)),
                    h('span', { className: 'sw-log-kind' }, it.kind),
                    h('span', { className: 'sw-muted sw-small' }, it.why || it.at || it.kind === 'wake' ? (it.at ? '· ' + String(it.at).slice(11, 16) : '') : ''),
                  ),
                ),
        ),
      )
    }

    function FooterAction({ wide }) {
      const [s, setS] = useState(null)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState(false)
      const ref = useRef(null)

      const load = useCallback(async () => {
        try {
          setS(await jget('/state'))
        } catch (e) {
          setS({ error: String(e && e.message) })
        }
      }, [])

      useEffect(() => {
        load()
        const t = setInterval(load, 5000)
        const onDoc = (e) => {
          if (ref.current && !ref.current.contains(e.target)) setOpen(false)
        }
        document.addEventListener('mousedown', onDoc)
        return () => {
          clearInterval(t)
          document.removeEventListener('mousedown', onDoc)
        }
      }, [])

      const act = async (p, body) => {
        setBusy(true)
        try {
          await jpost(p, body)
          await load()
        } catch (e) {
          /* ignore */
        } finally {
          setBusy(false)
        }
      }

      const dot = !s ? 'idle' : s.error ? 'error' : !s.enabled ? 'off' : s.blockedBy ? 'warn' : s.pending ? 'ok' : 'error'
      const label = !s ? '…' : !s.enabled ? '已关' : s.pausedUntil ? '暂停' : s.blockedBy ? '卡住' : s.pending ? hm(s.pending.local ? s.pending.at : null) : '断链'
      const nextText = s && s.pending ? `${dayLabel(s.pending.at)} ${String(s.pending.local || '').slice(11)}` : '—'

      return h(
        'div',
        { className: 'sw-foot', ref },
        h(
          'button',
          { type: 'button', className: 'sw-pill', onClick: () => setOpen((o) => !o), title: '自唤醒' },
          h(Dot, { kind: dot }),
          wide ? h('span', { className: 'sw-pill-label' }, label) : null,
        ),
        open
          ? h(
              'div',
              { className: 'sw-pop' },
              h('div', { className: 'sw-pop-title' }, '自唤醒'),
              h('div', { className: 'sw-pop-row' }, h('span', { className: 'sw-muted' }, '下次'), h('b', null, nextText)),
              s && s.pending ? h('div', { className: 'sw-muted sw-small' }, relMinutes(s.pending.at)) : null,
              s && s.blockedBy ? h('div', { className: 'sw-blocked' }, s.blockedBy) : null,
              s && s.pausedUntil ? h('div', { className: 'sw-muted sw-small' }, `暂停到 ${hm(s.pausedUntil)}`) : null,
              h(
                'div',
                { className: 'sw-pop-actions' },
                h('button', { type: 'button', className: 'sw-btn sw-primary', disabled: busy, onClick: () => act('/wake', {}) }, '立刻醒一次'),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'sw-btn',
                    disabled: busy,
                    onClick: () => act('/resume', {}),
                  },
                  '重排',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'sw-btn sw-btn-ghost',
                    disabled: busy,
                    onClick: () => act('/pause', { until: new Date(Date.now() + 30 * 60000).toISOString() }),
                  },
                  '停 30 分',
                ),
                h(
                  'button',
                  { type: 'button', className: 'sw-btn sw-btn-ghost', disabled: busy, onClick: () => act('/config', { enabled: !(s && s.enabled) }) },
                  s && s.enabled ? '关掉' : '打开',
                ),
              ),
              h('div', { className: 'sw-muted sw-small sw-pop-hint' }, '细节在 设置 › 插件 › 自唤醒'),
            )
          : null,
      )
    }

    const CSS = `
      .sw-root { padding: 4px 2px 24px; display: flex; flex-direction: column; gap: 14px; color: var(--dsw-alias-label-primary); font-size: 13px; }
      .sw-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .sw-head h3 { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
      .sw-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 12px; display: flex; flex-direction: column; gap: 8px; }
      .sw-card-title { font-weight: 600; font-size: 13px; }
      .sw-status { flex-direction: row; align-items: center; gap: 16px; flex-wrap: wrap; }
      .sw-status-main { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 2px; }
      .sw-status-line { display: flex; align-items: baseline; gap: 6px; font-size: 15px; }
      .sw-status-meta { display: flex; flex-direction: column; gap: 2px; text-align: right; }
      .sw-muted { color: var(--dsw-alias-label-secondary); }
      .sw-small { font-size: 12px; }
      .sw-blocked { color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
      .sw-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
      .sw-dot-ok { background: var(--dsw-alias-state-success-primary); box-shadow: 0 0 6px var(--dsw-alias-state-success-primary); }
      .sw-dot-warn { background: var(--dsw-alias-state-warn-primary); }
      .sw-dot-error { background: var(--dsw-alias-state-error-primary); }
      .sw-dot-off, .sw-dot-idle { background: var(--dsw-alias-state-idle-primary); }
      .sw-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sw-row-top { align-items: flex-start; }
      .sw-label { min-width: 72px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .sw-input, .sw-text { background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 5px 8px; font-size: 12px; font-family: inherit; }
      .sw-text { width: 100%; resize: vertical; line-height: 1.5; }
      .sw-wide { min-width: 260px; flex: 1; }
      .sw-win-list { display: flex; flex-direction: column; gap: 6px; flex: 1; }
      .sw-win-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .sw-days { display: flex; gap: 2px; }
      .sw-day { width: 22px; height: 22px; border-radius: 5px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); font-size: 11px; cursor: pointer; }
      .sw-day.on { background: var(--dsw-alias-brand-primary); color: #fff; border-color: transparent; }
      .sw-time { width: 92px; }
      .sw-sep { color: var(--dsw-alias-label-secondary); }
      .sw-num { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .sw-num-box { display: inline-flex; align-items: center; gap: 4px; }
      .sw-num input { width: 64px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 4px 6px; font-size: 12px; }
      .sw-num em { font-style: normal; font-size: 11px; }
      .sw-check { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .sw-btn { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
      .sw-btn:hover { border-color: var(--dsw-alias-border-l2); }
      .sw-btn-ghost { background: transparent; }
      .sw-primary { background: var(--dsw-alias-brand-primary); border-color: transparent; color: #fff; }
      .sw-btn:disabled { opacity: .5; cursor: default; }
      .sw-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sw-msg { font-size: 12px; color: var(--dsw-alias-state-success-primary); }
      .sw-msg-err { color: var(--dsw-alias-state-error-primary); }
      .sw-log-row { display: flex; gap: 8px; font-size: 12px; font-family: ui-monospace, monospace; }
      .sw-log-time { color: var(--dsw-alias-label-secondary); }
      .sw-log-kind { color: var(--dsw-alias-brand-primary); }
      .sw-foot { position: relative; display: flex; align-items: center; }
      .sw-pill { display: flex; align-items: center; gap: 6px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 999px; padding: 4px 8px; cursor: pointer; color: var(--dsw-alias-label-primary); font-size: 12px; }
      .sw-pill:hover { border-color: var(--dsw-alias-border-l2); }
      .sw-pill-label { font-variant-numeric: tabular-nums; }
      .sw-pop { position: fixed; left: 64px; bottom: 64px; width: 260px; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.25); padding: 12px; z-index: 1000; display: flex; flex-direction: column; gap: 8px; }
      .sw-pop-title { font-weight: 600; font-size: 13px; }
      .sw-pop-row { display: flex; justify-content: space-between; font-size: 13px; }
      .sw-pop-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .sw-pop-hint { margin-top: 2px; }
      @media (max-width: 720px) { .sw-status-meta { text-align: left; } }
    `

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-selfwake')
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove())

        slots.inject('settings.section', () =>
          slots.register(
            { name: 'settings.section', id: 'selfwake', order: 32, label: '自唤醒' },
            () => h(Panel),
          ),
        )
        slots.inject('sidebar.footer.action', () =>
          slots.register(
            { name: 'sidebar.footer.action', id: 'selfwake', order: 10, label: '自唤醒' },
            (props) => h(FooterAction, { wide: !!(props && props.wide) }),
          ),
        )
      },
    }
  },
})
