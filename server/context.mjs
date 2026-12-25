import { randomUUID, createHash } from 'node:crypto'
import { modelWindow, policy } from '../shared/context.mjs'
import { tokens, clip, countItems, total } from './tokens.mjs'

const MiB = 1024 * 1024
const suffix = '（原图已移出工作窗口）'
function textForSummary(item) {
  // Exclude provider state/reasoning and raw image payloads even when nested.
  if (item.type === 'reasoning') return ''
  if (item.type === 'function_call') return item.name + ' ' + item.arguments
  if (item.type === 'function_call_output')
    return '工具结果 ' + (typeof item.output === 'string' ? item.output : '[图片]')
  const content = Array.isArray(item.content)
    ? item.content.map((x) => x.text || '[图片]').join('\n')
    : item.content
  return (
    (item.role ?? 'assistant') +
    ' ' +
    (content ?? '') +
    (item.tool_calls ?? []).map((c) => c.function.name + ' ' + c.function.arguments).join('\n')
  )
}
const excerpts = (items, max) => {
  if (!items.length || max <= 0) return ''
  const lines = items.map(textForSummary).filter(Boolean)
  const allowance = Math.max(48, Math.floor(max / Math.max(1, lines.length)))
  return clip(lines.map((line) => clip(line, allowance)).join('\n'), max)
}

function group(items, meta = {}) {
  const { text, images } = countItems(items)
  const bytes = items.reduce((n, item) => n + Buffer.byteLength(JSON.stringify(item)) + 1, 0)
  return { items, text, images, bytes, ...meta }
}
const joinGroups = (groups) => groups.flatMap((g) => g.items)
const size = (g) => g.text + g.images

