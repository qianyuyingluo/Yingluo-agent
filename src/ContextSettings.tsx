import { useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { maxK, modelWindow, presets, type Policy, type Prices } from '../shared/context.mjs'
import { type ModelRow, summaryOptions } from './models'
import type { Settings } from './agent'

export const showK = (n: number) => (n >= 1000 && n % 1000 === 0 ? n / 1000 + 'M' : n + 'K')

export function NumberK({
  label,
  value,
  min,
  max,
  change,
  onPreview,
}: {
  label: string
  value: number
  min: number
  max: number
  change: (n: number) => void
  onPreview?: (n?: number) => void
}) {
  const [draft, set] = useState<string>()
  const cancel = useRef(false)
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)))
  return (
    <div className="k-number">
      <input
        aria-label={label}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={draft ?? value}
        onChange={(e) => {
          set(e.target.value)
          onPreview?.(e.target.value ? clamp(e.target.valueAsNumber) : undefined)
        }}
        onBlur={(e) => {
          const n = e.target.valueAsNumber
          if (!cancel.current && draft !== undefined && Number.isFinite(n)) change(clamp(n))
          cancel.current = false
          onPreview?.()
          set(undefined)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'Escape') {
            e.stopPropagation()
            e.preventDefault()
            cancel.current = e.key === 'Escape'
            e.currentTarget.blur()
          }
        }}
      />
      <span>K</span>
    </div>
  )
}

export function LengthSlider({
  label,
  value,
  min = 4,
  max,
  change,
  short = false,
}: {
  label: string
  value: number
  min?: number
  max: number
  change: (v: number) => void
  short?: boolean
}) {
  const [preview, setPreview] = useState<number>()
  const moving = useRef(false)
  const val = preview ?? value
  const stops = short ? [min, max] : [min, ...presets.filter((n) => n > min && n < max), max]
  const at = (v: number) => {
    if (max === min) return 0
    const i = Math.max(
      1,
      stops.findIndex((n) => n >= v),
    )
    return (i - 1 + (v - stops[i - 1]) / (stops[i] - stops[i - 1])) / (stops.length - 1)
  }
  function move(el: HTMLInputElement, x: number) {
    const { left, width } = el.getBoundingClientRect()
    const percent = Math.min(1, Math.max(0, (x - left - 8) / Math.max(1, width - 16)))
    const index = percent * (stops.length - 1)
    const i = Math.min(stops.length - 2, Math.floor(index))
    return (Math.abs(index - Math.round(index)) * width) / (stops.length - 1) < 5
      ? stops[Math.round(index)]
      : Math.round(stops[i] + (stops[i + 1] - stops[i]) * (index - i))
  }
  return (
    <div className="length-slider">
      <div className="row">
        <span>{label}</span>
        <NumberK
          label={label + '（K）'}
          min={min}
          max={max}
          value={val}
          change={change}
          onPreview={setPreview}
        />
      </div>
      <div className="length-track">
        <div aria-hidden="true" className="length-line">
          <div style={{ width: at(val) * 100 + '%' }} />
          {stops.slice(1, -1).map((n) => (
            <span key={n} style={{ left: at(n) * 100 + '%' }} />
          ))}
          <b style={{ left: at(val) * 100 + '%' }} />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          aria-label={label}
          aria-valuetext={showK(val)}
          value={val}
          disabled={min === max}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            e.preventDefault()
            e.currentTarget.focus()
            e.currentTarget.setPointerCapture(e.pointerId)
            moving.current = true
            setPreview(move(e.currentTarget, e.clientX))
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) setPreview(move(e.currentTarget, e.clientX))
          }}
          onPointerUp={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const v = move(e.currentTarget, e.clientX)
            setPreview(undefined)
            change(v)
          }}
          onLostPointerCapture={() => {
            moving.current = false
            setPreview(undefined)
          }}
          onChange={(e) => {
            if (!moving.current) change(e.target.valueAsNumber)
          }}
        />
      </div>
      <div className="range-hints">
        <span>{showK(min)}</span>
        <span>{showK(max)}</span>
      </div>
      {!short && (
        <div className="window-presets">
          {presets
            .filter((n) => n <= max)
            .map((n) => (
              <button key={n} aria-pressed={n === val} onClick={() => change(n)}>
                {showK(n)}
              </button>
            ))}
        </div>
      )}
    </div>
  )
}

function Price({ label, value, change }: { label: string; value?: number; change: (n?: number) => void }) {
  return (
    <label>
      {label}
      <input
        type="number"
        min="0"
        step="any"
        inputMode="decimal"
        placeholder="未设置"
        value={value ?? ''}
        onChange={(e) => change(e.target.value ? Math.max(0, e.target.valueAsNumber) : undefined)}
      />
    </label>
  )
}

