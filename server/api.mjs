import { randomUUID } from 'node:crypto'
import { discover, diskKey, scrub, TurnCache } from './model.mjs'
import { openProject, readEntry, scan, UndoLog } from './workspace.mjs'
import { pickDirectory } from './native.mjs'
import { runAgent, Reviews } from './agent.mjs'
import { openArchive, isId } from './archive.mjs'

const maxBytes = 32 * 1024 * 1024
async function body(req) {
  const data = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > maxBytes) throw Error('请求超过 32 MiB，请减少附件或新建对话。')
    data.push(chunk)
  }
  return JSON.parse(Buffer.concat(data).toString() || '{}')
}

export function createAPI(options = {}) {
  const session = randomUUID()
  const projects = new Map()
  const reviews = new Reviews()
  const undo = new UndoLog()
  const cache = new TurnCache()
  const runs = new Map()
  const grants = new Map()
  let persistent,
    transient,
    reserved = 0
  function storage(temporary) {
    return temporary ? (transient ??= openArchive(':memory:')) : (persistent ??= openArchive(options.dataDir))
  }
  let picking = false

  async function serve(req, res) {
    const host = req.headers.host
    const origin = req.headers.origin
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    const action = req.url.slice('/api/'.length)
    const json = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    if (
      !local ||
      !/^(?:127\.0\.0\.1|localhost):\d+$/.test(host) ||
      origin !== 'http://' + host ||
      req.method !== 'POST' ||
      !req.headers['content-type']?.startsWith('application/json') ||
      req.headers['x-yingluo'] !== 'local' ||
      (action !== 'session' && req.headers['x-session'] !== session)
    ) {
      json({ error: '仅允许当前本地页面访问，请刷新页面。' }, 403)
      return
    }
    const abort = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) abort.abort()
    })
    const signal = abort.signal
    try {
      const data = await body(req)
      if (action === 'session') return json({ session, hasKey: options.hasKey ?? Boolean(await diskKey()) })
      if (action === 'models') return json(await discover(data, signal))
      if (action === 'pick') {
        if (picking) throw Error('已有文件夹选择窗口，请先完成选择。')
        picking = true
        try {
          return json({ path: await pickDirectory(signal) })
        } catch {
          throw Error('无法调起系统选择窗口，请粘贴本地文件夹的完整路径。')
        } finally {
          picking = false
        }
      }
      if (action === 'open') {
        const entry = await openProject(data.path)
        const existing = Array.from(projects.values()).find(
          (p) => p.root === entry.root && p.dev === entry.dev && p.ino === entry.ino,
        )
        if (existing) entry.id = existing.id
        projects.set(entry.id, entry)
        if (projects.size > 128) projects.delete(projects.keys().next().value)
        const { id, name, root, branch } = entry
        return json({ id, name, root, branch })
      }
      if (action === 'review') {
        reviews.answer(data.id, data.allow)
        return json({ ok: true })
      }
      if (action === 'stop') {
        runs.get(data.id)?.abort.abort()
        return json({ ok: true })
      }
      if (action === 'window') {
        const run = runs.get(data.id)
        if (!run || run.chat !== data.chat) throw Error('当前任务已结束。')
        if (Number.isFinite(data.windowK)) run.control.windowK = data.windowK
        if (typeof data.auto === 'boolean') run.control.auto = data.auto
        if (data.compact) run.control.compact = true
        return json({ ok: true })
      }
      if (action === 'forget') {
        for (const id of data.turns ?? []) cache.forget(id)
        for (const id of data.changes ?? []) undo.forget(id)
        for (const chat of data.chats ?? []) {
          if (!isId(chat)) continue
          grants.delete(chat)
          for (const run of runs.values()) if (run.chat === chat) run.abort.abort()
          persistent?.forget(chat)
          transient?.forget(chat)
          if (!persistent && !data.temporary) storage(false).forget(chat)
        }
        return json({ ok: true })
      }
      const project = projects.get(data.project)
      if (!project && (data.project || !['run', 'history'].includes(action)))
        throw Error('项目未连接，请重新打开文件夹。')
      switch (action) {
        case 'history': {
          const archive = storage(data.temporary).bind(data.chat, project)
          for (const m of data.messages ?? []) archive.save(m)
          for (const s of data.steps ?? []) {
            if (!['done', 'failed', 'denied'].includes(s.state) || typeof s.label !== 'string') continue
            archive.record({ ...s, label: scrub(s.label) }, scrub(String(s.output ?? '')), true)
          }
          return json({
            missing: archive.missing(data.ids ?? []),
            missingSteps: archive.missing(data.stepIds ?? [], 'hint'),
          })
        }
        case 'list':
          return json(
            await scan(project, {
              dir: data.dir,
              query: data.query,
              recursive: Boolean(data.query || data.mention),
              signal,
              limit: data.query ? 100 : 800,
            }),
          )
        case 'preview':
          return json(await readEntry(project, data.path, true))
        case 'undo':
          await undo.undo(project, data.id)
          return json({ ok: true })
        case 'access': {
          if (typeof data.chat !== 'string' || !data.chat) throw Error('未指定对话。')
          grants.delete(data.chat)
          if (data.allow !== true) return json({ ok: true })
          const token = randomUUID()
          grants.set(data.chat, { project: project.id, token })
          if (grants.size > 128) grants.delete(grants.keys().next().value)
          return json({ token })
        }
        case 'run': {
          if (data.permission === 'full') {
            const grant = grants.get(data.chat)
            if (!grant || grant.project !== project?.id || grant.token !== data.token)
              throw Error('完全访问权限已失效，请重新确认。')
          }
          if (!data.id || typeof data.id !== 'string' || runs.has(data.id) || runs.size >= 5)
            throw Error('已有任务正在运行，请稍后再试。')
          const db = data.indexed ? storage(data.temporary) : undefined
          const archive = db?.bind(data.chat, project)
          const messages = archive ? data.messages.map((m) => archive.resolve(m)) : data.messages
          const control = {}
          const bank = db
            ? {
                daily: () => storage(false).daily() + (transient?.daily() ?? 0) + reserved,
                reserve: (n) => {
                  reserved = Math.max(0, reserved + n)
                },
                charge: (n) => db.charge(n),
              }
            : undefined
          runs.set(data.id, { abort, control, chat: data.chat })
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, no-transform',
            'X-Content-Type-Options': 'nosniff',
          })
          res.flushHeaders()
          const emit = (event) => {
            if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n')
          }
          const keep = setInterval(() => emit({ type: 'ping' }), 15000)
          try {
            await runAgent({
              project,
              config: data.config,
              messages,
              session: {
                archive,
                bank,
                refs: data.refs,
                control,
                manual: data.manual === true,
                checkpoint: data.checkpoint,
              },
              permission: data.permission ?? 'ask',
              signal,
              emit,
              undo,
              reviews,
              cache: project && !data.temporary ? cache : undefined,
              modelFactory: options.modelFactory,
            })
            emit({ type: 'done' })
          } catch (e) {
            emit({ type: 'error', error: signal.aborted ? '已停止生成' : scrub(e.message) })
          } finally {
            runs.delete(data.id)
            clearInterval(keep)
            res.end()
          }
          return
        }
        default:
          json({ error: '未找到该操作。' }, 404)
      }
    } catch (e) {
      if (!res.headersSent && !res.destroyed)
        json({ error: e.code === 'ENOENT' ? '找不到指定的文件或文件夹。' : scrub(e.message) }, 400)
    }
  }
  const middleware = (req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.url.startsWith('/api/')) return serve(req, res)
    next()
  }
  middleware.close = () => {
    persistent?.close()
    transient?.close()
  }
  return middleware
}