export class ContextManager {
  constructor({ messages, config, session, encode, vision, redact, summarize, manual }) {
    this.options = policy(config.context)
    this.window = modelWindow(config.context)
    this.session = session
    this.emit = session.emit
    this.redact = redact
    this.summarize = summarize
    this.manual = manual
    this.system = config.system?.trim() ? config.system : ''
    this.history = []
    this.rounds = []
    this.gallery = group([])
    this.ratio = 1
    this.instructions = tokens(this.system) + (this.system ? 6 : 0)
    this.imagesSeen = new Set()
    const last = manual ? undefined : messages.at(-1)
    if (!manual && last?.role !== 'user') throw Error('请输入任务。')
    const prior = manual ? messages : messages.slice(0, -1)
    const restored = session.checkpoint
    const start = restored?.through ? prior.findIndex((m) => m.id === restored.through) + 1 : 0
    if (restored && (!restored.through || start)) {
      this.through = restored.through
      this.summary = typeof restored.text === 'string' ? restored.text : ''
    }
    this.first = messages.find((m) => m.role === 'user')?.content
    this.last = last
    this.latest = last ? group(encode([this.files(last, true)])) : group([])
    // Read only the newest historical pictures, never an entire album from disk.
    this.remaining = vision ? this.options.images : 0
    const active = prior
      .slice(start)
      .reverse()
      .map((m) => this.files(m, false))
      .reverse()
    let batch = []
    for (const m of active) {
      if (m.role === 'user' && batch.length) {
        this.history.push(group(encode(batch), { through: batch.at(-1).id }))
        batch = []
      }
      batch.push(m)
    }
    if (batch.length) this.history.push(group(encode(batch), { through: batch.at(-1).id }))
    this.summary ||= ''
  }
  files(m, current) {
    if (m.role !== 'user' || !m.files?.length) return m
    const files = []
    for (const f of m.files.slice().reverse()) {
      if (!f.image && !f.picture) {
        files.push(f)
        continue
      }
      const hash = f.picture ?? createHash('sha256').update(f.image).digest('hex')
      const image =
        (current || (this.remaining > 0 && !this.imagesSeen.has(hash))) &&
        (f.image ?? this.session.archive?.readPicture(hash))
      if (image) {
        files.push({ name: f.name, image })
        this.imagesSeen.add(hash)
        if (!current) this.remaining--
      } else if (current) throw Error('当前附件已不可用，请重新添加。')
      else files.push({ name: f.name, text: suffix })
    }
    return { ...m, files: files.reverse() }
  }
  push(items, ids) {
    // Same read/search results may arrive several times. Retain one verbatim
    // copy and all protocol IDs. Never replace the newest observation.
    const duplicates = new Set()
    const keyFor = (item, calls) => {
      const key = item.tool_call_id ?? item.call_id
      const fn = calls.get(key)
      const data = item.role === 'tool' ? item.content : item.output
      if (
        !fn ||
        !['read_file', 'list_files', 'search_text', 'read_history', 'search_history'].includes(fn.name) ||
        typeof data !== 'string' ||
        data.length < 1024
      )
        return
      return createHash('sha256')
        .update(fn.name + ' ' + fn.arguments + ' ' + data)
        .digest('hex')
    }
    const calls = new Map()
    for (const entry of items) {
      for (const call of entry.tool_calls ?? []) calls.set(call.id, call.function)
      if (entry.type === 'function_call') calls.set(entry.call_id, entry)
    }
    const keys = items.map((item) => keyFor(item, calls))
    for (const k of keys) if (k) duplicates.add(k)
    if (duplicates.size) {
      this.rounds = this.rounds.map((g) => {
        if (!g.keys?.some((key) => duplicates.has(key))) return g
        const changed = g.items.map((item, i) =>
          duplicates.has(g.keys[i])
            ? {
                ...item,
                [item.role === 'tool' ? 'content' : 'output']:
                  '结果与后续同一操作相同，原文保留在最近一次返回中。',
              }
            : item,
        )
        return group(changed, {
          ids: g.ids,
          keys: g.keys.map((key) => (duplicates.has(key) ? undefined : key)),
        })
      })
    }
    this.rounds.push(group(items, { ids, keys }))
  }
  // Trim only image blocks, retaining the tool call and every paired result.
  trimPictures() {
    let keep = this.options.images
    let imageBytes = 0
    const seen = new Set()
    const retain = (url, latest) => {
      if (!url) return true
      if (seen.has(url) || (!latest && (keep <= 0 || imageBytes + url.length > 36 * MiB))) return false
      imageBytes += url.length
      keep--
      seen.add(url)
      return true
    }
    function reduce(g, latest = false) {
      if (!g.images) return g
      let changed = false
      const items = g.items
        .slice()
        .reverse()
        .map((item) => {
          const key = Array.isArray(item.output) ? 'output' : Array.isArray(item.content) ? 'content' : null
          if (!key) return item
          const list = item[key].filter((x) => retain(x.image_url?.url ?? x.image_url, latest))
          if (list.length === item[key].length) return item
          changed = true
          if (key === 'output') return { ...item, output: list.length ? list : suffix }
          return { ...item, content: list.length ? list : suffix }
        })
        .reverse()
      if (!changed) return g
      return group(items, { through: g.through, ids: g.ids, keys: g.keys })
    }
    for (let i = this.rounds.length - 1; i >= 0; i--)
      this.rounds[i] = reduce(this.rounds[i], i === this.rounds.length - 1)
    if (this.gallery.images) {
      const next = reduce(this.gallery)
      this.gallery = next.images ? next : group([])
    }
    if (this.rounds.length) this.latest = reduce(this.latest)
    else if (this.latest.images) reduce(this.latest, true)
    for (let i = this.history.length - 1; i >= 0; i--) this.history[i] = reduce(this.history[i])
  }
  limits() {
    const { windowK } = modelWindow(
      { maxK: this.window.max, windowK: this.window.windowK },
      this.session.control.windowK,
    )
    const limit = windowK * 1000
    const reserve = Math.min(
      16384,
      Math.floor(limit / 8),
      Math.floor((limit * (100 - this.options.threshold)) / 100),
    )
    return {
      limit,
      reserve,
      hard: limit - reserve,
      trigger: Math.min(limit - reserve, Math.floor((limit * this.options.threshold) / 100)),
    }
  }
  goal() {
    if (!this.through || !this.first || this.first === this.last?.content) return ''
    // A short constraint stays verbatim. Pasted logs in the opening message
    // must not consume the full working window again after every compaction.
    return (this.opening ??= clip(this.first, 256))
  }
  assemble() {
    const { limit, reserve } = this.limits()
    const excluded = new Set(this.rounds.flatMap((g) => g.ids ?? []))
    const evidence = this.session.memory?.render(excluded, Math.min(3600, Math.floor(limit / 10))) || ''
    const goal = this.goal()
    const task = goal && !this.summary.includes(goal) ? '最初的用户需求（节选）\n' + goal : ''
    const notes = [task, this.summary ? '历史摘要（供参考）\n' + this.summary : '', evidence].filter(Boolean)
    const items = [
      ...(notes.length ? [{ role: 'assistant', content: notes.join('\n\n') }] : []),
      ...joinGroups(this.history),
      ...this.gallery.items,
      ...this.latest.items,
      ...joinGroups(this.rounds),
    ]
    const parts = {
      instructions: this.instructions,
      summary: this.summary ? tokens(this.summary) + 12 : 0,
      memory: tokens(task) + tokens(evidence) + (notes.length ? 10 : 0),
      messages: this.history.reduce((n, g) => n + g.text, this.latest.text),
      images: [...this.history, ...this.rounds, this.latest, this.gallery].reduce((n, g) => n + g.images, 0),
      results: this.rounds.reduce((n, g) => n + g.text, 0),
      tools: this.toolTokens,
    }
    const raw = total(parts)
    const used = Math.ceil(raw * this.ratio)
    return { items, raw, stats: { used, limit, reserve, estimated: true, parts } }
  }
  calibrate(view, u, reply) {
    if (!view.raw) return
    // The next call may use a different mix of images and text.
    if (u.measured) this.ratio = Math.min(3, Math.max(1, u.input / view.raw))
    const parts = { ...view.stats.parts, messages: view.stats.parts.messages + reply }
    this.emit({
      type: 'window',
      stats: { ...view.stats, parts, inputUsed: u.input, used: u.input + reply, estimated: !u.measured },
    })
  }
  async prepare(tools, signal, force = false) {
    this.toolTokens = tools?.length ? tokens(JSON.stringify(tools)) + 8 : 0
    this.trimPictures()
    const { trigger, hard } = this.limits()
    const manual = this.manual || this.session.control.compact
    this.session.control.compact = false
    let view = this.assemble()
    const auto = this.session.control.auto ?? this.options.auto
    const bytes = () =>
      [...this.history, ...this.rounds, this.latest, this.gallery].reduce((n, g) => n + g.bytes, 0) +
      Buffer.byteLength(this.summary) +
      Buffer.byteLength(this.system)
    let bytePressure = bytes() > 42 * MiB
    if (manual || (auto && (force || view.stats.used >= trigger || bytePressure))) {
      // Long parallel results stay paired, including when the newest batch
      // alone would consume the window. Archive originals before excerpting.
      if (this.rounds.length) {
        const latest = this.rounds.at(-1)
        const room =
          Math.floor(hard / this.ratio) -
          this.instructions -
          this.toolTokens -
          size(this.latest) -
          latest.images -
          view.stats.parts.memory -
          256
        const weight = latest.items.filter((x) => typeof x.output === 'string' || x.role === 'tool').length
        if (weight && latest.text > room && room > 0) {
          const fixed = countItems(
            latest.items.map((x) =>
              typeof x.output === 'string'
                ? { ...x, output: '' }
                : x.role === 'tool'
                  ? { ...x, content: '' }
                  : x,
            ),
          ).text
          const part = Math.max(24, Math.floor((room - fixed) / weight))
          const clipped = latest.items.map((x) =>
            typeof x.output === 'string'
              ? { ...x, output: clip(x.output, part) }
              : x.role === 'tool'
                ? { ...x, content: clip(x.content, part) }
                : x,
          )
          this.rounds[this.rounds.length - 1] = group(clipped, { ids: latest.ids })
          this.emit({ type: 'notice', text: '最新工具输出过长，本轮发送首尾节选。' })
          view = this.assemble()
        }
      }
      if (
        this.history.length ||
        this.rounds.length > 1 ||
        (this.summary && (view.stats.used > hard || manual))
      ) {
        view = await this.compact(view, signal, manual, force)
        bytePressure = bytes() > 45 * MiB
      } else if (this.manual) throw Error('还没有可压缩的历史。')
      else if (manual) this.emit({ type: 'notice', text: '当前没有可压缩的历史，任务继续。' })
    }
    this.emit({ type: 'window', stats: view.stats })
    if (view.stats.used > hard || bytePressure)
      throw Error(
        auto || manual
          ? '当前指令、消息或最新工具结果超出可用上下文，请扩大窗口或减少附件。'
          : '上下文不足，请点击圆环手动压缩、启用自动压缩或扩大窗口。',
      )
    return view
  }
  async compact(before, signal, manual, force) {
    const { trigger, hard, limit } = this.limits()
    const saved = {
      history: this.history.slice(),
      rounds: this.rounds.slice(),
      through: this.through,
      summary: this.summary,
      gallery: this.gallery,
    }
    const skip = (message) => {
      Object.assign(this, saved)
      if (this.manual || before.stats.used > hard || force) throw Error(message)
      this.emit({ type: 'notice', text: '本次压缩未节省空间，已保留原上下文。' })
      return before
    }
    const drop = []
    // Keep the newest contiguous history that fits. We never splice through a
    // tool round, and never compact the user message being answered.
    const available =
      Math.floor(trigger / this.ratio) - this.instructions - this.toolTokens - size(this.latest)
    // Leave room for the summary and the next reply. This is a ceiling for
    // retained raw messages, never a target length for the generated summary.
    const recent = Math.max(
      0,
      available - Math.min(this.options.summaryK * 1000, Math.floor(limit / 8)) - 256,
    )
    let keep = 0
    for (const g of [...this.history, ...this.rounds].reverse()) {
      if (g === this.rounds.at(-1)) {
        keep += size(g)
        continue
      }
      if (manual || force || keep + size(g) > recent) break
      keep += size(g)
    }
    let excess =
      this.history.reduce((n, g) => n + size(g), 0) + this.rounds.reduce((n, g) => n + size(g), 0) - keep
    while (this.history.length && (excess > 0 || !drop.length)) {
      const g = this.history.shift()
      excess -= size(g)
      drop.push(g)
      this.through = g.through
    }
    while (this.rounds.length > 1 && (excess > 0 || !drop.length)) {
      const g = this.rounds.shift()
      excess -= size(g)
      drop.push(g)
    }
    // Images can outlive the text of their tool round. Keep them as user image
    // blocks, never as dangling tool results, and never put them in a summary.
    if (!manual && !force && this.options.images) {
      const pictures = [...joinGroups(drop), ...this.gallery.items].flatMap((item) => {
        const blocks = Array.isArray(item.output) ? item.output : item.content
        return Array.isArray(blocks) ? blocks.filter((x) => x.image_url) : []
      })
      if (pictures.length)
        this.gallery = group([{ role: 'user', content: pictures.slice(-this.options.images) }])
    }
    const prior = this.summary
    this.summary = ''
    let base = this.assemble().stats.used
    if (this.gallery.images && base + 128 >= trigger) {
      this.gallery = group([])
      base = this.assemble().stats.used
    }
    const free = Math.floor(((base + 256 > trigger ? hard : trigger) - base) / this.ratio) - 48
    const max = Math.min(this.options.summaryK * 1000, Math.max(0, free))
    if (max < 32) return skip('没有足够空间保留摘要，请扩大上下文窗口或减少当前输入。')
    if (base + 32 >= before.stats.used) return skip('当前可压缩的历史太少，原始记录已保留。')
    const source = joinGroups(drop)
    const content = excerpts(source, Math.min(limit, 64000))
    const input = this.redact([prior, content].filter(Boolean).join('\n\n'))
    if (!input) return skip('还没有可压缩的内容。')
    const ceiling = Math.min(max, Math.max(32, tokens(input) - 8))
    this.emit({ type: 'compacting' })
    let text = '',
      reason = ''
    if (this.summarize && this.options.summaryModel !== 'local') {
      try {
        text = await this.summarize(input, ceiling, signal)
      } catch (e) {
        if (signal.aborted || e.budget) throw e
        reason = '已使用本地节选。' + this.redact(e.message || '模型摘要不可用。')
      }
    }
    let model = Boolean(text?.trim())
    if (!model || tokens(text) >= tokens(input)) {
      model = false
      const lines = source.map(textForSummary).filter(Boolean)
      const first = lines
        .filter((x) => x.startsWith('user '))
        .map((x) => (this.goal() && x === 'user ' + this.first ? 'user ' + this.goal() : clip(x, 200)))
      const rest = lines.filter((x) => !x.startsWith('user ')).map((x) => clip(x, 100))
      const local = [prior, ...first, ...rest].filter(Boolean).join('\n')
      text = clip(local, Math.min(max, 2048))
    }
    this.summary = this.redact(clip(text.trim(), max))
    const after = this.assemble()
    if (!this.summary || after.stats.used >= before.stats.used) {
      return skip('没有可进一步压缩的内容。请扩大窗口或缩短当前输入。')
    }
    this.emit({
      type: 'compacted',
      checkpoint: {
        id: randomUUID(),
        at: Date.now(),
        text: this.summary,
        through: this.through,
        before: before.stats.used,
        after: after.stats.used,
        source: model ? 'model' : 'local',
        reason,
      },
    })
    return after
  }
}
