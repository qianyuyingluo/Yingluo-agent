import { useState, useRef, useEffect } from 'react'
import { Check, LoaderCircle, ListFilter, Plus, Trash2, ChevronRight } from 'lucide-react'
import { local } from './local'
import { ModelContext } from './ContextSettings'
import type { Settings } from './agent'
import {
  activate,
  savedConnections,
  connectionLabel,
  usesFileKey,
  defaultEffort,
  newRow,
  effortNames,
  type ModelRow,
} from './models'

export function ModelManager({
  settings: s,
  change,
  hasKey,
}: {
  settings: Settings
  change: (changes: Partial<Settings>) => void
  hasKey: boolean
}) {
  const all = savedConnections(s)
  const [removing, setRemoving] = useState(false)
  function addAddress() {
    if (!s.model.trim() && !s.key && !s.models.length && !s.label && all.length === 1) {
      change({ endpoint: '', effort: '' })
      requestAnimationFrame(() => document.getElementById('endpoint-name')?.focus())
      return
    }
    all.push({ label: '', endpoint: '', key: '', models: [], model: '', effort: '' })
    change(activate(s, all.length - 1, all))
    requestAnimationFrame(() => document.getElementById('endpoint-name')?.focus())
  }
  function removeAddress() {
    all.splice(s.slot, 1)
    const next = activate(s, Math.max(0, s.slot - 1), all)
    setIndex(
      Math.max(
        0,
        next.models.findIndex((m) => m.id === next.model),
      ),
    )
    close()
    setRemoving(false)
    change(next)
  }
  const [models, setModels] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const file = hasKey && usesFileKey(s.endpoint)
  function close() {
    pending.current?.abort()
    setModels([])
    setQuery('')
    setStatus('')
  }
  async function list() {
    if (models.length || status === '获取中…') {
      close()
      return
    }
    const request = new AbortController()
    pending.current = request
    setStatus('获取中…')
    try {
      const ids = await local<string[]>('models', { endpoint: s.endpoint, key: s.key }, request.signal)
      if (!request.signal.aborted) {
        setModels(ids)
        setStatus(ids.length ? '' : '没有可用模型，请手动填写 ID。')
      }
    } catch (e) {
      if (!request.signal.aborted) setStatus((e as Error).message)
    }
  }
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      s.models.findIndex((m) => m.id === s.model),
    ),
  )
  const rows = s.models.length ? s.models : [newRow(s.model, s.endpoint)]
  const row = rows[index] ?? rows[0]
  const input = useRef<HTMLInputElement>(null)
  const locked = usesFileKey(s.endpoint) && row.id === 'deepseek-v4-pro'
  function choose(next: ModelRow[], i: number) {
    const item = next[i]
    setIndex(i)
    change({
      models: next,
      model: item.id,
      effort: item.efforts === undefined ? defaultEffort(s.endpoint) : '',
    })
    close()
  }
  function update(patch: Partial<ModelRow>) {
    const item = { ...row, ...patch }
    change({
      models: rows.map((r, i) => (i === index ? item : r)),
      model: item.id,
      ...('id' in patch || 'efforts' in patch
        ? { effort: item.efforts === undefined ? defaultEffort(s.endpoint) : '' }
        : {}),
    })
  }
  function add(id = '') {
    const found = rows.findIndex((m) => m.id.trim() === id)
    if (found !== -1) choose(rows, found)
    else if (rows.some((m) => !m.id.trim())) {
      const i = rows.findIndex((m) => !m.id.trim())
      choose(
        rows.map((m, j) => (j === i ? newRow(id, s.endpoint) : m)),
        i,
      )
    } else choose([...rows, newRow(id, s.endpoint)], rows.length)
    if (!id) requestAnimationFrame(() => input.current?.focus())
  }
  const map = row.efforts
  const filtered = models.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <div className="model-manager">
      <div className="endpoint-switch row">
        <select
          aria-label="当前接口"
          value={s.slot}
          onChange={(e) => change(activate(s, Number(e.target.value)))}
        >
          {all.map((item, i) => (
            <option key={i} value={i}>
              {connectionLabel(item)}
            </option>
          ))}
        </select>
        <button onClick={addAddress}>
          <Plus />
          添加接口
        </button>
        {all.length > 1 && (
          <button title="移除当前接口" className="icon danger" onClick={() => setRemoving(!removing)}>
            <Trash2 />
          </button>
        )}
      </div>
      {removing && (
        <div className="row remove-endpoint">
          <span>移除这个接口和它的模型？</span>
          <button onClick={() => setRemoving(false)}>保留</button>
          <button className="danger" onClick={removeAddress}>
            确认移除
          </button>
        </div>
      )}
      <label>
        接口名称
        <input
          id="endpoint-name"
          maxLength={48}
          placeholder="可选，默认使用接口地址"
          value={s.label}
          onChange={(e) => change({ label: e.target.value })}
        />
      </label>
      <label>
        接口地址
        <input
          aria-label="接口地址"
          spellCheck={false}
          placeholder="https://api.openai.com/v1"
          value={s.endpoint}
          onChange={(e) => {
            close()
            change({ endpoint: e.target.value, key: '', effort: defaultEffort(e.target.value) })
          }}
        />
        <small>OpenAI 兼容接口 · 每个地址单独设置密钥和模型。</small>
      </label>
      <label>
        API 密钥
        <input
          type="password"
          autoComplete="off"
          value={s.key}
          placeholder={file ? '已连接本地 apikey.txt' : '仅当前页面有效，无需密钥可留空'}
          onChange={(e) => {
            close()
            change({ key: e.target.value })
          }}
        />
      </label>
      <div>
        <div className="row model-id">
          <strong>模型</strong>
          <button className="add-model" onClick={() => add()}>
            <Plus />
            添加模型
          </button>
          <button aria-expanded={models.length > 0} onClick={list} disabled={!s.endpoint.trim()}>
            {status === '获取中…' ? <LoaderCircle className="spin" /> : <ListFilter />}
            {models.length ? '收起列表' : '获取列表'}
          </button>
        </div>
        {rows.length > 1 && (
          <div className="active-model">
            <select
              aria-label="当前模型"
              value={index}
              onChange={(e) => choose(rows, Number(e.target.value))}
            >
              {rows.map((m, i) => (
                <option key={i} value={i}>
                  {m.name.trim() || m.id || '新模型'}
                </option>
              ))}
            </select>
            <button
              title="移除当前模型"
              className="icon danger"
              onClick={() =>
                choose(
                  rows.filter((_, i) => i !== index),
                  Math.max(0, index - 1),
                )
              }
            >
              <Trash2 />
            </button>
          </div>
        )}
        <div className="model-pair">
          <label>
            模型 ID
            <input
              ref={input}
              maxLength={250}
              placeholder="输入模型 ID"
              spellCheck={false}
              value={row.id}
              onChange={(e) =>
                update({ id: e.target.value, vision: newRow(e.target.value, s.endpoint).vision })
              }
            />
          </label>
          <label>
            显示名称
            <input
              maxLength={60}
              placeholder="可选"
              value={row.name}
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
        </div>
        {status && <small role="status">{status}</small>}
        {models.length > 0 && (
          <div className="model-list">
            {models.length > 6 && (
              <input
                autoFocus
                aria-label="筛选模型"
                placeholder="筛选当前接口的模型"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            )}
            <div>
              {filtered.map((id) => (
                <button
                  key={id}
                  onClick={() => {
                    add(id)
                  }}
                  aria-pressed={s.model === id}
                >
                  <span>{id}</span>
                  {rows.some((m) => m.id === id) && <Check />}
                </button>
              ))}
              {!filtered.length && <small>没有匹配的模型</small>}
            </div>
          </div>
        )}
        <details className="model-options" key={index}>
          <summary>
            <ChevronRight />
            模型选项
            <small>
              {row.vision && !locked ? '文本、图片' : '仅文本'} ·{' '}
              {map === false ? '不使用思考' : map ? '自定义思考' : '默认思考'}
            </small>
          </summary>
          <label className="row">
            支持图片
            <input
              role="switch"
              type="checkbox"
              checked={row.vision && !locked}
              disabled={locked}
              onChange={(e) => update({ vision: e.target.checked })}
            />
          </label>
          <label className="row">
            思考强度
            <select
              value={map === false ? 'off' : map ? 'custom' : 'auto'}
              onChange={(e) =>
                update({
                  efforts:
                    e.target.value === 'auto'
                      ? undefined
                      : e.target.value === 'off'
                        ? false
                        : { none: 'none', low: 'low', medium: 'medium', high: 'high' },
                })
              }
            >
              <option value="auto">默认档位</option>
              <option value="custom">自定义档位</option>
              <option value="off">不发送</option>
            </select>
          </label>
          {map && (
            <div className="model-choices">
              <small>勾选可用档位，右侧填写接口接收的参数值。</small>
              {Object.entries(effortNames)
                .filter(([key]) => key)
                .map(([key, name]) => {
                  const checked = Object.hasOwn(map, key)
                  return (
                    <div className="row" key={key}>
                      <label>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = { ...map }
                            if (e.target.checked) next[key] = key
                            else delete next[key]
                            update({ efforts: next })
                          }}
                        />
                        {name}
                      </label>
                      <input
                        aria-label={name + '档发送值'}
                        disabled={!checked}
                        placeholder={key}
                        maxLength={64}
                        value={map[key] ?? ''}
                        onChange={(e) => update({ efforts: { ...map, [key]: e.target.value } })}
                      />
                    </div>
                  )
                })}
            </div>
          )}
        </details>
        <ModelContext row={row} key={'window-'+index} update={update}/>
      </div>
    </div>
  )
}
