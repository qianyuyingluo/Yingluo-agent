import { runtimeConfig, usesFileKey } from './models'
import type { Conversation, Message, Settings } from './agent'

export type Project = { id: string; root: string; name: string; branch?: string }
export type Permission = 'read' | 'ask' | 'auto'
export type Attachment = { name: string; text?: string; image?: string; blob?: Blob }
export type Usage = {
  round: number
  input: number
  output: number
  cached: number
  cost?: number
  estimated?: boolean
  requests?: number
}
export type WindowStats = {
  used: number
  limit: number
  reserve: number
  estimated: boolean
  parts: Record<string, number>
}
export type Checkpoint = {
  id: string
  at: number
  text: string
  through?: string
  before: number
  after: number
  source: 'model' | 'local'
  reason?: string
  anchor?: string
}
export type Step = {
  picture?: Attachment
  offset?: number
  id: string
  name: string
  state: 'running' | 'waiting' | 'done' | 'failed' | 'denied' | 'stopped'
  label: string
  output?: string
  diff?: string
  added?: number
  removed?: number
  shell?: string
  cwd?: string
  code?: number
  count?: number
  operation?: 'create' | 'edit' | 'delete'
  undoId?: string
  undone?: boolean
  plan?: { text: string; status: 'pending' | 'in_progress' | 'completed' }[]
}
export type AgentEvent =
  | { type: 'step'; step: Step & { snapshot?: string } }
  | { type: 'phase'; round: number; final: boolean }
  | { type: 'usage'; usage: Usage }
  | { type: 'text'; text: string }
  | { type: 'context'; turn: string }
  | { type: 'window'; stats: WindowStats }
  | { type: 'compacting' }
  | { type: 'compacted'; checkpoint: Checkpoint }
  | { type: 'notice'; text: string }
  | { type: 'error'; error: string }
  | { type: 'ping' | 'done' }
export type Access = { chat: string; project: string; token: string }
export const modes = [
  { id: 'ask', label: '请求批准', info: '写入、删除和执行命令（含联网）前始终询问' },
  { id: 'auto', label: '帮我批准', info: '自动批准常规项目编辑和简单查询，风险操作需确认' },
  { id: 'full', label: '完全访问权限', info: '命令可联网和访问项目外文件，无需逐次批准' },
  { id: 'read', label: '仅查看', info: '仅允许浏览、读取和搜索项目文件' },
] as const
type Session = { session: string; hasKey: boolean }
let boot: Promise<Session> | undefined
const headers = { 'Content-Type': 'application/json', 'X-Yingluo': 'local' }
export function initialize() {
  return (boot ??= fetch('/api/session', { method: 'POST', headers, body: '{}' })
    .then(async (res) => {
      if (!res.ok || !res.headers.get('content-type')?.includes('application/json'))
        throw Error('本地服务未连接。请使用 npm run dev 或 npm start 启动。')
      return (await res.json()) as Session
    })
    .catch((e) => {
      boot = undefined
      throw e
    }))
}

async function sendRequest(
  method: string,
  payload: unknown,
  signal?: AbortSignal,
  again = true,
): Promise<Response> {
  const { session } = await initialize()
  const response = await fetch('/api/' + method, {
    method: 'POST',
    headers: { ...headers, 'X-Session': session },
    signal,
    body: JSON.stringify(payload),
  })
  if (response.status === 403 && again) {
    boot = undefined
    return sendRequest(method, payload, signal, false)
  }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw Error(result.error || '本地请求失败，请检查服务是否运行。')
  }
  return response
}

export async function local<T = unknown>(method: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  const response = await sendRequest(method, payload, signal)
  return response.json()
}

export function attachments(m: Message): Attachment[] {
  return m.files ?? (m.file ? [m.file] : [])
}

// IndexedDB can clone Blob handles without materializing base64 strings for
// every historical image when the app starts. Old inline files remain valid.
export function storedFile(f: Attachment): Attachment {
  if (f.image) {
    const [head, body] = f.image.split(',')
    const type = head.slice(5, head.indexOf(';'))
    const raw = atob(body)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i)
    return { name: f.name, blob: new Blob([bytes], { type }) }
  }
  if (f.text && f.text.length > 65536)
    return { name: f.name, blob: new Blob([f.text], { type: 'text/plain' }) }
  return f
}
export function isPicture(f: Attachment) {
  return Boolean(f.image || f.blob?.type.startsWith('image/'))
}
async function toWire(f: Attachment): Promise<Attachment> {
  if (!f.blob) return f
  if (!isPicture(f)) return { name: f.name, text: await f.blob.text() }
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('无法读取历史附件。'))
    reader.readAsDataURL(f.blob!)
  })
  return { name: f.name, image }
}

