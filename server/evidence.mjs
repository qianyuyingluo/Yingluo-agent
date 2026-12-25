import { createHash } from 'node:crypto'
import { clip, tokens } from './tokens.mjs'

const edit = new Set(['write_file', 'edit_file', 'delete_file'])
const short = (s, n = 180) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n)
const phase = { done: '已执行', failed: '失败', denied: '已拒绝', stopped: '已中断' }

export function describe(step) {
  const { name, state, code, plan, label, output } = step
  const prefix =
    (step.imported ? '旧记录 ' : '') + (step.undone ? '已撤销' : (phase[state] ?? '未确认')) + ' ' + name
  if (name === 'update_plan' && plan)
    return '模型计划（非执行凭据） ' + plan.map((s) => s.status + ' ' + short(s.text, 90)).join(' / ')
  let line = prefix + ' ' + short(label, 170)
  if (edit.has(name) && state === 'done') line += ' (+' + (step.added ?? 0) + ' −' + (step.removed ?? 0) + ')'
  if (code != null) line += ' · 退出码 ' + code
  if (name === 'run_command' || state === 'failed') line += ' · ' + short(output?.slice(-240), 240)
  return line
}

// Only tool completion events can produce evidence. No inference from prose,
// no success inferred from an approval or from a plan marked "completed".
export class TaskMemory {
  constructor({ archive, refs = [], messages = [], redact, enabled = true }) {
    this.archive = archive
    this.redact = redact
    this.enabled = enabled
    this.messages = messages
    this.records = new Map()
    for (const ref of refs) {
      if (typeof ref.id !== 'string') continue
      this.records.set(ref.id, { id: ref.id, undone: ref.undone === true })
    }
    this.entries = []
    const hints = new Map(enabled && refs.length ? archive?.hints().map((h) => [h.id, h]) : [])
    for (const ref of refs) {
      const previous = hints.get(ref.id)
      if (previous) this.add({ ...previous, undone: ref.undone === true })
    }
  }
  add(step) {
    if (!this.enabled) return
    const line = this.redact(describe(step))
    const important = edit.has(step.name) || step.name === 'run_command' || step.undone
    this.entries.push({ id: step.id, name: step.name, important, line })
  }
  save(step, raw) {
    if (!this.enabled || step.name === 'read_history' || step.name === 'search_history') return
    const output = typeof raw === 'string' ? this.redact(raw) : raw
    const item = {
      ...step,
      label: this.redact(step.label),
      output: typeof output === 'string' ? output : undefined,
    }
    this.archive?.record(item, output)
    this.records.set(step.id, { id: step.id })
    this.add(item)
  }
  // Focus on edits, commands and the latest plan even after many reads/images.
  render(exclude, max) {
    if (!this.enabled || !this.entries.length || max < 60) return ''
    const rows = []
    const seen = new Set()
    let left = max - 44
    const append = (e) => {
      if (exclude.has(e.id) || seen.has(e.line)) return
      const line = '[' + e.id.slice(0, 10) + '] ' + e.line
      const n = tokens(line) + 2
      if (n > left && rows.length) return
      rows.push([e, clip(line, left)])
      left -= Math.min(n, left)
      seen.add(e.line)
    }
    const recent = this.entries.slice().reverse()
    const plan = recent.find((e) => e.name === 'update_plan')
    for (const e of recent) {
      if (left < 20) break
      if (e.important || e === plan) append(e)
    }
    for (const e of recent) {
      if (left < 20 || rows.length >= 12) break
      if (!e.important && e.name !== 'update_plan') append(e)
    }
    rows.sort(([a], [b]) => this.entries.indexOf(a) - this.entries.indexOf(b))
    return rows.length
      ? '历史工具记录（按时间排序，仅反映执行时状态）\n' + rows.map(([, s]) => s).join('\n')
      : ''
  }
  get(ref) {
    const entry = this.records.get(ref)
    if (!entry) return
    const data = this.archive?.readStep(ref)
    if (data) return { ...data, undone: entry.undone }
  }
  search(query) {
    const find = String(query ?? '')
      .trim()
      .toLowerCase()
    const lines = []
    function match(id, label, text) {
      const at = text.toLowerCase().indexOf(find)
      if (at !== -1)
        lines.push(
          '[' + id.slice(0, 10) + '] ' + label + ' ' + short(text.slice(Math.max(at - 64, 0), at + 180)),
        )
    }
    for (const e of this.entries.slice().reverse()) {
      if (lines.length >= 10) break
      match(e.id, '工具', e.line)
    }
    for (const m of this.messages.slice().reverse()) {
      if (lines.length >= 18) break
      if (m.id) match(m.id, m.role, m.content)
    }
    return this.redact(lines.join('\n') || '当前对话中无匹配的历史记录。')
  }
  read(ref, vision, from = 0) {
    if (typeof ref !== 'string' || ref.length < 8) throw Error('请指定有效的历史记录 ID。')
    const matches = [...this.records.keys(), ...this.messages.map((m) => m.id)].filter((id) =>
      id?.startsWith(ref),
    )
    if (matches.length !== 1) throw Error('未找到唯一的历史记录。')
    const id = matches[0]
    const m = this.messages.find((m) => m.id === id)
    const step = this.get(id)
    const picture = step?.picture ?? m?.files?.find((f) => f.picture)?.picture
    if (picture && vision) {
      const image = this.archive?.readPicture(picture)
      if (image) return [{ type: 'input_image', image_url: image }]
    }
    const text = m
      ? m.role + ' ' + m.content + '\n' + (m.files ?? []).map((f) => f.text || f.name).join('\n')
      : step
        ? describe(step) + '\n' + (step.output ?? '')
        : '未找到历史记录。'
    const pos = Number.isSafeInteger(from) && from > 0 ? from : 0
    return this.redact(
      text.slice(pos, pos + 8000) +
        (text.length > pos + 8000 ? '\n…下次可从 ' + (pos + 8000) + ' 继续读取。' : ''),
    )
  }
}

export class LoopGuard {
  calls = []
  before(call) {
    const key = createHash('sha256')
      .update(call.name + '\n' + call.args)
      .digest('hex')
    const recent = this.calls
    const repetitions = recent.filter((c) => c.key === key)
    const last = repetitions.at(-1)
    const same = last ? repetitions.filter((r) => r.hash === last.hash).length : 0
    return { key, stop: same >= 3, review: call.name === 'run_command' && same > 0 }
  }
  after(item, result, step) {
    if (step?.state === 'done' && edit.has(step.name)) this.calls = []
    else {
      const hash = createHash('sha256')
        .update(typeof result === 'string' ? result : JSON.stringify(result))
        .digest('hex')
      this.calls.push({ key: item.key, hash })
      if (this.calls.length > 10) this.calls.shift()
    }
  }
}
