import { Children, isValidElement, useEffect, useRef, useState } from 'react'
import { createStore, values, set as storeChat, del as removeChat } from 'idb-keyval'
import { createRoot } from 'react-dom/client'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FileText,
  MessageCircleDashed,
  MessageSquare,
  Moon,
  PanelLeft,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Settings as Gear,
  Square,
  Sun,
  Trash2,
  X,
  Bot,
  PenLine,
  CodeXml,
  UserRound,
  FolderOpen,
  FolderPlus,
  Folder,
  PanelRight,
  ShieldCheck,
  Shield,
  ShieldAlert,
  Image as Photo,
  Bug,
  ScanSearch,
  FlaskConical,
  LoaderCircle,
  Undo2,
  FileCode2,
} from 'lucide-react'
import {
  agents,
  defaults,
  complete,
  errorMessage,
  prompts,
  type Conversation,
  type Message,
  type Settings,
} from './agent'
import { Modal, SettingsPanel } from './Settings'
import { themeStyle } from './theme'
import {
  initialize,
  local,
  fileInput,
  attachments,
  storedFile,
  isPicture,
  accepts,
  runLocal,
  modes,
  type Permission,
  type Access,
  type Step,
  type Attachment,
  type Project,
} from './local'
import { ProjectDialog, ProjectPanel, TaskLog, type Recent } from './Workspace'
import './style.css'
import './project.css'
import { restoreSettings, preferences, current as currentModel, modelKey, activeWindow } from './models'
import { ModelPicker } from './ModelPicker'
import { ContextMeter, CompactNote } from './ContextMeter'
import './models.css'
import './context.css'
const store = createStore('yingluo-agent', 'conversations')
const projectPrompts = [
  { name: '探索项目', Icon: ScanSearch, text: '请浏览当前项目，概括它的用途、核心模块和启动方式。' },
  { name: '修复问题', Icon: Bug, text: '请定位并修复以下问题，完成后运行相关测试验证。\n\n' },
  { name: '添加功能', Icon: CodeXml, text: '请在当前项目中实现以下功能，并说明如何验证。\n\n' },
  { name: '编写测试', Icon: FlaskConical, text: '请查看项目使用的测试框架，为以下功能补充测试并运行。\n\n' },
]

const small = window.matchMedia('(max-width: 760px)')
const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const id = () => crypto.randomUUID()
const blank = (agent = 0, project?: Project, permission: Permission = 'ask'): Conversation => ({
  id: id(),
  title: '',
  agent,
  messages: [],
  project,
  permission,
})
const chatKey = 'yingluo.chats',
  configKey = 'yingluo.settings'
