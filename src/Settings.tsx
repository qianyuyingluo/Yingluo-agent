import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, LoaderCircle, Monitor, Moon, Sun, Trash2, X } from 'lucide-react'
import { palette, isHex } from './theme'
import { complete, errorMessage, type Settings } from './agent'
import { connection, normalizeRow, activate, savedConnections, connectionLabel } from './models'
import { ModelManager } from './ModelManager'
import { PolicySettings } from './ContextSettings'

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="modal">
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function SettingsPanel({
  initial,
  tab,
  save,
  close,
  clear,
  preview,
  hasKey,
}: {
  hasKey: boolean
  preview: (appearance: Pick<Settings, 'accent' | 'theme'>) => void
  initial: Settings
  tab: number
  save: (s: Settings) => void
  close: () => void
  clear: () => void
}) {
  const [page, setPage] = useState(tab)
  const [form, setForm] = useState(initial)
  const [hex, setHex] = useState(initial.accent)
  const [confirm, setConfirm] = useState(false)
  const [status, setStatus] = useState('')
  const testing = status === '正在测试…'
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  function edit(changes: Partial<Settings>) {
    controller.current?.abort()
    if (changes.accent || changes.theme)
      preview({ theme: changes.theme ?? form.theme, accent: changes.accent ?? form.accent })
    if (changes.accent) setHex(changes.accent)
    setForm((prev) => ({ ...prev, ...changes }))
    setStatus('')
  }
  const normalized = {
    ...form,
    ...normalizeRow(form),
    others: form.others.map(normalizeRow),
    name: form.name.trim() || '本地用户',
  }
  function valid(all = true) {
    if (!isHex(hex)) {
      setPage(0)
      return false
    }
    try {
      if (
        normalized.models.length ||
        normalized.model ||
        normalized.key ||
        page === 1 ||
        normalized.others.length
      )
        connection(normalized)
      if (all)
        for (const [i, row] of savedConnections(normalized).entries()) {
          if (i === normalized.slot) continue
          try {
            connection(activate(normalized, i))
          } catch (e) {
            setForm(activate(form, i))
            throw Error(connectionLabel(row) + ' · ' + errorMessage(e))
          }
        }
    } catch (e) {
      setPage(1)
      setStatus(errorMessage(e))
      return false
    }
    return true
  }
  async function test() {
    if (!valid(false)) return
    setStatus('正在测试…')
    const abort = new AbortController()
    controller.current = abort
    const timer = setTimeout(() => abort.abort('timeout'), 30000)
    try {
      await complete(
        { ...normalized, system: '' },
        0,
        [{ role: 'user', content: '只回复 OK' }],
        abort.signal,
        () => {},
      )
      if (!abort.signal.aborted) setStatus('连接成功')
    } catch (e) {
      if (!abort.signal.aborted) setStatus(errorMessage(e))
      else if (abort.signal.reason === 'timeout') setStatus('连接超时，请稍后重试。')
    } finally {
      clearTimeout(timer)
    }
  }
  return (
    <Modal title="设置" close={close}>
      <div className="tabs">
        {['通用', '模型连接', '上下文', '助手指令'].map((item, i) => (
          <button
            key={item}
            aria-pressed={page === i}
            onClick={() => {
              setPage(i)
              setConfirm(false)
            }}
          >
            {item}
          </button>
        ))}
      </div>
      <div className="fields">
        {page === 0 && (
          <>
            <label>
              显示名称
              <input maxLength={24} value={form.name} onChange={(e) => edit({ name: e.target.value })} />
            </label>
            <div>
              外观
              <div className="themes">
                {(
                  [
                    ['light', '浅色', Sun],
                    ['dark', '深色', Moon],
                    ['auto', '跟随系统', Monitor],
                  ] as const
                ).map(([theme, name, Icon]) => (
                  <button key={theme} aria-pressed={form.theme === theme} onClick={() => edit({ theme })}>
                    <Icon />
                    {name}
                  </button>
                ))}
              </div>
            </div>
            <div className="accent-field">
              <div className="row">
                重点色
                <button className="reset" onClick={() => edit({ accent: palette[0][1] })}>
                  恢复默认
                </button>
              </div>
              <div className="colors">
                <div className="swatches">
                  {palette.map(([name, color]) => (
                    <button
                      key={color}
                      title={name}
                      aria-pressed={form.accent === color}
                      style={{ backgroundColor: color }}
                      onClick={() => edit({ accent: color })}
                    />
                  ))}
                </div>
                <div className="custom-color">
                  <input
                    type="color"
                    aria-label="自定义重点色"
                    title="自定义重点色"
                    value={form.accent}
                    onChange={(e) => edit({ accent: e.target.value })}
                  />
                  <input
                    aria-label="重点色十六进制值"
                    spellCheck={false}
                    maxLength={7}
                    value={hex}
                    aria-invalid={!isHex(hex)}
                    onChange={(e) => {
                      const value = e.target.value.trim().toLowerCase()
                      const next = value && !value.startsWith('#') ? '#' + value : value
                      setHex(next)
                      if (isHex(next)) edit({ accent: next })
                    }}
                  />
                </div>
              </div>
              {!isHex(hex) && <small className="danger">请输入六位十六进制色值，例如 #3988ef</small>}
            </div>
            <label className="row">
              发送快捷键
              <select
                value={form.sendKey}
                onChange={(e) => edit({ sendKey: e.target.value as Settings['sendKey'] })}
              >
                <option>Enter</option>
                <option>Ctrl+Enter</option>
              </select>
            </label>
            <div className="row data">
              <div>
                对话记录<small>保存在当前浏览器和本机索引</small>
              </div>
              {confirm ? (
                <div className="inline">
                  <button onClick={() => setConfirm(false)}>取消</button>
                  <button
                    className="danger"
                    onClick={() => {
                      clear()
                      setConfirm(false)
                    }}
                  >
                    确认清空全部
                  </button>
                </div>
              ) : (
                <button className="danger" onClick={() => setConfirm(true)}>
                  <Trash2 />
                  清空记录
                </button>
              )}
            </div>
          </>
        )}
        {page === 1 && (
          <>
            <ModelManager key={form.slot} settings={form} change={edit} hasKey={hasKey} />
            <label className="row">
              工具调用轮数上限
              <select value={form.rounds} onChange={(e) => edit({ rounds: Number(e.target.value) })}>
                {[8, 16, 24, 40, 60, 100, 200, 500, 1000, 2000, 5000, 10000].map((n) => (
                  <option key={n} value={n}>
                    {n} 轮
                  </option>
                ))}
              </select>
            </label>
            {form.rounds >= 1000 && (
              <small className="danger">长任务可能产生较高的 API 费用，可随时停止。</small>
            )}
            <label className="row">
              流式输出
              <input
                type="checkbox"
                role="switch"
                checked={form.stream}
                onChange={(e) => edit({ stream: e.target.checked })}
              />
            </label>
            <div className="row test-row">
              <button className="test" disabled={testing} onClick={test}>
                {testing && <LoaderCircle className="spin" />}测试连接
              </button>
              <small>测试会发送一条短消息，可能产生费用。</small>
            </div>
          </>
        )}
        {page === 2 && <PolicySettings settings={form} change={(context) => edit({ context })} />}
        {page === 3 && (
          <label>
            自定义系统提示词
            <textarea
              value={form.system}
              rows={8}
              placeholder="输入系统提示词（可选）"
              onChange={(e) => edit({ system: e.target.value })}
            />
            <small>所有助手共用此设置。留空时不发送系统提示词。</small>
          </label>
        )}
      </div>
      <footer>
        {page === 1 && status && (
          <small role="status" className={status === '连接成功' ? 'success' : testing ? '' : 'danger'}>
            {status}
          </small>
        )}
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={testing}
          onClick={() => {
            if (valid()) save(normalized)
          }}
        >
          <Check />
          保存设置
        </button>
      </footer>
    </Modal>
  )
}
