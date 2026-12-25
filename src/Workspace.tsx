import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleX,
  File,
  FileCode2,
  FileImage,
  FilePenLine,
  FilePlus2,
  FileSearch,
  FileX2,
  Folder,
  FolderOpen,
  FolderTree,
  GitBranch,
  History,
  ListChecks,
  LoaderCircle,
  RefreshCw,
  Search,
  Terminal,
  Undo2,
  X,
} from 'lucide-react'
import { Modal } from './Settings'
import { local, type Project, type Step, type Attachment } from './local'

type Entry = { path: string; folder: boolean }
type Listing = { items: Entry[]; truncated: boolean }
export type Recent = Pick<Project, 'name' | 'root'>
export function ProjectDialog({
  current,
  recent,
  onOpen,
  forget,
  close,
}: {
  current?: Project
  recent: Recent[]
  onOpen: (p?: Project) => void
  forget: (root: string) => void
  close: () => void
}) {
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function open(value?: string) {
    if (pending) return
    setPending(true)
    setError('')
    const abort = new AbortController()
    request.current = abort
    try {
      const input = value ?? (await local<{ path: string }>('pick', {}, abort.signal)).path
      if (!input || abort.signal.aborted) return
      setPath(input)
      const project = await local<Project>('open', { path: input.trim().replace(/^"|"$/g, '') }, abort.signal)
      if (!abort.signal.aborted) onOpen(project)
    } catch (e) {
      if (!abort.signal.aborted) setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <Modal title="打开项目" close={close}>
      <div className="open-project">
        <button className="browse" onClick={() => pending ? request.current?.abort() : open()}>
          {pending ? <LoaderCircle className="spin" /> : <FolderOpen />}
          {pending ? '正在选择文件夹… 点击取消' : '选择本地文件夹'}
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (path.trim()) open(path)
          }}
        >
          <input
            placeholder="或粘贴项目的完整路径"
            aria-label="文件夹路径"
            autoComplete="off"
            value={path}
            onChange={(e) => {
              setPath(e.target.value)
              setError('')
            }}
          />
          <button type="submit" className="primary" disabled={pending || !path.trim()}>
            打开
          </button>
        </form>
        {error && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
        <small>选择后，模型可以按任务读取并接收项目文件。默认在写入和运行命令前逐次确认。</small>
        {!!recent.length && (
          <div className="recent-projects">
            <small>
              <History />
              最近项目
            </small>
            {recent.map((p) => (
              <div key={p.root}>
                <button disabled={pending} title={p.root} onClick={() => open(p.root)}>
                  <Folder />
                  <span>
                    {p.name}
                    <small>{p.root}</small>
                  </span>
                  {p.root === current?.root && <Check />}
                </button>
                <button className="icon" title="从最近项目移除" onClick={() => forget(p.root)}>
                  <X />
                </button>
              </div>
            ))}
          </div>
        )}
        {current && (
          <button className="leave" disabled={pending} onClick={() => onOpen()}>
            退出项目，开始普通对话
          </button>
        )}
      </div>
    </Modal>
  )
}

const labels: Record<string, [string, typeof File]> = {
  list_files: ['浏览目录', FolderTree],
  search_text: ['搜索代码', Search],
  read_file: ['读取文件', FileSearch],
  search_history: ['搜索历史', History],
  read_history: ['读取历史', History],
  view_image: ['查看图片', FileImage],
  update_plan: ['更新计划', ListChecks],
  write_file: ['写入文件', FilePlus2],
  edit_file: ['编辑文件', FilePenLine],
  delete_file: ['删除文件', FileX2],
  run_command: ['运行命令', Terminal],
}
const statuses = {
  waiting: '等待确认',
  running: '进行中',
  failed: '失败',
  done: '已完成',
  denied: '已拒绝',
  stopped: '已停止',
}
function Patch({ diff }: { diff: string }) {
  return (
    <pre className="patch">
      {diff.split('\n').map((line, i) => (
        <span
          key={i}
          className={
            line.startsWith('+')
              ? 'add'
              : line.startsWith('-')
                ? 'remove'
                : line.startsWith('@@')
                  ? 'range'
                  : ''
          }
        >
          {line || ' '}
        </span>
      ))}
    </pre>
  )
}
function Totals({ s }: { s: Step }) {
  return s.diff !== undefined ? (
    <span className="totals">
      <em>+{s.added}</em>
      <em>−{s.removed}</em>
    </span>
  ) : null
}

