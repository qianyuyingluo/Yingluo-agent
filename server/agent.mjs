import { randomUUID } from 'node:crypto'
import { createModel } from './model.mjs'
import { cleanPath, commit, propose, readEntry, resolveEntry, scan } from './workspace.mjs'
import { runCommand, shellName } from './native.mjs'
import { LoopGuard, TaskMemory } from './evidence.mjs'

const string = { type: 'string' },
  num = { type: 'integer', minimum: 1 },
  bool = { type: 'boolean' }
const file = { ...string, description: '文件相对项目根目录的路径' }
const dir = { ...string, description: '项目相对目录，默认为根目录 .' }
const tool = (name, description, properties, required = []) => ({
  name,
  type: 'function',
  description,
  parameters: { type: 'object', properties, required, additionalProperties: false },
})

// Only single, literal shell builtins can skip review. Never infer safety from a prefix.
const diagnostics = new Set(
  process.platform === 'win32'
    ? ['pwd', 'get-location', 'get-date', 'get-childitem', 'get-childitem -name', 'ls', 'dir']
    : ['pwd'],
)
function needsReview(permission, project, change) {
  if (permission === 'full') return false
  if (permission !== 'auto' || change.after === null || project.root === process.cwd()) return true
  // Review hidden configuration, launch scripts, package hooks and build entry points.
  return /(?:^|\/)(?:\.|package\.json$|makefile$|dockerfile$|cargo\.toml$|build\.rs$|pyproject\.toml$|setup\.py$|[^/]+\.config\.[^/]+$)|\.(?:ps1|psm1|cmd|bat|sh|vbs|reg|lnk|exe|dll|msi|com|scr|url)$/i.test(
    change.name,
  )
}

export function toolsFor(permission, vision, history = false) {
  const reads = [
    tool(
      'list_files',
      '列出当前项目中的文件和子目录，自动忽略依赖目录、敏感文件和 .gitignore 中的路径。query 可按相对路径筛选。',
      { dir, recursive: bool, query: string },
    ),
    tool(
      'search_text',
      '在项目 UTF-8 文本文件中递归查找字符串，不区分大小写，返回匹配行与行号。',
      { query: string, dir },
      ['query'],
    ),
    tool(
      'read_file',
      '读取项目 UTF-8 文件，按行号显示，起始行为 1，默认最多 350 行。编辑已有文件前需要先读取。',
      { path: file, start_line: num, end_line: num },
      ['path'],
    ),
    tool(
      'update_plan',
      '显示或更新多步骤任务的进度。每次传入完整清单。',
      {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: string,
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['text', 'status'],
          },
        },
      },
      ['steps'],
    ),
  ]
  if (history) {
    reads.push(
      tool(
        'search_history',
        '按关键词检索本次对话中早期的消息和已执行操作，返回记录 ID。',
        { query: string },
        ['query'],
      ),
    )
    reads.push(
      tool(
        'read_history',
        '按记录 ID 取回本次对话的原始消息或工具结果，支持从字符偏移量 start 继续读取。',
        { id: string, start: num },
        ['id'],
      ),
    )
  }
  if (vision)
    reads.push(tool('view_image', '查看项目内的 PNG、JPEG、WebP 或 GIF 图片内容。', { path: file }, ['path']))
  if (permission === 'read') return reads
  return [
    ...reads,
    tool(
      'edit_file',
      '在已读文件中精确替换原文。old_text 不含行号且须唯一，除非 replace_all 为 true。保留文件换行风格。',
      { path: file, old_text: string, new_text: string, replace_all: bool },
      ['path', 'old_text', 'new_text'],
    ),
    tool(
      'write_file',
      '新建 UTF-8 文本文件并创建需要的目录，或完整重写已读文件。',
      { path: file, content: string },
      ['path', 'content'],
    ),
    tool('delete_file', '删除已读的单个文件，不能删除目录。', { path: file }, ['path']),
    tool(
      'run_command',
      '在项目目录用 ' +
        shellName +
        ' 执行一条非交互式命令并返回输出和退出码，限时 120 秒。cwd 是项目内相对目录。访问项目外路径或网络可使用此工具，执行受当前权限控制。',
      { command: string, cwd: dir },
      ['command'],
    ),
  ]
}

const compact = (text, max = 18000) => (text.length > max ? text.slice(0, max) + '\n…结果已截断。' : text)
const pathLabel = (args) =>
  typeof args.path === 'string' ? args.path : typeof args.query === 'string' ? args.query : args.dir || '.'