function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}
function ChatImage({ file, zoom = false }: { file: Attachment; zoom?: boolean }) {
  const [url, setUrl] = useState(file.image)
  useEffect(() => {
    if (!file.blob) {
      setUrl(file.image)
      return
    }
    const src = URL.createObjectURL(file.blob)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  return (
    <img className={zoom ? 'zoom' : undefined} loading={zoom ? 'eager' : 'lazy'} src={url} alt={file.name} />
  )
}
function ViewedImages({
  files,
  show,
}: {
  files: Attachment[]
  show: (file: Attachment, files: Attachment[]) => void
}) {
  const [open, setOpen] = useState(true)
  return (
    <div className="viewed">
      <button className="viewed-title" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Photo />
        已查看 {files.length} 张图像
        <ChevronDown />
      </button>
      {open && (
        <div className="viewed-rail">
          {files.map((file, i) => (
            <button key={i} title={file.name} onClick={() => show(file, files)}>
              <ChatImage file={file} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
function Answer({
  message,
  review,
  undo,
  busy,
  copy,
  openFile,
  show,
}: {
  show: (file: Attachment, files: Attachment[]) => void
  openFile?: (path: string, line?: number) => void
  message: Message
  review: (id: string, allow: boolean) => Promise<void>
  undo: (s: Step) => void
  busy: boolean
  copy: (s: string) => void
}) {
  const [expanded, setExpanded] = useState(true)
  const [visibleCount, setVisibleCount] = useState(100)
  const groups = new Map<number, Step[]>()
  const steps = message.steps ?? []
  const latestPlan = [...steps].reverse().find((s) => s.name === 'update_plan')
  const shown = steps.filter((s) => s.name !== 'update_plan' || s === latestPlan)
  const waiting = shown.filter((s) => s.state === 'waiting')
  const hidden = Math.max(0, shown.length - visibleCount)
  for (const s of expanded ? shown.slice(hidden) : waiting) {
    const at = s.offset ?? 0
    if (!groups.has(at)) groups.set(at, [])
    groups.get(at)!.push(s)
  }
  function fileLink(ref: string, children: React.ReactNode) {
    if (!openFile || !ref || ref.length > 512 || /(?:^\w+:\/\/|^[\\/]|\.\.[\\/]|[\n\r\t<>"|?*])/.test(ref))
      return
    const match = ref.match(/^(.+\.[A-Za-z0-9]{1,12})(?:(?:#L|:)(\d+)(?:[:-]\d+)?)?$/)
    if (!match) return
    const path = match[1].replace(/^\.[\\/]/, '').replaceAll('\\', '/')
    if (path.includes(':')) return
    return (
      <button
        className="file-link"
        title={'打开 ' + path}
        onClick={() => openFile(path, Number(match[2]) || undefined)}
      >
        <FileCode2 />
        {children}
      </button>
    )
  }
  function markdown(text: string, key: string) {
    return (
      <Markdown
        key={key}
        remarkPlugins={[remarkGfm]}
        components={{
          img: () => null,
          a: ({ children, href }) =>
            fileLink(href ?? '', children) ??
            (href && /^https?:/i.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            )),
          code: ({ children, className }) =>
            (!className &&
            typeof children === 'string' &&
            steps.some(
              (s) =>
                ['read_file', 'view_image', 'edit_file', 'write_file'].includes(s.name) &&
                (children === s.label ||
                  children.startsWith(s.label + ':') ||
                  children.startsWith(s.label + '#L')),
            )
              ? fileLink(children, children)
              : undefined) ?? <code className={className}>{children}</code>,
          pre: ({ children }) => {
            const item = Children.toArray(children)[0]
            const content = isValidElement<{ children?: string; className?: string }>(item) ? item.props : {}
            return (
              <div className="code-snippet">
                <div>
                  <span>{content.className?.replace('language-', '') || '代码'}</span>
                  <button title="复制代码" onClick={() => copy(String(content.children ?? ''))}>
                    <Copy />
                    复制
                  </button>
                </div>
                <pre>{children}</pre>
              </div>
            )
          },
        }}
      >
        {text}
      </Markdown>
    )
  }
  const blocks = []
  let pos = 0
  for (const [at, items] of groups) {
    if (at > pos) blocks.push(markdown(message.content.slice(pos, at), 'md-' + pos))
    for (let i = 0; i < items.length;) {
      const start = i
      const pictures = !!items[i].picture
      while (i < items.length && !!items[i].picture === pictures) i++
      const run = items.slice(start, i)
      blocks.push(
        pictures ? (
          <ViewedImages key={run[0].id} files={run.map((s) => s.picture!)} show={show} />
        ) : (
          <TaskLog key={run[0].id} steps={run} review={review} undo={undo} busy={busy} />
        ),
      )
    }
    pos = at
  }
  if (pos < message.content.length) blocks.push(markdown(message.content.slice(pos), 'md-' + pos))
  return (
    <>
      <div className="answer-heading">
        <b>
          <span className="logo" />
          {message.agent}
        </b>
        {steps.length > 0 && (
          <button className="toggle-tools" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <ChevronDown />
            {expanded ? '收起工具调用' : '展开工具调用'}
            <span>{steps.length}</span>
          </button>
        )}
      </div>
      {!message.content && !message.error && !steps.length && !message.phase && (
        <span className="thinking">正在思考…</span>
      )}
      {expanded && hidden > 0 && (
        <button className="earlier" onClick={() => setVisibleCount(visibleCount + 100)}>
          显示更早的 {Math.min(hidden, 100)} 项操作 <ChevronDown />
        </button>
      )}
      {blocks}
    </>
  )
}
function App({
  initial,
  hasKey,
  connected,
}: {
  initial: Conversation[]
  hasKey: boolean
  connected: boolean
}) {
  const [settings, setSettings] = useState<Settings>(() => {
    return restoreSettings(defaults, read(configKey, {}), hasKey)
  })
  const [history, setHistory] = useState(initial)
  const [projects, setProjects] = useState<Recent[]>(() => read('yingluo.projects', []))
  const [panel, setPanel] = useState(false)
  const [target, setTarget] = useState<{ path: string; line?: number; projectId: string }>()
  function openFile(path: string, line?: number) {
    if (!project) return
    setTarget({ path, line, projectId: project.id })
    setPanel(true)
  }
  const [refresh, setRefresh] = useState(0)
  const [undoStep, setUndoStep] = useState<Step>()
  const [zoom, setZoom] = useState<Attachment>()
  const [loading, setLoading] = useState(false)
  const [files, setFiles] = useState<Attachment[]>([])
  const [dragging, setDragging] = useState(false)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [picked, pick] = useState(0)
  const [chat, setChat] = useState(() => blank())
  const project = chat.project
  const [grants, setGrants] = useState<Record<string, Access | undefined>>({})
  const grant = grants[chat.id]
  const access = grant && grant.project === project?.id ? grant : undefined
  const permission = chat.permission === 'auto' || chat.permission === 'read' ? chat.permission : 'ask'
  const activeMode = access ? 'full' : permission
  const changes = chat.messages.flatMap((m) => m.steps?.filter((s) => s.undoId) ?? [])
  const [temporary, setTemporary] = useState(false)
  const [sidebar, setSidebar] = useState(!small.matches)
  const [recent, setRecent] = useState(true)
  const [autoDark, setAutoDark] = useState(systemDark.matches)
  const [preview, setPreview] = useState<Pick<Settings, 'accent' | 'theme'>>()
  const appearance = preview ?? settings
  const dark = appearance.theme === 'dark' || (appearance.theme === 'auto' && autoDark)
  const [menu, setMenu] = useState('')
  const [modal, setModal] = useState<
    'settings' | 'search' | 'prompts' | 'delete' | 'project' | 'undo' | 'image' | 'access' | ''
  >('')
  const [tab, setTab] = useState(0)
  const [query, setQuery] = useState('')
  const [deleting, setDeleting] = useState('')
  const [input, setInput] = useState('')
  const [toast, setToast] = useState('')
  const foreground = useRef(chat.id)
  const jobs = useRef(
    new Map<
      string,
      {
        id: string
        request: AbortController
        current: Conversation
        private: boolean
        manual?: boolean
        model: string
      }
    >(),
  )
  const [tasks, setTasks] = useState<Record<string, 'running' | 'waiting'>>({})
  const busy = !!tasks[chat.id]
  const [compacting, setCompacting] = useState<Record<string, boolean>>({})
  function mark(id: string, status?: 'running' | 'waiting') {
    setTasks((old) => {
      if (old[id] === status) return old
      const next = { ...old }
      if (status) next[id] = status
      else delete next[id]
      return next
    })
  }
  function dropJob(id: string) {
    jobs.current.get(id)?.request.abort()
    jobs.current.delete(id)
    mark(id)
  }
  const timer = useRef<number>(0)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const empty = !chat.messages.length
  const focus = () => requestAnimationFrame(() => textarea.current?.focus())
  function notify(text: string) {
    clearTimeout(timer.current)
    setToast(text)
    timer.current = window.setTimeout(() => setToast(''), 2500)
  }
  function write(key: string, data: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(data))
      return true
    } catch {
      notify('浏览器存储不可用或已满，更改仅在本页生效。')
      return false
    }
  }
  function configure(next: Settings) {
    setSettings(next)
    return write(configKey, preferences(next))
  }
  function openSettings(index = 0) {
    setMenu('')
    setTab(index)
    setModal('settings')
  }
  function hideMobile() {
    if (small.matches) setSidebar(false)
  }
  function forgetData(items: Conversation[]) {
    const messages = items.flatMap((c) => c.messages)
    const turns = messages.map((m) => m.turn).filter(Boolean)
    const changes = messages.flatMap((m) => m.steps?.map((s) => s.undoId).filter(Boolean) ?? [])
    if (items.length)
      void local('forget', {
        turns,
        changes,
        chats: items.map((c) => c.id),
        temporary: items.length === 1 && temporary && items[0].id === chat.id,
      }).catch(() => notify('本机索引清理失败，请检查本地服务。'))
  }
  function saveChat(next: Conversation) {
    setHistory((items) => [next, ...items.filter((c) => c.id !== next.id)])
  }
  function selectPermission(mode: Permission | 'full') {
    setMenu('')
    if (mode === activeMode || busy) return
    if (mode === 'full') return setModal('access')
    if (access) {
      setGrants((prev) => ({ ...prev, [chat.id]: undefined }))
      void local('access', { chat: chat.id, project: project?.id, allow: false }).catch(() => {})
    }
    const next = { ...chat, permission: mode }
    setChat(next)
    if (!temporary && !empty) saveChat(next)
  }
  const [granting, setGranting] = useState(false)
  async function allowAccess() {
    if (!project || busy || granting) return
    setGranting(true)
    try {
      const { token } = await local<{ token: string }>('access', {
        project: project.id,
        chat: chat.id,
        allow: true,
      })
      setGrants((prev) => ({ ...prev, [chat.id]: { chat: chat.id, project: project.id, token } }))
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setGranting(false)
      setModal('')
    }
  }
  function fresh() {
    return blank(chat.agent, project, permission)
  }
  function stopped(m: Message): Message {
    return {
      ...m,
      phase: undefined,
      steps: m.steps?.map((s) =>
        s.state === 'waiting' || s.state === 'running' ? { ...s, state: 'stopped' } : s,
      ),
    }
  }
  async function resume(c: Conversation) {
    if (jobs.current.has(c.id) || !c.project) {
      openChat(c)
      return
    }
    try {
      const p = await local<Project>('open', { path: c.project.root })
      openChat({ ...c, project: p })
      remember(p)
    } catch {
      openChat({ ...c, project: { ...c.project, id: '' } })
      setPanel(false)
      notify('原项目暂时不可用。仍可查看历史，请重新选择文件夹后继续。')
    }
  }
  function remember(p: Recent) {
    const list = [{ name: p.name, root: p.root }, ...projects.filter((q) => q.root !== p.root)].slice(0, 8)
    setProjects(list)
    write('yingluo.projects', list)
  }
  function selectProject(p?: Project) {
    if (busy) return
    if (p) remember(p)
    setTarget(undefined)
    if (p?.root === project?.root) {
      setChat({ ...chat, project: p })
      setModal('')
      hideMobile()
      return
    }
    if (empty) {
      const next = blank(chat.agent, p)
      foreground.current = next.id
      if (project) setFiles([])
      setChat(next)
      setModal('')
      setMenu('')
      hideMobile()
    } else openChat(blank(chat.agent, p))
    setPanel(!!p && window.innerWidth >= 1190)
    focus()
  }
  async function openRecent(p: Recent) {
    try {
      selectProject(await local<Project>('open', { path: p.root }))
    } catch (e) {
      notify((e as Error).message)
    }
  }
  async function review(step: string, allow: boolean) {
    try {
      await local('review', { id: step, allow })
    } catch (e) {
      notify((e as Error).message)
    }
  }
  async function undo() {
    if (!undoStep || busy || !project) return
    try {
      await local('undo', { project: project.id, id: undoStep.undoId })
      const next = {
        ...chat,
        messages: chat.messages.map((m) => ({
          ...m,
          steps: m.steps?.map((s) => (s.id === undoStep.id ? { ...s, undone: true } : s)),
        })),
      }
      setChat(next)
      if (!temporary) saveChat(next)
      setRefresh((n) => n + 1)
      notify('已撤销文件变更')
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setModal('')
      setUndoStep(undefined)
    }
  }
  function confirmUndo(s: Step) {
    setUndoStep(s)
    setModal('undo')
  }
  function openChat(next = fresh(), temp = false, discard = false) {
    if (temporary) forgetData([chat])
    const previous = jobs.current.get(chat.id)
    if (previous && (temporary || discard || (!project && !previous.manual))) {
      if (!temporary && !discard) {
        const paused = {
          ...chat,
          messages: chat.messages.map((m, i) =>
            i === chat.messages.length - 1 ? { ...stopped(m), error: '已停止生成' } : m,
          ),
        }
        saveChat(paused)
        if (next.id === chat.id) next = paused
      }
      dropJob(chat.id)
    }
    next = jobs.current.get(next.id)?.current ?? next
    foreground.current = next.id
    setChat(next)
    stick.current = true
    setInput('')
    setFiles([])
    if (!next.project || next.project.root !== project?.root) {
      setPanel(false)
      setTarget(undefined)
    }
    setModal('')
    setMenu('')
    setTemporary(temp)
    hideMobile()
    if (!small.matches) focus()
  }
  function openSearch() {
    setQuery('')
    setModal('search')
  }
  function insert(text: string) {
    setInput((curr) => (curr ? text + curr : text))
    setModal('')
    hideMobile()
    focus()
  }
  function clearHistory() {
    for (const [id, job] of jobs.current) if (!job.private) dropJob(id)
    setHistory([])
    if (!temporary) {
      const next = fresh()
      foreground.current = next.id
      setChat(next)
    }
    notify('对话记录已清空')
  }
  useEffect(() => {
    const resize = () => setSidebar(!small.matches)
    const theme = () => setAutoDark(systemDark.matches)
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.picker')) setMenu('')
    }
    small.addEventListener('change', resize)
    systemDark.addEventListener('change', theme)
    document.addEventListener('pointerdown', outside)
    return () => {
      small.removeEventListener('change', resize)
      systemDark.removeEventListener('change', theme)
      document.removeEventListener('pointerdown', outside)
    }
  }, [])
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (modal || e.isComposing) return
      if (e.ctrlKey && e.key.toLowerCase() === 'o' && !busy) {
        e.preventDefault()
        setModal('project')
        return
      }
      if (e.key === 'Escape') {
        if (menu) setMenu('')
        else if (panel && window.innerWidth < 1190) setPanel(false)
        else hideMobile()
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault()
          openSearch()
        }
        if (e.key.toLowerCase() === 'i') {
          e.preventDefault()
          openChat()
        }
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })
  useEffect(() => {
    const el = textarea.current!
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [input])
  useEffect(() => {
    if (log.current && stick.current) log.current.scrollTop = log.current.scrollHeight
  }, [chat])

  useEffect(() => {
    const match = input.match(/(?:^|\s|[\u3000-\u9fff])@([^\s@]*)$/)
    setSuggestions([])
    pick(0)
    if (!match || !project?.id) return
    const abort = new AbortController()
    const time = setTimeout(async () => {
      try {
        const result = await local<{ items: { path: string; folder: boolean }[] }>(
          'list',
          { project: project.id, query: match[1], mention: true },
          abort.signal,
        )
        if (!abort.signal.aborted)
          setSuggestions(
            result.items
              .filter((i) => !i.folder)
              .slice(0, 6)
              .map((i) => i.path),
          )
      } catch {}
    }, 120)
    return () => {
      clearTimeout(time)
      abort.abort()
    }
  }, [input, project])
  async function mention(path: string) {
    if (!project || loading || files.length >= 8) return
    setSuggestions([])
    setLoading(true)
    try {
      const f = await local<Attachment>('preview', { project: project.id, path })
      if (foreground.current !== chat.id) return
      addFiles([f])
      setInput((value) => value.replace(/@[^\s@]*$/, ''))
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  function addFiles(list: Attachment[]) {
    if (
      files.length + list.length > 8 ||
      [...files, ...list].reduce((n, f) => n + (f.image?.length ?? f.text?.length ?? 0), 0) > 22000000
    ) {
      notify('最多 8 个附件，请减少附件数量或大小。')
      return
    }
    setFiles((prev) => [...prev, ...list])
    if (window.innerWidth < 1190) setPanel(false)
    focus()
  }
  async function attach(selected: File[]) {
    if (!selected.length || loading) return
    if (selected.length > 8) return notify('每次最多添加 8 份附件。')
    setLoading(true)
    try {
      const loaded = await Promise.all(selected.map(fileInput))
      if (foreground.current === chat.id) addFiles(loaded)
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  function adjustWindow(n?: number) {
    const key = modelKey(settings)
    const windows = { ...chat.windows }
    if (n === undefined || n === activeWindow(settings).base) delete windows[key]
    else windows[key] = n
    const next = { ...chat, windows }
    setChat(next)
    const job = jobs.current.get(chat.id)
    if (job) {
      job.current = next
      if (job.model === key)
        void local('window', {
          id: job.id,
          chat: chat.id,
          windowK: activeWindow(settings, windows).windowK,
        }).catch(() => notify('长度将在下一次发送时生效。'))
    } else if (!temporary && !empty) saveChat(next)
  }
  function autoCompress(auto: boolean) {
    configure({ ...settings, context: { ...settings.context, auto } })
    const job = jobs.current.get(chat.id)
    if (job)
      void local('window', { id: job.id, chat: chat.id, auto }).catch(() =>
        notify('设置将在下一次发送时生效。'),
      )
  }
  async function compactNow() {
    const previous = jobs.current.get(chat.id)
    if (previous) {
      try {
        await local('window', { id: previous.id, chat: chat.id, compact: true })
        notify('已安排在下一轮请求前压缩')
      } catch {
        notify('当前任务已结束，请再次点击压缩')
      }
      return
    }
    if (!settings.model || !chat.messages.length || busy) return
    if (project && !project.id) {
      notify('请重新打开项目文件夹')
      return
    }
    const request = new AbortController()
    const job = {
      id: id(),
      request,
      current: chat,
      private: temporary,
      manual: true,
      model: modelKey(settings),
    }
    jobs.current.set(chat.id, job)
    mark(chat.id, 'running')
    setCompacting((c) => ({ ...c, [chat.id]: true }))
    const prior = chat.extraUsage ?? []
    try {
      await runLocal(
        settings,
        chat.messages,
        request.signal,
        (event) => {
          if (jobs.current.get(chat.id) !== job) return
          const c = job.current
          if (event.type === 'window') job.current = { ...c, stats: event.stats }
          if (event.type === 'usage') job.current = { ...c, extraUsage: [...prior, event.usage] }
          if (event.type === 'compacted')
            job.current = {
              ...c,
              checkpoints: [...(c.checkpoints ?? []), { ...event.checkpoint, anchor: c.messages.at(-1)?.id }],
            }
          if (foreground.current === chat.id) setChat(job.current)
        },
        project,
        permission,
        temporary,
        undefined,
        { id: job.id, chat, manual: true },
      )
      if (foreground.current === chat.id) notify('已压缩上下文，原始对话已保留')
    } catch (err) {
      if (foreground.current === chat.id) notify(request.signal.aborted ? '已停止压缩' : errorMessage(err))
    } finally {
      if (jobs.current.get(chat.id) === job) {
        jobs.current.delete(chat.id)
        if (!temporary) saveChat(job.current)
        mark(chat.id)
      }
      setCompacting((c) => ({ ...c, [chat.id]: false }))
    }
  }
  async function send(retry = false) {
    if (busy || loading || (!retry && !input.trim() && !files.length)) return
    if (project && !project.id) {
      setModal('project')
      return
    }
    if (project && !settings.model) {
      openSettings(1)
      return
    }
    if (!currentModel(settings).vision && files.some((f) => f.image)) {
      notify('当前模型不支持图片，请选择支持视觉输入的模型')
      return
    }
    const messages: Message[] = retry
      ? chat.messages.slice(0, -1)
      : [...chat.messages, { id: id(), role: 'user', content: input.trim(), files: files.map(storedFile) }]
    const current: Conversation = {
      ...chat,
      checkpoints: retry
        ? chat.checkpoints?.filter((c) => c.anchor !== chat.messages.at(-1)?.id)
        : chat.checkpoints,
      extraUsage:
        retry && chat.messages.at(-1)?.usage
          ? [...(chat.extraUsage ?? []), chat.messages.at(-1)!.usage!]
          : chat.extraUsage,
      title: chat.title || (input.trim() || files[0]?.name || '项目任务').slice(0, 42),
      messages,
    }
    const request = new AbortController()
    const job = { id: id(), request, current, private: temporary, model: modelKey(settings) }
    jobs.current.set(chat.id, job)
    const isLive = () => jobs.current.get(chat.id) === job
    setMenu('')
    mark(chat.id, 'running')
    if (!retry) {
      setInput('')
      setFiles([])
    }
    stick.current = true
    const answer: Message = { id: id(), role: 'assistant', content: '', agent: agents[chat.agent].name }
    let finalStart = 0
    function render() {
      const next = { ...current, windows: job.current.windows, messages: [...messages, { ...answer }] }
      job.current = next
      if (foreground.current === chat.id) setChat(next)
      return next
    }
    const pending = render()
    if (!temporary) saveChat({ ...pending, messages: [...messages, { ...answer, error: '生成已中断' }] })
    const timeout = project ? undefined : window.setTimeout(() => request.abort('timeout'), 240000)
    let lastSnapshot = 0
    const positions = new Map<string, number>()
    try {
      if (settings.model) {
        await runLocal(
          settings,
          messages,
          request.signal,
          (event) => {
            if (!isLive()) return
            if (event.type === 'phase') finalStart = answer.content.length
            if (event.type === 'window') current.stats = event.stats
            if (event.type === 'notice') {
              answer.notice = event.text
              setCompacting((c) => ({ ...c, [chat.id]: false }))
            }
            if (event.type === 'compacting') {
              answer.phase = '正在压缩上下文…'
              setCompacting((c) => ({ ...c, [chat.id]: true }))
            }
            if (event.type === 'compacted') {
              current.checkpoints = [
                ...(current.checkpoints ?? []),
                { ...event.checkpoint, anchor: answer.id },
              ]
              answer.phase = '正在继续任务…'
              setCompacting((c) => ({ ...c, [chat.id]: false }))
            }
            if (event.type === 'phase')
              answer.phase = event.final
                ? '正在汇总结果…'
                : project
                  ? '正在处理 · 第 ' + event.round + ' 轮'
                  : '正在思考…'
            if (event.type === 'text') {
              answer.phase = undefined
              answer.content += event.text
            }
            if (event.type === 'usage') answer.usage = event.usage
            if (event.type === 'context') answer.turn = event.turn
            if (event.type === 'step') {
              const steps = answer.steps ?? []
              const index = positions.get(event.step.id) ?? steps.length
              positions.set(event.step.id, index)
              const { snapshot, ...details } = event.step
              const step: Step = { ...details, offset: steps[index]?.offset ?? answer.content.length }
              if (snapshot && step.state === 'done')
                step.picture = storedFile({ name: step.label, image: snapshot })
              mark(chat.id, step.state === 'waiting' ? 'waiting' : 'running')
              answer.steps = steps.slice()
              answer.steps[index] = step
              if (step.state === 'waiting') {
                if (foreground.current === chat.id && window.innerWidth < 1190) setPanel(false)
                if (foreground.current === chat.id) stick.current = true
                else notify('任务等待确认 · ' + current.title)
              }
              if (step.state === 'done' && (step.undoId || step.shell)) setRefresh((n) => n + 1)
              answer.phase = undefined
            }
            const now = Date.now()
            const snapshot = render()
            if (
              !temporary &&
              event.type === 'step' &&
              (event.step.undoId || event.step.state === 'waiting' || now - lastSnapshot > 3000)
            ) {
              lastSnapshot = now
              saveChat({ ...snapshot, messages: [...messages, { ...stopped(answer), error: '生成已中断' }] })
            }
          },
          project,
          permission,
          temporary,
          access,
          { id: job.id, chat: current },
        )
        if (finalStart > 0) answer.finalText = answer.content.slice(finalStart).trimStart()
      } else
        await complete(settings, chat.agent, messages, request.signal, (chunk) => {
          if (!isLive()) return
          answer.content += chunk
          render()
        })
    } catch (err) {
      answer.error = request.signal.aborted
        ? request.signal.reason === 'timeout'
          ? '请求超时'
          : '已停止生成'
        : errorMessage(err)
    } finally {
      clearTimeout(timeout)
      setCompacting((c) => ({ ...c, [chat.id]: false }))
      if (isLive()) {
        jobs.current.delete(chat.id)
        Object.assign(answer, stopped(answer))
        const done = render()
        if (!temporary) saveChat(done)
        mark(chat.id)
        if (foreground.current !== chat.id && !request.signal.aborted)
          notify((answer.error ? '任务中断 · ' : '任务完成 · ') + current.title)
      }
    }
  }

  const lastSaved = useRef(history)
  useEffect(() => {
    if (history !== lastSaved.current) {
      const updated = history.filter((c) => !lastSaved.current.includes(c))
      const deleted = lastSaved.current.filter((c) => !history.some((h) => h.id === c.id))
      const warn = () => notify('对话存储不可用或空间不足，当前更改仅在本页生效。')
      for (const c of updated) storeChat(c.id, { ...c, updated: Date.now() }, store).catch(warn)
      for (const c of deleted) removeChat(c.id, store).catch(warn)
      if (deleted.length) forgetData(deleted)
      lastSaved.current = history
    }
  }, [history])
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制')
    } catch {
      notify('复制失败，请检查浏览器权限')
    }
  }
  const [album, setAlbum] = useState<Attachment[]>([])
  const showPicture = (file: Attachment, files: Attachment[] = []) => {
    setAlbum(files)
    setZoom(file)
    setModal('image')
  }
  const visibleHistory = history.filter((c) => tasks[c.id] || !project || c.project?.root === project.root)
  const chosenMode = modes.find((m) => m.id === activeMode) ?? modes[0]
  const PermissionIcon = activeMode === 'full' ? ShieldAlert : activeMode === 'read' ? Shield : ShieldCheck
  const choose = (key: string) => setMenu(menu === key ? '' : key)
  const close = () => {
    setPreview(undefined)
    setAlbum([])
    setZoom(undefined)
    setModal('')
  }
  return (
    <div
      style={themeStyle(appearance.accent, dark)}
      className={'app' + (dark ? ' dark' : '') + (sidebar ? ' expanded' : '')}
    >
      {sidebar && <button className="shade" aria-label="关闭侧栏" onClick={() => setSidebar(false)} />}
      {sidebar && (
        <aside>
          <div className="brand">
            <span className="logo" />
            Yingluo
            <button className="icon" title="收起侧栏" onClick={() => setSidebar(false)}>
              <PanelLeft />
            </button>
          </div>
          <nav>
            <button className="new" onClick={() => openChat()}>
              <Plus />
              新建对话<kbd>Ctrl I</kbd>
            </button>
            <button onClick={openSearch}>
              <Search />
              搜索对话<kbd>Ctrl K</kbd>
            </button>
            <button onClick={() => setModal('prompts')}>
              <BookOpen />
              提示词库
            </button>
          </nav>
          <div className="sidebar-projects">
            <div>
              <span>项目</span>
              <button
                title="打开项目 (Ctrl+O)"
                className="icon"
                disabled={busy}
                onClick={() => setModal('project')}
              >
                <FolderPlus />
              </button>
            </div>
            {!projects.length && (
              <button className="project-link" disabled={busy} onClick={() => setModal('project')}>
                <FolderOpen />
                打开文件夹
              </button>
            )}
            {projects.slice(0, 4).map((p) => (
              <button
                className={'project-link' + (project?.root === p.root ? ' current' : '')}
                key={p.root}
                onClick={() => (project?.root === p.root ? setPanel(!panel) : openRecent(p))}
                disabled={busy && p.root !== project?.root}
                title={p.root}
              >
                {project?.root === p.root ? <FolderOpen /> : <Folder />}
                <span>{p.name}</span>
              </button>
            ))}
          </div>
          <button className="recent" aria-expanded={recent} onClick={() => setRecent(!recent)}>
            {project ? '项目对话' : '最近对话'}
            <ChevronDown />
          </button>
          {recent && (
            <div className="history">
              {visibleHistory.length === 0 && <p>暂无对话记录</p>}
              {visibleHistory.map((c) => (
                <div key={c.id} className={c.id === chat.id ? 'active' : ''}>
                  <button onClick={() => resume(c)}>
                    {tasks[c.id] === 'waiting' ? (
                      <ShieldAlert className="needs-review" />
                    ) : tasks[c.id] ? (
                      <LoaderCircle className="spin" />
                    ) : c.project ? (
                      <Folder />
                    ) : (
                      <MessageSquare />
                    )}
                    <span title={c.title}>
                      {tasks[c.id] === 'waiting' ? '等待确认 · ' : ''}
                      {c.title}
                    </span>
                  </button>
                  <button
                    title="删除对话"
                    className="icon"
                    onClick={() => {
                      setDeleting(c.id)
                      setModal('delete')
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
            </div>
          )}
          <button className="profile" aria-label="设置" title="设置" onClick={() => openSettings()}>
            <span className="avatar">
              <UserRound />
            </span>
            <span>{settings.name}</span>
            <Gear />
          </button>
        </aside>
      )}
      <main
        className={project && panel ? 'narrow' : ''}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          attach(Array.from(e.dataTransfer.files))
        }}
      >
        {dragging && (
          <div className="drag-shade">
            <Photo />
            松开即可添加图片或文件
          </div>
        )}
        <header className="topbar">
          {!sidebar && (
            <button className="icon" title="展开侧栏" onClick={() => setSidebar(true)}>
              <PanelLeft />
            </button>
          )}
          <div className="picker">
            <button className="agent" onClick={() => choose('agent')} aria-expanded={menu === 'agent'}>
              {agents[chat.agent].name}
              <ChevronDown />
            </button>
            {menu === 'agent' && (
              <div className="popup">
                {agents.map(({ name }, i) => {
                  const Icon = [Bot, PenLine, CodeXml][i]
                  return (
                    <button
                      key={name}
                      disabled={busy}
                      onClick={() => {
                        setChat({ ...chat, agent: i })
                        setMenu('')
                      }}
                    >
                      <Icon />
                      {name}
                      {i === chat.agent && <Check />}
                    </button>
                  )
                })}
                <button onClick={() => openSettings(3)}>
                  <Settings2 />
                  助手指令
                </button>
              </div>
            )}
          </div>
          <div className="tools">
            {project && (
              <button
                className={'icon' + (panel ? ' selected' : '')}
                title="项目文件和变更"
                aria-pressed={panel}
                onClick={() => setPanel(!panel)}
              >
                <PanelRight />
              </button>
            )}
            <button
              className={'icon' + (temporary ? ' selected' : '')}
              title={temporary ? '退出临时对话' : '临时对话'}
              onClick={() => openChat(fresh(), !temporary)}
            >
              <MessageCircleDashed />
            </button>
            <button
              className="icon"
              title={dark ? '切换浅色' : '切换深色'}
              onClick={() => configure({ ...settings, theme: dark ? 'light' : 'dark' })}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </div>
        </header>
        <section className={empty ? 'welcome' : 'conversation'}>
          {empty ? (
            <h1>
              {temporary
                ? '临时对话'
                : project
                  ? '想在项目里做点什么？'
                  : ['今天想做点什么？', '今天想写点什么？', '今天想实现什么？'][chat.agent]}
            </h1>
          ) : (
            <div
              className="log"
              ref={log}
              onScroll={({ currentTarget: el }) => {
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
              }}
            >
              <div className="thread">
                {chat.messages.map((m, i) => (
                  <article className={m.role} key={i}>
                    {m.role === 'user' ? (
                      <div>
                        {attachments(m).map((f, j) =>
                          isPicture(f) ? (
                            <button
                              key={j}
                              className="sent-image"
                              title="查看原图"
                              onClick={() => showPicture(f)}
                            >
                              <ChatImage file={f} />
                            </button>
                          ) : (
                            <strong key={j}>
                              <FileText />
                              {f.name}
                            </strong>
                          ),
                        )}
                        {m.content}
                      </div>
                    ) : (
                      <>
                        <Answer
                          key={chat.id + '-' + i}
                          openFile={project ? openFile : undefined}
                          message={m}
                          show={showPicture}
                          review={review}
                          undo={confirmUndo}
                          busy={busy}
                          copy={copy}
                        />
                        {m.notice && <div className="task-notice">{m.notice}</div>}
                        {chat.checkpoints
                          ?.filter((c) => c.anchor === m.id)
                          .map((c) => (
                            <CompactNote key={c.id} checkpoint={c} />
                          ))}
                        {m.phase && (
                          <div className="phase">
                            <LoaderCircle className="spin" />
                            {m.phase}
                          </div>
                        )}
                        {m.error && <p className="danger">{m.error}</p>}
                        <div className="actions">
                          {m.content && (
                            <button className="icon" title="复制" onClick={() => copy(m.content)}>
                              <Copy />
                            </button>
                          )}
                          {!busy &&
                            i === chat.messages.length - 1 &&
                            !m.steps?.some((s) => s.undoId || s.shell) && (
                              <button className="icon" title="重新生成" onClick={() => send(true)}>
                                <RotateCcw />
                              </button>
                            )}
                          {m.error && !m.error.includes('停止') && (
                            <button onClick={() => openSettings(1)}>模型连接</button>
                          )}
                          {m.usage && (
                            <small
                              title={
                                '输入 ' +
                                m.usage.input +
                                ' · 缓存 ' +
                                m.usage.cached +
                                ' · 输出 ' +
                                m.usage.output
                              }
                            >
                              {m.usage.round} 轮
                              {m.usage.input + m.usage.output > 0
                                ? ' · ' +
                                  (m.usage.estimated ? '约 ' : '') +
                                  (m.usage.input + m.usage.output).toLocaleString() +
                                  ' tokens'
                                : ''}
                            </small>
                          )}
                        </div>
                      </>
                    )}
                  </article>
                ))}
              </div>
            </div>
          )}
          <div className="composeArea">
            <div className="composer">
              {!!suggestions.length && (
                <div className="mentions">
                  {suggestions.map((path, i) => (
                    <button
                      key={path}
                      aria-pressed={i === picked}
                      onMouseEnter={() => pick(i)}
                      onClick={() => mention(path)}
                    >
                      <FileCode2 />
                      <span>{path}</span>
                    </button>
                  ))}
                </div>
              )}
              {(!!files.length || loading) && (
                <div className="attachments">
                  {files.map((f, i) => (
                    <div key={i} className="attachment">
                      {f.image ? (
                        <button className="thumb" onClick={() => showPicture(f)}>
                          <img src={f.image} alt={f.name} />
                        </button>
                      ) : (
                        <FileText />
                      )}
                      <span title={f.name}>{f.name}</span>
                      <button title="移除附件" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                        <X />
                      </button>
                    </div>
                  ))}
                  {loading && <LoaderCircle className="spin" />}
                </div>
              )}
              <textarea
                aria-label="消息"
                ref={textarea}
                value={input}
                rows={1}
                placeholder={project ? '描述任务，输入 @ 引用项目文件…' : '输入消息，或描述你想完成的任务…'}
                onPaste={(e) => {
                  const items = Array.from(e.clipboardData.files)
                  if (items.length) {
                    e.preventDefault()
                    attach(items)
                  }
                }}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (suggestions.length && !e.nativeEvent.isComposing) {
                    if (e.key === 'Escape') {
                      setSuggestions([])
                      e.stopPropagation()
                      return
                    }
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault()
                      pick(
                        (picked + (e.key === 'ArrowUp' ? -1 : 1) + suggestions.length) % suggestions.length,
                      )
                      return
                    }
                    if (e.key === 'Enter' || e.key === 'Tab') {
                      e.preventDefault()
                      mention(suggestions[picked])
                      return
                    }
                  }
                  if (
                    e.key === 'Enter' &&
                    !e.nativeEvent.isComposing &&
                    !e.shiftKey &&
                    (settings.sendKey === 'Enter' || e.ctrlKey || e.metaKey)
                  ) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <div className="composeTools">
                <input
                  hidden
                  type="file"
                  ref={upload}
                  accept={accepts}
                  multiple
                  onChange={(e) => {
                    attach(Array.from(e.target.files ?? []))
                    e.target.value = ''
                  }}
                />
                <button className="icon" title="添加图片或文本附件" onClick={() => upload.current?.click()}>
                  <Paperclip />
                </button>
                <i />
                <ContextMeter
                  key={chat.id}
                  settings={settings}
                  chat={chat}
                  draft={input}
                  files={files}
                  open={menu === 'context'}
                  toggle={() => choose('context')}
                  setWindow={adjustWindow}
                  reset={() => adjustWindow()}
                  compact={compactNow}
                  auto={autoCompress}
                  busy={busy}
                  compressing={!!compacting[chat.id]}
                  configure={() => openSettings(2)}
                />
                <ModelPicker
                  settings={settings}
                  menu={menu}
                  choose={choose}
                  busy={busy}
                  configure={configure}
                  open={() => openSettings(1)}
                />
                <button className="icon tune" title="助手指令" onClick={() => openSettings(3)}>
                  <Settings2 />
                </button>
                {busy ? (
                  <button
                    className="send"
                    title="停止生成"
                    onClick={() => jobs.current.get(chat.id)?.request.abort()}
                  >
                    <Square fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send"
                    title="发送"
                    disabled={loading || (!input.trim() && !files.length)}
                    onClick={() => send()}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </div>
            <div className="context-bar">
              <button
                title={project?.root || '打开项目 (Ctrl+O)'}
                disabled={busy}
                onClick={() => setModal('project')}
              >
                <FolderOpen />
                <span>{project?.name || '选择文件夹'}</span>
                <ChevronDown />
              </button>
              {project && (
                <div className="picker permissions" data-mode={activeMode}>
                  <button
                    aria-expanded={menu === 'permissions'}
                    disabled={busy}
                    onClick={() => choose('permissions')}
                  >
                    <PermissionIcon />
                    {chosenMode.label}
                    <ChevronDown />
                  </button>
                  {menu === 'permissions' && (
                    <div className="popup" role="group" aria-label="项目权限">
                      {modes.map((m) => (
                        <button
                          key={m.id}
                          data-mode={m.id}
                          aria-pressed={m.id === activeMode}
                          onClick={() => selectPermission(m.id)}
                        >
                          <div>
                            <span>{m.label}</span>
                            <small>{m.info}</small>
                          </div>
                          {m.id === activeMode && <Check />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            {empty && (
              <div className="chips">
                {(project ? projectPrompts : prompts).map(({ name, Icon, text }) => (
                  <button key={name} onClick={() => insert(text)}>
                    <Icon />
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
        <div className="hint">
          {!connected
            ? '本地服务未连接，请重新启动后刷新'
            : temporary
              ? '临时对话不保存历史，磁盘变更会保留'
              : project
                ? !settings.model
                  ? '选择真实模型后即可处理项目'
                  : '项目文件会按需发送给当前模型，请核对命令和变更'
                : 'Yingluo 可能会出错，请核实重要信息'}
        </div>
      </main>
      {panel && project && (
        <>
          <button className="panel-shade" aria-label="收起项目面板" onClick={() => setPanel(false)} />
          <ProjectPanel
            target={target?.projectId === project.id ? target : undefined}
            project={project}
            key={project.id}
            changes={changes}
            refresh={refresh}
            close={() => setPanel(false)}
            busy={busy}
            undo={confirmUndo}
            reference={(file) => addFiles([file])}
          />
        </>
      )}
      {modal === 'project' && (
        <ProjectDialog
          close={close}
          current={project}
          recent={projects}
          onOpen={selectProject}
          forget={(root) => {
            const list = projects.filter((p) => p.root !== root)
            setProjects(list)
            write('yingluo.projects', list)
          }}
        />
      )}
      {modal === 'access' && project && (
        <Modal
          title="允许完全访问？"
          close={() => {
            if (!granting) close()
          }}
        >
          <p>
            在「{project.name}
            」的当前对话中，助手可直接运行命令、联网、读写或删除项目外的文件。命令造成的变更无法在这里撤销。
          </p>
          <p>仅在信任项目和模型时开启。刷新页面后将恢复原权限。</p>
          <footer>
            <button disabled={granting} onClick={close}>
              取消
            </button>
            <button disabled={granting} className="primary grant-full" onClick={allowAccess}>
              <ShieldAlert />
              允许完全访问
            </button>
          </footer>
        </Modal>
      )}
      {modal === 'undo' && undoStep && (
        <Modal title="撤销文件变更" close={close}>
          <p>将「{undoStep.label}」还原到这次操作之前。若文件已被修改，撤销将自动取消。</p>
          <footer>
            <button onClick={close}>取消</button>
            <button className="primary" onClick={undo}>
              <Undo2 />
              确认撤销
            </button>
          </footer>
        </Modal>
      )}
      {modal === 'image' && zoom && (
        <Modal title={zoom.name} close={close}>
          <ChatImage file={zoom} zoom />
          {album.length > 1 && (
            <div className="viewed-controls">
              <button onClick={() => setZoom(album[(album.indexOf(zoom) + album.length - 1) % album.length])}>
                上一张
              </button>
              {album.indexOf(zoom) + 1} / {album.length}
              <button onClick={() => setZoom(album[(album.indexOf(zoom) + 1) % album.length])}>下一张</button>
            </div>
          )}
        </Modal>
      )}
      {modal === 'settings' && (
        <SettingsPanel
          preview={setPreview}
          initial={settings}
          hasKey={hasKey}
          tab={tab}
          clear={clearHistory}
          close={close}
          save={(s) => {
            const saved = configure(s)
            close()
            hideMobile()
            if (saved) notify('设置已保存')
          }}
        />
      )}
      {modal === 'search' && (
        <Modal title="搜索对话" close={close}>
          <label className="search">
            <Search />
            <input
              autoFocus
              placeholder="搜索标题或消息内容"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="results">
            {history
              .filter(
                (c) =>
                  c.messages.some((m) => m.content.toLowerCase().includes(query.trim().toLowerCase())) ||
                  c.title.toLowerCase().includes(query.trim().toLowerCase()),
              )
              .map((c) => (
                <button key={c.id} onClick={() => resume(c)}>
                  <MessageSquare />
                  <span>{c.title}</span>
                </button>
              ))}
          </div>
        </Modal>
      )}
      {modal === 'prompts' && (
        <Modal title="提示词库" close={close}>
          <div className="library">
            {prompts.map(({ name, Icon, text }) => (
              <button key={name} onClick={() => insert(text)}>
                <Icon />
                <div>
                  {name}
                  <small>{text}</small>
                </div>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {modal === 'delete' && (
        <Modal title="删除对话" close={close}>
          <p>确定删除这条对话吗？删除后无法恢复。</p>
          <footer>
            <button onClick={close}>取消</button>
            <button
              className="primary"
              onClick={() => {
                dropJob(deleting)
                setHistory(history.filter((c) => c.id !== deleting))
                if (chat.id === deleting) openChat(fresh(), false, true)
                close()
              }}
            >
              确认删除
            </button>
          </footer>
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
async function start() {
  const session = await initialize().catch(() => null)
  const old = read<Conversation[]>(chatKey, [])
  const saved = await values<Conversation & { updated: number }>(store).catch(() => [])
  const initial: Conversation[] = saved.sort((a, b) => b.updated - a.updated)
  if (old.length) {
    const migrated = old.filter((c) => !initial.some((item) => item.id === c.id))
    initial.push(...migrated)
    try {
      await Promise.all(migrated.map((c, i) => storeChat(c.id, { ...c, updated: Date.now() - i }, store)))
      localStorage.removeItem(chatKey)
    } catch {}
  }
  for (const c of initial) for (const m of c.messages) m.id ??= id()
  createRoot(document.getElementById('root')!).render(
    <App initial={initial} connected={!!session} hasKey={!!session?.hasKey} />,
  )
}
void start()