export function Activity({
  step: s,
  review,
  undo,
  busy,
  initial = false,
}: {
  step: Step
  review?: (id: string, allow: boolean) => Promise<void>
  undo?: (s: Step) => void
  busy: boolean
  initial?: boolean
}) {
  const [expanded, expand] = useState(initial)
  const [pending, setPending] = useState(false)
  const [label, Icon] = Object.hasOwn(labels, s.name) ? labels[s.name] : ['工具', File]
  const waiting = s.state === 'waiting',
    running = s.state === 'running'
  const command = s.name === 'run_command'
  const visible = waiting || (running && command) || expanded
  const tag = s.undone ? '已撤销' : statuses[s.state]
  const Status = running ? LoaderCircle : s.state === 'done' ? CircleCheck : waiting ? CircleDashed : CircleX
  async function respond(value: boolean) {
    if (!review || pending) return
    setPending(true)
    try {
      await review(s.id, value)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className={'activity ' + s.state + (visible ? ' visible' : '')}>
      <button
        className="summary"
        disabled={waiting}
        title={s.label}
        onClick={() => expand(!expanded)}
        aria-expanded={visible}
      >
        <Icon />
        <span>{s.operation === 'create' ? '新建文件' : label}</span>
        <code dir="ltr">
          {s.plan ? s.plan.filter((p) => p.status === 'completed').length + '/' + s.plan.length : s.label}
        </code>
        <Totals s={s} />
        <span className="marker" title={tag}>
          <Status className={running ? 'spin' : ''} />
          {(waiting || s.undone || s.state === 'denied' || s.state === 'failed') && tag}
        </span>
        {!waiting && (visible ? <ChevronDown /> : <ChevronRight />)}
      </button>
      {visible && (
        <div className="step-body">
          {s.plan ? (
            <div className="plan">
              {s.plan.map((item, i) => (
                <div key={i} className={item.status}>
                  {item.status === 'completed' ? (
                    <CircleCheck />
                  ) : item.status === 'in_progress' ? (
                    <CircleDashed />
                  ) : (
                    <Circle />
                  )}
                  {item.text}
                </div>
              ))}
            </div>
          ) : (
            <>
              {s.diff !== undefined && (
                <div className="diff-name" dir="ltr">
                  {s.label}
                </div>
              )}
              {command && (
                <>
                  <small>
                    {s.shell} · {s.cwd}
                  </small>
                  <pre className="cmd" dir="ltr">
                    {s.label}
                  </pre>
                </>
              )}
              {s.diff !== undefined && <Patch diff={s.diff} />}
              {s.output && (!s.undoId || s.state === 'failed') && <pre className="output">{s.output}</pre>}
              {waiting && review && (
                <div className="decision">
                  <small>
                    {command
                      ? '此命令以当前用户权限运行，可访问项目外文件和网络。请核对命令。'
                      : s.operation === 'delete'
                        ? '将从磁盘删除此文件。'
                        : '确认后将写入本地项目。'}
                  </small>
                  <div>
                    <button disabled={pending} onClick={() => respond(false)}>
                      拒绝
                    </button>
                    <button className="primary" disabled={pending} onClick={() => respond(true)}>
                      <Check />
                      {command ? '允许运行' : s.operation === 'delete' ? '允许删除' : '允许写入'}
                    </button>
                  </div>
                </div>
              )}
              {s.undoId && !s.undone && undo && (
                <button
                  disabled={busy}
                  className="undo"
                  title={busy ? '任务结束后可撤销' : '撤销此变更'}
                  onClick={() => undo(s)}
                >
                  <Undo2 />
                  撤销此变更
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function TaskLog({
  steps,
  review,
  undo,
  busy,
}: {
  steps: Step[]
  review: (id: string, allow: boolean) => Promise<void>
  undo: (s: Step) => void
  busy: boolean
}) {
  return (
    <div className="timeline">
      {steps.map((s) => (
        <Activity key={s.id} step={s} review={review} undo={undo} busy={busy} initial={!!s.plan} />
      ))}
    </div>
  )
}

export function ProjectPanel({
  project,
  close,
  changes,
  undo,
  busy,
  reference,
  refresh,
  target,
}: {
  target?: { path: string; line?: number }
  project: Project
  close: () => void
  changes: Step[]
  undo: (s: Step) => void
  busy: boolean
  reference: (file: Attachment) => void
  refresh: number
}) {
  const [tab, setTab] = useState(0)
  const [dir, setDir] = useState('')
  const [query, setQuery] = useState('')
  const [tick, setTick] = useState(0)
  const [result, setResult] = useState<Listing>()
  const [preview, setPreview] = useState<Attachment>()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const highlight = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!target) return
    setTab(0)
    setQuery('')
    setDir(target.path.split('/').slice(0, -1).join('/'))
    setSelected(target.path)
  }, [target])
  useEffect(() => {
    if (preview?.name === target?.path) highlight.current?.scrollIntoView({ block: 'center' })
  }, [preview, target])
  useEffect(() => {
    if (tab !== 0) return
    const controller = new AbortController()
    const signal = controller.signal
    setError('')
    setPreview(undefined)
    setResult(undefined)
    const t = setTimeout(
      () => {
        const response = selected
          ? local<Attachment>('preview', { project: project.id, path: selected }, signal).then(setPreview)
          : local<Listing>('list', { project: project.id, dir: query ? '' : dir, query }, signal).then(
              setResult,
            )
        response.catch((e) => {
          if (!signal.aborted) setError(e.message)
        })
      },
      query && !selected ? 160 : 0,
    )
    return () => {
      clearTimeout(t)
      controller.abort()
    }
  }, [dir, query, selected, tab, tick, refresh, project.id])
  const files = changes.filter((c) => !c.undone)
  const parts = dir.split('/').filter(Boolean)
  let body: ReactNode
  if (tab === 1)
    body = (
      <div className="changes">
        <small>此对话中通过文件工具写入的变更。命令产生的改动不在此列。</small>
        {!changes.length && <div className="file-blank">还没有文件变更</div>}
        {[...changes].reverse().map((s) => (
          <Activity key={s.id} step={s} undo={undo} busy={busy} />
        ))}
      </div>
    )
  else if (selected)
    body = (
      <div className="preview">
        <div className="file-head">
          <button className="icon" title="返回列表" onClick={() => setSelected('')}>
            <ArrowLeft />
          </button>
          <span title={selected}>{selected}</span>
          {preview && (
            <button className="attach-project" title="将文件添加到消息" onClick={() => reference(preview)}>
              <AtSign />
              引用
            </button>
          )}
        </div>
        {preview?.image ? (
          <img src={preview.image} alt={preview.name} />
        ) : preview?.text !== undefined ? (
          <pre className="source">
            {preview.text.length > 160000 || preview.text.split('\n', 4001).length > 4000
              ? preview.text
              : (preview.text || '（空文件）').split(/\r?\n/).map((line, i) => {
                  const active = target?.path === selected && target.line === i + 1
                  return (
                    <span
                      data-line={i + 1}
                      key={i}
                      ref={active ? highlight : undefined}
                      className={active ? 'highlight' : ''}
                    >
                      {line || ' '}
                    </span>
                  )
                })}
          </pre>
        ) : null}
      </div>
    )
  else
    body = (
      <>
        <label className="search">
          <Search />
          <input placeholder="按文件名搜索" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button title="清除搜索" onClick={() => setQuery('')}>
              <X />
            </button>
          )}
        </label>
        <div className="crumbs">
          <button
            title={project.root}
            onClick={() => {
              setQuery('')
              setDir('')
            }}
          >
            <FolderOpen />
            {project.name}
          </button>
          {!query &&
            parts.map((part, i) => (
              <button key={i} onClick={() => setDir(parts.slice(0, i + 1).join('/'))}>
                <ChevronRight />
                {part}
              </button>
            ))}
        </div>
        <div className="file-list">
          {dir && !query && (
            <button onClick={() => setDir(parts.slice(0, -1).join('/'))}>
              <ArrowLeft />
              上一级
            </button>
          )}
          {result?.items.map((item) => {
            const Icon = item.folder
              ? Folder
              : /\.(png|jpe?g|webp|gif)$/i.test(item.path)
                ? FileImage
                : FileCode2
            return (
              <button
                key={item.path}
                title={item.path}
                onClick={() => {
                  if (item.folder) {
                    setQuery('')
                    setDir(item.path)
                  } else setSelected(item.path)
                }}
              >
                <Icon />
                <span>{query ? item.path : item.path.split('/').at(-1)}</span>
                {item.folder && <ChevronRight />}
              </button>
            )
          })}
          {result?.items.length === 0 && (
            <div className="file-blank">{query ? '没有匹配的文件' : '此目录没有可显示的文件'}</div>
          )}
          {result?.truncated && <small>结果较多，请缩小范围。</small>}
        </div>
      </>
    )
  return (
    <div className="project-panel" role="complementary" aria-label="项目文件">
      <header>
        <button aria-pressed={!tab} onClick={() => setTab(0)}>
          文件
        </button>
        <button aria-pressed={!!tab} onClick={() => setTab(1)}>
          变更{!!files.length && <span>{files.length}</span>}
        </button>
        <div className="tools">
          {tab === 0 && (
            <button className="icon" title="刷新文件" onClick={() => setTick((s) => s + 1)}>
              <RefreshCw />
            </button>
          )}
          <button className="icon" title="关闭文件面板" onClick={close}>
            <X />
          </button>
        </div>
      </header>
      {tab === 0 && error && <p className="danger">{error}</p>}
      {body}
      {project.branch && (
        <div className="branch">
          <GitBranch />
          {project.branch}
        </div>
      )}
    </div>
  )
}