export class Reviews {
  pending = new Map()
  async wait(id, signal) {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(false, Error('确认已超时，本次操作未执行。')), 15 * 60 * 1000)
      const abort = () => finish(false, signal.reason)
      const finish = (yes, error) => {
        clearTimeout(timer)
        this.pending.delete(id)
        signal.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(yes === true)
      }
      this.pending.set(id, finish)
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  answer(id, allow) {
    const finish = this.pending.get(id)
    if (!finish || typeof allow !== 'boolean') throw Error('操作已结束或批准请求已失效。')
    finish(allow)
  }
}

async function execute(call, ctx) {
  const { signal, project, model, emit, undo, reviews, observed, permission } = ctx
  const step = { id: randomUUID(), name: call.name, label: '', state: 'running' }
  ctx.step = step
  const update = (changes) => {
    Object.assign(step, changes)
    emit({ type: 'step', step: { ...step } })
  }
  const review = async () => {
    const approved = reviews.wait(step.id, signal)
    update({ state: 'waiting' })
    if (!(await approved)) {
      ctx.denied = true
      update({ state: 'denied', output: '已拒绝，本次操作未执行。' })
      return false
    }
    signal.throwIfAborted()
    update({ state: 'running' })
    return true
  }
  try {
    if (!project || !ctx.names.has(call.name)) throw Error('此工具未获授权。')
    const args = JSON.parse(call.args || '{}')
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('参数需要是对象。')
    const dir = args.dir ?? ''
    step.label = compact(String(pathLabel(args)), 500)
    if (call.name === 'run_command') step.label = String(args.command || '')
    if (call.name === 'update_plan') step.label = '任务计划'
    update({})
    const finish = (output, extra = {}) => {
      update({ state: 'done', output: compact(output, 5000), ...extra })
      return output
    }
    if (call.name === 'search_history') return finish(ctx.memory.search(args.query))
    if (call.name === 'read_history') {
      step.label = String(args.id)
      const result = ctx.memory.read(args.id, model.vision, args.start)
      if (Array.isArray(result)) {
        finish('已读取历史图片', { snapshot: result[0].image_url })
        return result
      }
      return finish(result)
    }
    if (['list_files', 'search_text'].includes(call.name)) {
      const content = call.name === 'search_text'
      const data = await scan(project, {
        dir,
        content,
        query: args.query,
        recursive: content || args.recursive === true || !!args.query,
        limit: content ? 60 : 300,
        signal,
      })
      const text = data.items
        .map((item) =>
          content ? item.path + ':' + item.line + ' ' + item.text : item.path + (item.folder ? '/' : ''),
        )
        .join('\n')
      return finish(
        compact((text || '无匹配项。') + (data.truncated ? '\n…仅列出部分结果，请缩小范围。' : '')),
        { count: data.items.length },
      )
    }
    if (call.name === 'read_file') {
      const { name, text } = await readEntry(project, args.path)
      observed.set(name, text)
      const lines = text.split(/\r?\n/)
      const from = Math.min(Math.max(1, Math.floor(Number(args.start_line)) || 1), lines.length)
      const to = Math.min(
        lines.length,
        Math.max(from, Math.floor(Number(args.end_line)) || from + 349),
        from + 999,
      )
      const body = lines
        .slice(from - 1, to)
        .map((line, i) => String(i + from) + ' | ' + line)
        .join('\n')
      return finish(compact(name + ' 共 ' + lines.length + ' 行\n' + body, 36000), { count: lines.length })
    }
    if (call.name === 'view_image') {
      const { image } = await readEntry(project, args.path, true)
      if (!image) throw Error('这不是支持的图片。')
      finish('已读取图片', { snapshot: image })
      return [{ type: 'input_image', image_url: image }]
    }
    if (call.name === 'update_plan') {
      if (
        !Array.isArray(args.steps) ||
        !args.steps.length ||
        args.steps.length > 25 ||
        args.steps.some(
          (s) => typeof s.text !== 'string' || !['pending', 'in_progress', 'completed'].includes(s.status),
        )
      )
        throw Error('计划格式不正确。')
      return finish('已更新计划。', {
        plan: args.steps.map((s) => ({ text: s.text.slice(0, 300), status: s.status })),
      })
    }
    if (permission === 'read' || ctx.denied) throw Error('本轮不允许继续操作。')
    if (call.name === 'run_command') {
      if (
        typeof args.command !== 'string' ||
        !args.command.trim() ||
        args.command.length > 6500 ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(args.command)
      )
        throw Error('请提供清晰可审阅的简短命令。')
      if (/(?:apikey\.txt|\.env\b|\.ssh\b|\.git-credentials|\.npmrc\b|id_rsa\b)/i.test(args.command))
        throw Error('命令引用了受保护的凭据文件。')
      const cwd = cleanPath(args.cwd ?? '', true)
      const target = await resolveEntry(project, cwd, { allowRoot: true })
      if (!target.stat.isDirectory()) throw Error('工作目录无效。')
      Object.assign(step, { cwd: target.file, shell: shellName })
      const automatic =
        permission === 'full' || (permission === 'auto' && diagnostics.has(args.command.trim().toLowerCase()))
      if ((!automatic || ctx.repeatedCommand) && !(await review())) return step.output
      signal.throwIfAborted()
      update({ state: 'running' })
      const result = await runCommand(project, args.command, cwd, signal, model.redact, (output) =>
        update({ output }),
      )
      update({ output: result.output, code: result.exitCode, state: result.ok ? 'done' : 'failed' })
      return result.output
    }
    const change = await propose(project, call.name, args, observed)
    const operation = change.before === null ? 'create' : change.after === null ? 'delete' : 'edit'
    Object.assign(step, {
      label: change.name,
      diff: change.diff,
      added: change.added,
      removed: change.removed,
      operation,
    })
    if (needsReview(permission, project, change) && !(await review())) return step.output
    signal.throwIfAborted()
    await commit(project, change)
    const undoId = undo.add(project, change)
    observed.set(change.name, change.after)
    return finish('已完成 ' + change.name + ' (+' + change.added + ' −' + change.removed + ')', { undoId })
  } catch (e) {
    signal.throwIfAborted()
    if (step.state === 'waiting') ctx.denied = true
    const output = model.redact(
      e instanceof SyntaxError ? '工具参数不是有效的 JSON，请缩小操作。' : e.message,
    )
    update({ state: 'failed', output })
    return '操作失败：' + output
  }
}

