import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownToLine,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  RotateCcw,
  Settings2,
  X,
} from 'lucide-react'
import { pictureTokens, previewTokens } from '../shared/context.mjs'
import type { Conversation, Settings } from './agent'
import type { Attachment, Checkpoint, WindowStats } from './local'
import { attachments, isPicture } from './local'
import { activeWindow } from './models'
import { LengthSlider, showK } from './ContextSettings'

const format = (n: number) => (n >= 1000 ? +(n / 1000).toFixed(1) + 'k' : n.toLocaleString())
const money = (n: number) => '¥' + n.toFixed(n > 0 && n < 0.01 ? 4 : 2)
const parts: Record<string, string> = {
  instructions: '用户指令',
  memory: '任务记录',
  summary: '历史摘要',
  messages: '对话与附件',
  results: '工具过程',
  images: '图片',
  tools: '工具定义',
}
const colors = ['#64748b', '#8a72cc', '#18a385', 'var(--accent)', '#db9448', '#da6993', '#8196ab']

export function CompactNote({ checkpoint: c }: { checkpoint: Checkpoint }) {
  return (
    <details className="compact-note">
      <summary>
        <ArrowDownToLine />
        已压缩上下文
        <span>
          {format(c.before)} → {format(c.after)}
        </span>
        <ChevronDown />
      </summary>
      <div>
        <small>
          {new Date(c.at).toLocaleString()} · {c.source === 'model' ? '模型摘要' : '本地节选'}
        </small>
        {c.reason && <small>{c.reason}</small>}
        <p>{c.text}</p>
      </div>
    </details>
  )
}

function previewFiles(files: Attachment[]) {
  return files.reduce((sum, f) => sum + (f.image ? pictureTokens : previewTokens(f.text)), 0)
}

function estimate(chat: Conversation, system: string): WindowStats {
  const instructions = previewTokens(system)
  let images = 0
  const messages = chat.messages.reduce((n, m) => {
    if (m.error) return n
    const files = attachments(m)
    images += files.filter(isPicture).length * pictureTokens
    return (
      n +
      previewTokens(m.finalText || m.content) +
      files.reduce(
        (k, f) => k + (!isPicture(f) && f.blob ? Math.ceil(f.blob.size / 3) : previewTokens(f.text)),
        0,
      ) +
      6
    )
  }, 0)
  return {
    used: instructions + images + messages,
    limit: 0,
    reserve: 0,
    parts: { instructions, messages, images },
    estimated: true,
  }
}

function useAnchor(button: RefObject<HTMLButtonElement | null>, active: boolean, details: boolean) {
  const [pos, setPos] = useState({ x: 0, y: 0 })
  useLayoutEffect(() => {
    if (!active) return
    const place = () => {
      const b = button.current?.getBoundingClientRect()
      if (b) setPos({ x: b.x + b.width / 2, y: b.y - 8 })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const observer = new ResizeObserver(place)
    if (button.current?.parentElement?.parentElement)
      observer.observe(button.current.parentElement.parentElement)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      observer.disconnect()
    }
  }, [active, details, button])
  return pos
}