export function ModelContext({ row, update }: { row: ModelRow; update: (r: Partial<ModelRow>) => void }) {
  const { max, base } = modelWindow(row)
  const price = (field: keyof Prices) => (n?: number) => update({ prices: { ...row.prices, [field]: n } })
  return (
    <details className="model-context">
      <summary>
        <ChevronRight />
        上下文与价格
        <small>
          默认 {showK(base)} · 上限 {showK(max)}
        </small>
      </summary>
      <div className="row">
        <span>模型最大上下文</span>
        <NumberK
          label="模型最大上下文（K）"
          min={4}
          max={maxK}
          value={max}
          change={(n) => update({ maxK: n, windowK: Math.min(base, n) })}
        />
      </div>
      <small>请按接口支持的长度填写，1K 按 1,000 个 token 计算。</small>
      <LengthSlider label="默认上下文长度" value={base} max={max} change={(windowK) => update({ windowK })} />
      <div className="prices">
        <span>每百万 token 的价格（元）</span>
        <div>
          <Price label="输入" value={row.prices?.input} change={price('input')} />
          <Price label="缓存命中" value={row.prices?.cached} change={price('cached')} />
          <Price label="输出" value={row.prices?.output} change={price('output')} />
        </div>
        <small>输入和输出均填写后显示预估费用，缓存单价留空时按输入计。</small>
      </div>
    </details>
  )
}

export function PolicySettings({ settings, change }: { settings: Settings; change: (p: Policy) => void }) {
  const p = settings.context
  const edit = (patch: Partial<Policy>) => change({ ...p, ...patch })
  const options = summaryOptions(settings)
  const toggle = (key: 'auto' | 'evidence' | 'loops' | 'indicator' | 'showCost', name: string) => (
    <label className="row">
      <span>{name}</span>
      <input
        type="checkbox"
        role="switch"
        checked={p[key]}
        onChange={(e) => edit({ [key]: e.target.checked })}
      />
    </label>
  )
  return (
    <div className="policy-settings">
      {toggle('auto', '自动压缩上下文')}
      {p.auto && (
        <div className="threshold">
          <div className="row">
            <span>压缩触发阈值</span>
            <b>{p.threshold}%</b>
          </div>
          <input
            aria-label="压缩触发阈值"
            type="range"
            min={50}
            max={95}
            step={1}
            value={p.threshold}
            onChange={(e) => edit({ threshold: e.target.valueAsNumber })}
          />
        </div>
      )}
      <LengthSlider
        label="摘要长度上限"
        short
        min={1}
        max={128}
        value={p.summaryK}
        change={(summaryK) => edit({ summaryK })}
      />
      <small>模型按需生成摘要，实际长度受可用空间和接口限制。原始记录会保留。</small>
      <label className="row">
        压缩模型
        <select
          aria-label="压缩模型"
          value={p.summaryModel}
          onChange={(e) => edit({ summaryModel: e.target.value })}
        >
          <option value="">跟随当前模型</option>
          <option value="local">仅本地节选</option>
          {p.summaryModel && p.summaryModel !== 'local' && !options.some((o) => o.key === p.summaryModel) && (
            <option value={p.summaryModel}>原连接不可用 · 本地节选</option>
          )}
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {p.summaryModel !== 'local' && (
        <small>
          {p.summaryModel
            ? '压缩会将历史文本和工具结果发给所选接口，可能产生费用。'
            : '自动和手动压缩会调用当前模型，可能产生费用。'}
        </small>
      )}
      <label className="row">
        保留最近图片
        <select value={p.images} onChange={(e) => edit({ images: Number(e.target.value) })}>
          {Array.from({ length: 9 }, (_, n) => (
            <option key={n} value={n}>
              {n === 0 ? '仅当前输入' : n + ' 张'}
            </option>
          ))}
        </select>
      </label>
      {toggle('evidence', '保留执行记录')}
      {toggle('loops', '重复操作检测')}
      <div className="policy-divider" />
      {toggle('indicator', '显示上下文圆环')}
      {toggle('showCost', '显示实时费用')}
      <div className="policy-divider" />
      <div className="prices limits">
        <div>
          <Price
            label="单次任务预算（元）"
            value={p.taskLimit || undefined}
            change={(n) => edit({ taskLimit: n || 0 })}
          />
          <Price
            label="每日预算（元）"
            value={p.dailyLimit || undefined}
            change={(n) => edit({ dailyLimit: n || 0 })}
          />
        </div>
        <small>留空或填 0 表示不限。设置预算后需填写模型价格，预估下一次请求可能超出预算时暂停。</small>
      </div>
    </div>
  )
}