export async function runAgent({
  config,
  messages,
  project,
  permission,
  signal,
  emit,
  undo,
  reviews,
  cache,
  session = {},
  modelFactory = createModel,
}) {
  if (!['read', 'ask', 'auto', 'full'].includes(permission)) throw Error('未知的工作区权限。')
  const memory = new TaskMemory({
    archive: session.archive,
    refs: session.refs,
    messages,
    redact: String,
    enabled: config.context?.evidence !== false,
  })
  const guard = config.context && config.context.loops !== false ? new LoopGuard() : undefined
  const model = await modelFactory(config, messages, cache, project?.id, { ...session, emit, memory })
  memory.redact = model.redact
  const tools = project
    ? toolsFor(permission, model.vision, !!session.archive && config.context?.evidence !== false)
    : []
  const ctx = {
    model,
    memory,
    project,
    permission,
    signal,
    observed: new Map(),
    emit,
    reviews,
    undo,
    names: new Set(tools.map((t) => t.name)),
  }
  const limit = project ? Math.max(1, Math.min(10000, Math.floor(Number(config.rounds) || 24))) : 1
  let input = 0,
    output = 0,
    cached = 0,
    textSent = false,
    errors = 0
  for (let round = 1; round <= limit + 1; round++) {
    signal.throwIfAborted()
    const final = round > limit || ctx.denied || errors >= 5 || !!ctx.loop
    emit({ type: 'phase', round, final })
    let started = false
    const result = await model.step(final ? [] : tools, signal, (chunk) => {
      if (!started && textSent) emit({ type: 'text', text: '\n\n' })
      started = true
      textSent = true
      emit({ type: 'text', text: chunk })
    })
    const u = result.usage ?? {}
    input += u.input_tokens ?? u.prompt_tokens ?? 0
    output += u.output_tokens ?? u.completion_tokens ?? 0
    cached += u.input_tokens_details?.cached_tokens ?? 0
    if (!model.managedUsage) emit({ type: 'usage', usage: { input, output, cached, round } })
    if (!result.calls.length) {
      if (result.turn) emit({ type: 'context', turn: result.turn })
      return
    }
    if (final || !tools.length) throw Error('本轮没有可执行的工具。')
    for (const call of result.calls) {
      signal.throwIfAborted()
      if (ctx.denied || errors >= 5 || ctx.loop) {
        model.result(call, '未执行，当前操作已停止。')
        continue
      }
      const check = guard?.before(call)
      if (check?.stop) {
        ctx.loop = true
        const notice = '同一操作已重复得到三次相同结果，已停止继续调用工具。'
        emit({ type: 'notice', text: notice })
        model.result(call, notice)
        continue
      }
      ctx.repeatedCommand = check?.review
      const answer = await execute(call, ctx)
      if (check) guard.after(check, answer, ctx.step)
      signal.throwIfAborted()
      memory.save(ctx.step, answer)
      model.result(call, answer, ctx.step.id)
      errors = ctx.step.state === 'failed' ? errors + 1 : 0
    }
  }
}