export function ContextMeter({
  settings,
  chat,
  draft,
  files,
  open,
  toggle,
  setWindow,
  reset,
  compact,
  auto,
  compressing,
  busy,
  configure,
}: {
  settings: Settings
  chat: Conversation
  draft: string
  files: Attachment[]
  open: boolean
  toggle: () => void
  setWindow: (v: number) => void
  reset: () => void
  compact: () => void
  auto: (v: boolean) => void
  compressing: boolean
  busy: boolean
  configure: () => void
}) {
  const [hover, setHover] = useState(false)
  const [details, setDetails] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const anchor = useAnchor(button, open || hover, details)
  const { max, base, windowK } = activeWindow(settings, chat.windows)
  const limit = windowK * 1000
  const stats = chat.stats ?? estimate(chat, settings.system)
  const extra = previewTokens(draft) + previewFiles(files)
  const used = stats.used + extra
  const isEstimate = stats.estimated || extra > 0
  const ratio = Math.min(used / limit, 1)
  const percent = Math.round(100 * ratio)
  const items = Object.entries({ ...stats.parts, messages: (stats.parts.messages || 0) + extra }).filter(
    ([, v]) => v > 0,
  )
  const sum = items.reduce((n, [, v]) => n + v, 0)
  const usage = [...chat.messages.flatMap((m) => (m.usage ? [m.usage] : [])), ...(chat.extraUsage ?? [])]
  const billed = usage.length > 0 && usage.every((u) => u.cost != null)
  const cost = usage.reduce((n, u) => n + (u.cost ?? 0), 0)
  const steps = chat.messages
    .flatMap((m) => m.steps ?? [])
    .filter((s) => s.shell || s.operation || s.plan || s.state === 'failed')
  const over = used > limit
  const description = percent + '% 已用（剩余 ' + (100 - percent) + '%）'
  const numbers = (isEstimate ? '预计 ' : '已用 ') + format(used) + ' 标记，共 ' + format(limit)
  const width = Math.min(354, window.innerWidth - 24)
  const left = (w: number) => Math.max(12, Math.min(anchor.x - w / 2, window.innerWidth - w - 12))
  const bottom = Math.max(12, Math.min(innerHeight - 260, innerHeight - anchor.y))
  const overlay = document.querySelector('.app')
  const big = details || anchor.y < 365
  const close = () => {
    setHover(false)
    setDetails(false)
    toggle()
  }
  useLayoutEffect(() => {
    if (!open) {
      setDetails(false)
      return
    }
    panel.current?.focus({ preventScroll: true })
  }, [open, details])
  if (!settings.context.indicator && !settings.context.showCost) return null
  return (
    <div className="picker context-picker">
      <button
        type="button"
        ref={button}
        className="context-meter"
        aria-label="上下文窗口"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-description={description + ' ' + numbers}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) setHover(true)
        }}
        onBlur={() => setHover(false)}
        onClick={
          open
            ? close
            : () => {
                setHover(false)
                toggle()
              }
        }
      >
        {settings.context.indicator &&
          (compressing ? (
            <LoaderCircle className="spin" />
          ) : (
            <svg
              viewBox="0 0 22 22"
              aria-hidden="true"
              fill="none"
              className="meter-ring"
              data-level={
                ratio >= 0.95 ? 'danger' : ratio >= 0.8 ? 'warning' : ratio >= 0.6 ? 'active' : 'normal'
              }
            >
              <circle cx="11" cy="11" r="8" className="meter-track" />
              <circle
                cx="11"
                cy="11"
                r="8"
                pathLength="100"
                strokeDasharray={ratio * 100 + ' 100'}
                transform="rotate(-90 11 11)"
                stroke="currentColor"
              />
            </svg>
          ))}
        {settings.context.showCost && <span>{billed ? money(cost) : '¥ –'}</span>}
      </button>
      {overlay &&
        hover &&
        !open &&
        createPortal(
          <div
            className="context-tip"
            role="tooltip"
            style={{ left: left(202), bottom: innerHeight - anchor.y }}
          >
            <span>{compressing ? '正在压缩…' : '上下文窗口'}</span>
            <div>{description}</div>
            <div>{numbers}</div>
          </div>,
          overlay,
        )}
      {overlay &&
        open &&
        createPortal(
          <div
            ref={panel}
            className="picker context-panel"
            role="dialog"
            aria-label="上下文管理"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                close()
                button.current?.focus()
              }
              if (e.key === 'Tab') {
                const nodes = panel.current?.querySelectorAll<HTMLElement>(
                  'button:not(:disabled), input:not(:disabled), summary',
                )
                if (!nodes?.length) return
                const first = nodes[0],
                  last = nodes[nodes.length - 1]
                if (
                  e.shiftKey &&
                  (document.activeElement === first || document.activeElement === panel.current)
                ) {
                  e.preventDefault()
                  last.focus()
                }
                if (!e.shiftKey && document.activeElement === last) {
                  e.preventDefault()
                  first.focus()
                }
              }
            }}
            style={{
              width,
              left: left(width),
              ...(big
                ? { top: '50%', transform: 'translateY(-50%)', maxHeight: 'calc(100dvh - 32px)' }
                : { bottom, maxHeight: innerHeight - bottom - 12 }),
            }}
          >
            <div className="context-title">
              {details && (
                <button className="icon" title="返回" onClick={() => setDetails(false)}>
                  <ChevronLeft />
                </button>
              )}
              <strong>{details ? '上下文详情' : '上下文窗口'}</strong>
              <button className="icon" title="上下文设置" onClick={configure}>
                <Settings2 />
              </button>
              <button className="icon" aria-label="关闭上下文" onClick={close}>
                <X />
              </button>
            </div>
            <div className="context-total">
              <div>
                {isEstimate ? '约 ' : ''}
                <b>{used.toLocaleString()}</b> / {limit.toLocaleString()} tokens
              </div>
              <b>{percent}%</b>
            </div>
            <div
              className="context-progress"
              role="meter"
              aria-label="上下文使用率"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              {details ? (
                items.map(([k, v], i) => (
                  <div key={k} style={{ width: (v / sum) * 100 + '%', background: colors[i] }} />
                ))
              ) : (
                <div style={{ width: ratio * 100 + '%', background: over ? 'var(--bad)' : undefined }} />
              )}
            </div>
            {details ? (
              <div className="window-details">
                <small>按最近一次请求输入、可见回复和草稿计算，分项为估算。</small>
                {items.map(([k, v], i) => (
                  <div className="row" key={k}>
                    <span>
                      <i style={{ background: colors[i] }} />
                      {parts[k]}
                    </span>
                    <span>约 {format(Math.round((v / sum) * used))}</span>
                  </div>
                ))}
                <div className="policy-divider" />
                <strong>本次对话累计{usage.some((u) => u.estimated) ? '（含估算）' : ''}</strong>
                {(['input', 'cached', 'output'] as const).map((k) => (
                  <div className="row" key={k}>
                    <span>{{ input: '输入', cached: '其中缓存命中', output: '输出' }[k]}</span>
                    <span>{usage.reduce((n, u) => n + u[k], 0).toLocaleString()}</span>
                  </div>
                ))}
                <div className="row">
                  <span>预估费用</span>
                  <span>{billed ? money(cost) : '暂无价格或用量'}</span>
                </div>
                <div className="policy-divider" />
                <details>
                  <summary>任务记录 · {steps.length} 项</summary>
                  {!steps.length && <small>暂无文件变更、命令或计划。</small>}
                  {steps
                    .slice()
                    .reverse()
                    .map((s) => (
                      <div className="memory-entry" key={s.id}>
                        <b>
                          {s.undone
                            ? '已撤销'
                            : s.code != null
                              ? '退出码 ' + s.code
                              : {
                                  done: '已执行',
                                  failed: '失败',
                                  denied: '已拒绝',
                                  running: '执行中',
                                  waiting: '等待批准',
                                  stopped: '已中断',
                                }[s.state]}
                        </b>{' '}
                        {s.label}
                        {s.plan?.map((item, i) => (
                          <div key={i}>{item.text}</div>
                        ))}
                      </div>
                    ))}
                </details>
                <details>
                  <summary>压缩历史 · {chat.checkpoints?.length ?? 0} 次</summary>
                  {chat.checkpoints
                    ?.slice()
                    .reverse()
                    .map((c) => (
                      <CompactNote key={c.id} checkpoint={c} />
                    ))}
                  {!chat.checkpoints?.length && <small>还没有压缩记录。</small>}
                </details>
              </div>
            ) : (
              <>
                <LengthSlider label="上下文长度" value={windowK} max={max} change={setWindow} />
                <div className="context-caption">
                  <span>仅当前对话 · {busy ? '下一轮生效' : '默认 ' + showK(base)}</span>
                  {base !== windowK && (
                    <button onClick={reset}>
                      <RotateCcw />
                      恢复默认
                    </button>
                  )}
                </div>
                <div className="policy-divider" />
                <label className="row">
                  自动压缩（全局）{settings.context.auto ? ' · ' + settings.context.threshold + '%' : ''}
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="自动压缩上下文"
                    checked={settings.context.auto}
                    onChange={(e) => auto(e.target.checked)}
                  />
                </label>
                <small className={over ? 'danger' : ''}>
                  {over
                    ? settings.context.auto
                      ? '超过窗口，下次请求前将尝试压缩。'
                      : '超过窗口，请压缩或调大长度。'
                    : compressing
                      ? '正在压缩上下文…'
                      : '已压缩 ' +
                        (chat.checkpoints?.length ?? 0) +
                        ' 次 · ' +
                        (settings.context.summaryModel === 'local' ? '仅本地节选' : '模型摘要可能产生费用')}
                </small>
                <div className="context-buttons">
                  <button onClick={() => setDetails(true)}>
                    查看详情
                    <ChevronRight />
                  </button>
                  <button
                    onClick={compact}
                    disabled={compressing || !settings.model || !chat.messages.length}
                  >
                    <ArrowDownToLine />
                    {busy ? '下轮压缩' : '立即压缩'}
                  </button>
                </div>
              </>
            )}
          </div>,
          overlay,
        )}
    </div>
  )
}
