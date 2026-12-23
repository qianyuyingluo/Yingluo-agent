import { useState, useRef, type PointerEvent } from 'react'
import { Box, Brain, ChevronDown, RotateCcw, Check, Settings2 } from 'lucide-react'
import {
  savedConnections,
  activate,
  connectionLabel,
  choices,
  effortNames,
  defaultEffort,
  modelLabel,
  current,
  selectModel,
} from './models'
import type { Settings } from './agent'

// Discrete slider adapted from mobile-AI/app/mobile/picker/reasoning-slider.tsx.
// Dragging previews a position. Only a completed gesture changes the request.
export function ReasoningSlider({
  settings,
  onChange,
}: {
  settings: Settings
  onChange: (level: string) => void
}) {
  const [preview, setPreview] = useState<number | null>(null)
  const rail = useRef<HTMLDivElement>(null)
  const levels = choices(settings)
  const effort = settings.effort
  const reset = current(settings).efforts ? '' : defaultEffort(settings.endpoint)
  const index = Math.max(0, levels.indexOf(effort))
  const last = levels.length - 1
  const progress = preview ?? index / Math.max(1, last)
  const nearest = Math.round(progress * last)
  function position(event: PointerEvent<HTMLInputElement>) {
    const { left, width } = rail.current!.getBoundingClientRect()
    return Math.max(0, Math.min(1, (event.clientX - left) / Math.max(1, width)))
  }
  const label = effortNames[levels[nearest]]
  return (
    <div className="reasoning-card" role="group" aria-label="思考强度">
      <div className="reasoning-heading">
        <div>
          <strong aria-live="polite" title={label}>
            {label}
          </strong>
          <small>{modelLabel(settings)}</small>
        </div>
        <button
          className="icon"
          title="恢复默认强度"
          aria-label="恢复默认强度"
          disabled={effort === reset}
          onClick={() => onChange(reset)}
        >
          <RotateCcw />
        </button>
      </div>
      <div className="reasoning-track" style={{ marginInline: 50 / levels.length + '%' }}>
        <div className="reasoning-rail" aria-hidden="true" ref={rail}>
          <div style={{ width: progress * 100 + '%' }} />
          {levels.map((level, i) => (
            <span
              key={level}
              className={i <= nearest ? 'filled' : ''}
              style={{ left: (i / Math.max(1, last)) * 100 + '%' }}
            />
          ))}
          <b style={{ left: progress * 100 + '%' }} />
        </div>
        <input
          type="range"
          aria-label="思考强度"
          aria-valuetext={label}
          min={0}
          max={last}
          step={1}
          value={nearest}
          disabled={last === 0}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || event.currentTarget.disabled) return
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            setPreview(position(event))
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setPreview(position(event))
          }}
          onPointerUp={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
            const next = Math.round(position(event) * last)
            setPreview(null)
            if (next !== index) onChange(levels[next])
          }}
          onLostPointerCapture={() => setPreview(null)}
          onChange={(event) => {
            if (preview === null) onChange(levels[event.target.valueAsNumber])
          }}
        />
      </div>
      <div
        className="level-labels"
        style={{ gridTemplateColumns: 'repeat(' + levels.length + ', minmax(0,1fr))' }}
      >
        {levels.map((level, i) => (
          <button
            key={level}
            aria-pressed={i === nearest}
            title={effortNames[level]}
            onClick={() => onChange(level)}
          >
            {effortNames[level]}
          </button>
        ))}
      </div>
    </div>
  )
}

export function ModelPicker({
  settings,
  menu,
  choose,
  busy,
  configure,
  open,
}: {
  settings: Settings
  menu: string
  choose: (value: string) => void
  busy: boolean
  configure: (s: Settings) => void
  open: () => void
}) {
  const multiple = settings.others.length > 0
  const canSwitch = multiple || settings.models.length > 1
  return (
    <>
      <div className="picker model-picker">
        <button
          className="model"
          disabled={busy}
          onClick={() => (canSwitch ? choose('models') : open())}
          aria-expanded={menu === 'models'}
          title={canSwitch ? '切换模型' : '配置模型'}
        >
          <Box />
          <span>
            {multiple ? connectionLabel(settings) + ' · ' : ''}
            {modelLabel(settings)}
          </span>
          <ChevronDown />
        </button>
        {menu === 'models' && (
          <div className="popup saved-models">
            {savedConnections(settings).map((item, i) => {
              const target = activate(settings, i)
              return (
                <div key={i} className="endpoint-group">
                  {multiple && <small title={item.endpoint}>{connectionLabel(item)}</small>}
                  {item.models.map((row) => (
                    <button
                      key={row.id}
                      title={row.id}
                      onClick={() => {
                        configure(row.id === item.model ? target : selectModel(target, row))
                        choose('')
                      }}
                    >
                      <span>{modelLabel({ ...target, model: row.id })}</span>
                      {i === settings.slot && row.id === settings.model && <Check />}
                    </button>
                  ))}
                </div>
              )
            })}
            <button onClick={open} title="配置模型">
              <Settings2 />
              管理接口和模型
            </button>
          </div>
        )}
      </div>
      {settings.model && choices(settings).length > 0 && (
        <div className="picker effort">
          <button
            title="思考强度"
            className="model"
            disabled={busy}
            aria-expanded={menu === 'effort'}
            onClick={() => choose('effort')}
          >
            <Brain />
            <span>{effortNames[settings.effort]}</span>
            <ChevronDown />
          </button>
          {menu === 'effort' && (
            <div className="popup effort-popup">
              <ReasoningSlider
                settings={settings}
                onChange={(effort) => configure({ ...settings, effort })}
              />
            </div>
          )}
        </div>
      )}
    </>
  )
}