export async function runLocal(
  settings: Settings,
  messages: Message[],
  signal: AbortSignal,
  event: (data: AgentEvent) => void,
  project?: Project,
  permission: Permission = 'ask',
  temporary = false,
  access?: Access,
  job?: { id: string; chat: Conversation; manual?: boolean },
) {
  const id = job?.id ?? crypto.randomUUID()
  const config = runtimeConfig(settings, job?.chat.windows)
  const input = messages
    .filter((m) => !m.error && (m.content || attachments(m).length))
    .map((m) => ({
      id: m.id,
      role: m.role,
      content: m.finalText || m.content,
      files: attachments(m),
      turn:
        settings.context.evidence &&
        !temporary &&
        usesFileKey(settings.endpoint) &&
        !m.steps?.some((s) => s.undone)
          ? m.turn
          : undefined,
    }))
  const scope = { chat: job?.chat.id, project: project?.id, temporary }
  const steps = settings.context.evidence
    ? messages
        .flatMap((m) => m.steps ?? [])
        .filter((s) => ['done', 'failed', 'denied'].includes(s.state) && !s.name.endsWith('_history'))
    : []
  const refs = steps.map((s) => ({ id: s.id, undone: s.undone }))
  if (job) {
    // Migrate pre-index conversations in bounded chunks. Later requests only
    // transfer new content and references, including for large attachments.
    const previous = job.manual ? input : input.slice(0, -1)
    if (previous.length || refs.length) {
      const result = await local<{ missing: string[]; missingSteps: string[] }>(
        'history',
        { ...scope, ids: previous.map((m) => m.id), stepIds: refs.map((s) => s.id) },
        signal,
      )
      const missing = new Set(result.missing),
        missingSteps = new Set(result.missingSteps)
      const pending = previous.filter((m) => m.id && missing.has(m.id))
      const restored = steps.filter((s) => missingSteps.has(s.id)).map(({ diff: _, picture: __, ...s }) => s)
      while (pending.length || restored.length) {
        let size = 0
        const batch = []
        while (pending.length) {
          const m = pending[0]
          const n =
            m.content.length * 3 +
            m.files.reduce(
              (sum, f) => sum + (f.blob?.size ?? 0) * 2 + (f.image?.length ?? 0) + (f.text?.length ?? 0) * 3,
              0,
            )
          if (size + n > 8000000 && batch.length) break
          size += n
          pending.shift()
          batch.push({ ...m, files: await Promise.all(m.files.map(toWire)) })
        }
        await local(
          'history',
          { ...scope, messages: batch, steps: size > 8000000 ? [] : restored.splice(0, 50) },
          signal,
        )
      }
    }
  }
  const sent = await Promise.all(
    input.map(async (m, i) => {
      if (job && (i !== input.length - 1 || job.manual)) return { id: m.id, turn: m.turn }
      return { ...m, files: await Promise.all(m.files.map(toWire)) }
    }),
  )
  signal.throwIfAborted()
  // Let the server finish an in-flight atomic save and report its undo ID before dropping the stream.
  const transport = new AbortController()
  let fallback: number | undefined
  let connected = false
  const abort = () => {
    if (!connected) {
      transport.abort()
      return
    }
    fallback = window.setTimeout(() => transport.abort(), 4000)
    void local('stop', { id }).catch(() => transport.abort())
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const response = await sendRequest(
      'run',
      {
        id,
        config,
        messages: sent,
        project: project?.id,
        permission: access ? 'full' : permission,
        temporary,
        chat: job?.chat.id ?? access?.chat,
        indexed: !!job,
        refs,
        manual: job?.manual,
        checkpoint: job?.chat.checkpoints
          ?.slice()
          .reverse()
          .find((c) => !c.through || input.some((m) => m.id === c.through)),
        token: access?.token,
      },
      transport.signal,
    )
    connected = true
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += value
        const lines = buffer.split('\n')
        buffer = lines.pop()!
        for (const line of lines) {
          if (!line.trim()) continue
          const packet: AgentEvent = JSON.parse(line)
          if (packet.type === 'done') return
          if (packet.type === 'error') throw Error(packet.error)
          if (packet.type !== 'ping') event(packet)
        }
      }
      throw Error('与本地服务的连接已中断。')
    } finally {
      await reader.cancel().catch(() => {})
    }
  } finally {
    clearTimeout(fallback)
    signal.removeEventListener('abort', abort)
  }
}

export const accepts =
  '.txt,.md,.csv,.json,.js,.ts,.tsx,.jsx,.py,.html,.css,.log,.c,.cpp,.h,.java,.go,.rs,.yml,.yaml,.sql,.toml,.xml,.sh,.ps1,.vue,.svelte,.cs,.kt,.swift,.png,.jpeg,.jpg,.webp,.gif'
export async function fileInput(f: File): Promise<Attachment> {
  if (/^(?:apikey|api_key|api-key|\.env|credentials|secrets?|id_rsa|passwords?)(\.|$)/i.test(f.name))
    throw Error('请勿附加密钥或凭据文件。')
  if (/^image\/(png|jpe?g|webp|gif)$/i.test(f.type) || /\.(png|jpe?g|webp|gif)$/i.test(f.name)) {
    if (f.size > 6 * 1024 * 1024) throw Error('每张图片最多 6 MiB。')
    const image = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(Error('图片读取失败'))
      reader.readAsDataURL(f)
    })
    const probe = new Image()
    probe.src = image
    await probe.decode().catch(() => {
      throw Error('无法解码图片，请选择 PNG、JPEG、WebP 或 GIF。')
    })
    if (probe.naturalWidth > 8192 || probe.naturalHeight > 8192) throw Error('图片单边不能超过 8192 像素。')
    return { name: f.name, image }
  }
  if (
    f.size > 512 * 1024 ||
    (!accepts.split(',').some((ext) => f.name.toLowerCase().endsWith(ext)) && !f.type.startsWith('text/'))
  )
    throw Error('请添加 512 KiB 内的文本或代码，或 6 MiB 内的图片。')
  const text = await f.text()
  if (text.includes('\0') || /sk-[\w-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text))
    throw Error('已阻止二进制文件或疑似密钥附件。')
  return { name: f.name, text }
}
