import type { Settings, ModelConnection } from './agent'
import { apiUrl, deepEndpoint, usesFileKey } from '../shared/endpoint.mjs'
export { usesFileKey }
import { modelWindow, policy, type Prices } from '../shared/context.mjs'

export type ModelRow = {
  id: string
  name: string
  vision: boolean
  efforts?: Record<string, string> | false
  maxK?: number
  windowK?: number
  prices?: Prices
}
export function modelKey(s: Pick<ModelConnection, 'endpoint' | 'model'>) {
  return JSON.stringify([s.endpoint.trim().replace(/\/+$/, ''), s.model.trim()])
}
export function activeWindow(s: Settings, windows?: Record<string, number>) {
  return modelWindow(current(s), windows?.[modelKey(s)])
}
export function summaryOptions(s: Settings) {
  return savedConnections(s).flatMap((item, i) =>
    item.models
      .filter((m) => m.id)
      .map((m) => {
        const target = selectModel(activate(s, i), m)
        return { key: modelKey(target), label: connectionLabel(item) + ' · ' + modelLabel(target), target }
      }),
  )
}
export function runtimeConfig(s: Settings, windows?: Record<string, number>) {
  const { max, windowK } = activeWindow(s, windows)
  const summary = s.context.summaryModel
  const other =
    summary && summary !== 'local' ? summaryOptions(s).find((row) => row.key === summary)?.target : undefined
  return {
    ...connection(s),
    stream: s.stream,
    rounds: s.rounds,
    system: s.system,
    context: { ...s.context, maxK: max, windowK, summaryModel: summary && !other ? 'local' : summary },
    prices: current(s).prices,
    summaryConnection: other
      ? {
          ...connection(other),
          prices: current(other).prices,
          context: { maxK: activeWindow(other).max, windowK: activeWindow(other).base },
        }
      : undefined,
  }
}
export function newRow(id: string, address: string): ModelRow {
  return { id, name: '', vision: !(usesFileKey(address) && id === 'deepseek-v4-pro') }
}
export function current(s: Settings) {
  return s.models.find((m) => m.id === s.model) ?? newRow(s.model, s.endpoint)
}
export function selectModel(s: Settings, row: ModelRow) {
  return { ...s, model: row.id, effort: row.efforts === undefined ? defaultEffort(s.endpoint) : '' }
}
export function choices(s: Settings) {
  const map = current(s).efforts
  return map === false
    ? []
    : map
      ? ['', ...Object.keys(effortNames).filter((l) => l && Object.hasOwn(map, l))]
      : effortLevels(s.endpoint)
}
export function normalizedModels(s: ModelConnection) {
  return s.models.map((m) => ({ ...m, id: m.id.trim(), name: m.name.trim() }))
}
export const effortNames: Record<string, string> = {
  '': '默认',
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}
export function effortLevels(address: string) {
  return usesFileKey(address) ? ['none', 'low', 'high', 'max'] : ['', 'none', 'low', 'medium', 'high']
}
export function defaultEffort(address: string) {
  return usesFileKey(address) ? 'high' : ''
}
export function modelLabel(s: Settings) {
  const alias = current(s).name.trim()
  if (alias) return alias
  if (usesFileKey(s.endpoint)) {
    if (s.model === 'deepseek-flash') return 'DeepSeek Flash'
    if (s.model === 'deepseek-v4-pro') return 'DeepSeek V4 Pro'
  }
  return s.model || '配置模型'
}
export function savedConnections(s: Settings) {
  const { label, endpoint, models, model, key, effort } = s
  const all = s.others.slice()
  all.splice(s.slot, 0, { label, endpoint, models, model, key, effort })
  return all
}
export function activate(s: Settings, slot: number, all = savedConnections(s)): Settings {
  return { ...s, ...all[slot], slot, others: all.filter((_, i) => i !== slot) }
}
export function connectionLabel(row: ModelConnection) {
  if (row.label.trim()) return row.label.trim()
  try {
    return (
      new URL(row.endpoint).host +
      new URL(row.endpoint).pathname.replace(/\/(?:chat\/completions|responses)\/?$/, '').replace(/\/$/, '')
    )
  } catch {
    return '新接口'
  }
}
export function normalizeRow(row: ModelConnection): ModelConnection {
  return {
    ...row,
    label: row.label.trim(),
    endpoint: row.endpoint.trim(),
    key: row.key.trim(),
    model: row.model.trim(),
    models: normalizedModels(row),
  }
}
export function preferences(s: Settings) {
  const { key: _, others, ...safe } = s
  return { ...safe, others: others.map(({ key: _, ...row }) => row) }
}
type Prior = Partial<Settings> & {
  provider?: string
  mode?: string
  deepModel?: string
  profiles?: { id: string; api: string; endpoint: string }[]
}
// Migrate just the selected OpenAI-compatible connection. Never restore a stored secret.
export function restoreSettings(defaults: Settings, prior: Prior, hasKey: boolean): Settings {
  const { accent, theme, sendKey, name, rounds, system, stream } = prior
  const general = Object.fromEntries(
    Object.entries({ accent, theme, sendKey, name, rounds, system, stream }).filter(
      ([, value]) => value !== undefined,
    ),
  )
  const profile = prior.profiles?.find((p) => p.id === prior.provider)
  let endpoint = prior.endpoint || defaults.endpoint
  let model = prior.model || ''
  if (
    prior.mode === 'deepseek' ||
    prior.provider === 'deepseek-official' ||
    (!prior.mode && !prior.provider && !prior.endpoint && hasKey)
  ) {
    endpoint = deepEndpoint
    model = prior.deepModel || (prior.provider === 'deepseek-official' ? model : '') || 'deepseek-flash'
  } else if (profile?.api === 'openai-responses' || profile?.api === 'openai-completions') {
    endpoint = profile.endpoint.replace(/\/+$/, '')
    if (profile.api === 'openai-responses' && !endpoint.endsWith('/responses')) endpoint += '/responses'
  } else if (prior.provider || prior.mode === 'demo') {
    model = ''
  }
  const saved = prior.effort === 'off' ? 'none' : prior.effort
  const effort =
    saved !== undefined && effortLevels(endpoint).includes(saved) ? saved : defaultEffort(endpoint)
  function restored(list?: ModelRow[]): ModelRow[] {
    if (!Array.isArray(list)) return []
    return list.map((m) => ({
      id: m.id,
      name: m.name || '',
      vision: m.vision !== false,
      efforts: m.efforts,
      maxK: m.maxK,
      windowK: m.windowK,
      prices: m.prices
        ? { input: m.prices.input, output: m.prices.output, cached: m.prices.cached }
        : undefined,
    }))
  }
  const models = restored(prior.models)
  if (model && !models.some((m) => m.id === model)) models.push(newRow(model, endpoint))
  const others = Array.isArray(prior.others)
    ? prior.others.map((row) => ({
        endpoint: row.endpoint,
        label: row.label || '',
        key: '',
        models: restored(row.models),
        model: row.model,
        effort: row.effort ?? defaultEffort(row.endpoint),
      }))
    : []
  const selected = prior.slot ?? 0
  const slot = Number.isInteger(selected) && selected >= 0 && selected <= others.length ? selected : 0
  const result = {
    ...defaults,
    context: policy(prior.context),
    ...general,
    endpoint,
    model,
    models,
    effort,
    key: '',
    label: prior.label || '',
    others,
    slot,
  }
  if (current(result).efforts !== undefined)
    result.effort = saved && choices(result).includes(saved) ? saved : ''
  return result
}
export function connection(s: Settings) {
  if (!s.model.trim()) throw Error('请填写模型 ID。')
  const endpoint = apiUrl(s.endpoint)
  const ids = new Set<string>()
  for (const row of s.models) {
    if (!row.id.trim()) throw Error('请补全模型 ID 或移除空白模型。')
    if (ids.has(row.id.trim())) throw Error('模型 ID 重复：' + row.id)
    ids.add(row.id.trim())
    if (row.efforts) {
      if (!Object.keys(row.efforts).some((k) => k !== 'none')) throw Error('请至少启用一个思考档位。')
      if (Object.entries(row.efforts).some(([k, v]) => k !== 'none' && !v.trim()))
        throw Error('请填写思考档位的发送值。')
    }
  }
  const { vision, efforts } = current(s)
  const effort = efforts === false ? '' : efforts ? (efforts[s.effort]?.trim() ?? '') : s.effort
  return { mode: 'api', endpoint, model: s.model.trim(), key: s.key.trim(), effort, vision }
}
