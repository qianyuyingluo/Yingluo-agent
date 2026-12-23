import { connection, usesFileKey } from './models'
import type { Message, Settings } from './agent'

export type Project = { id: string; root: string; name: string; branch?: string }
export type Permission = 'read' | 'ask' | 'auto'
export type Attachment = { name: string; text?: string; image?: string }
export type Usage = { round: number; input: number; output: number; cached: number }
export type Step = {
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
  | { type: 'step'; step: Step }
  | { type: 'phase'; round: number; final: boolean }
  | { type: 'usage'; usage: Usage }
  | { type: 'text'; text: string }
  | { type: 'context'; turn: string }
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

export async function runLocal(
  settings: Settings,
  messages: Message[],
  signal: AbortSignal,
  event: (data: AgentEvent) => void,
  project?: Project,
  permission: Permission = 'ask',
  temporary = false,
  access?: Access,
) {
  const id = crypto.randomUUID()
  const config = {
    ...connection(settings),
    stream: settings.stream,
    rounds: settings.rounds,
    system: settings.system,
  }
  const input = messages
    .filter((m) => !m.error && (m.content || attachments(m).length))
    .map((m) => ({
      role: m.role,
      content: m.content,
      files: attachments(m),
      turn:
        !temporary && usesFileKey(settings.endpoint) && !m.steps?.some((s) => s.undone) ? m.turn : undefined,
    }))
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
        messages: input,
        project: project?.id,
        permission: access ? 'full' : permission,
        temporary,
        chat: access?.chat,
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
