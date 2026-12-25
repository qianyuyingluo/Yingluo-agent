import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

const require = createRequire(import.meta.url)
const digest = (value) => createHash('sha256').update(value).digest('hex')
export const isId = (id) => typeof id === 'string' && /^[a-f\d-]{32,40}$/i.test(id)

// The browser owns the transcript. This local index allows request assembly and
// result lookup without shipping the entire transcript on every turn.
export function openArchive(file = process.env.YINGLUO_DATA_DIR) {
  const { DatabaseSync } = require('node:sqlite')
  const dir = file || path.join(process.env.LOCALAPPDATA || homedir(), 'Yingluo Agent', 'data')
  if (dir !== ':memory:') mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(dir === ':memory:' ? dir : path.join(dir, 'context.sqlite'))
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS records (
      chat TEXT NOT NULL, project TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY(chat,project,kind,id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS expenses (day TEXT PRIMARY KEY, cost REAL NOT NULL);
  `)
  const insert = db.prepare('INSERT OR IGNORE INTO records VALUES(?,?,?,?,?)')
  const read = db.prepare('SELECT body FROM records WHERE chat=? AND project=? AND kind=? AND id=?')
  const exists = db.prepare('SELECT 1 FROM records WHERE chat=? AND project=? AND kind=? AND id=?')
  const hints = db.prepare("SELECT body FROM records WHERE chat=? AND project=? AND kind='hint'")
  const clear = db.prepare('DELETE FROM records WHERE chat=?')
  const balance = db.prepare('SELECT cost FROM expenses WHERE day=?')
  const add = db.prepare(
    'INSERT INTO expenses VALUES(?,?) ON CONFLICT(day) DO UPDATE SET cost=cost+excluded.cost',
  )
  const day = () => new Date().toLocaleDateString('sv-SE')
  return {
    daily: () => balance.get(day())?.cost ?? 0,
    charge: (cost) => {
      if (cost > 0) add.run(day(), cost)
    },
    forget(chat) {
      if (isId(chat)) clear.run(chat)
    },
    close: () => db.close(),
    bind(chat, project) {
      if (!isId(chat)) throw Error('对话标识无效。')
      const scope = [chat, digest(project?.root || '')]
      function get(kind, id) {
        if (typeof id !== 'string') return
        const row = read.get(...scope, kind, id)
        if (row) return JSON.parse(row.body)
      }
      function put(kind, id, body) {
        insert.run(...scope, kind, id, JSON.stringify(body))
      }
      function picture(image) {
        if (typeof image !== 'string' || image.length > 9000000) throw Error('无效图片。')
        const hash = digest(image)
        if (!exists.get(...scope, 'picture', hash)) put('picture', hash, image)
        return hash
      }
      function save(m) {
        if (!isId(m.id) || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string')
          throw Error('历史消息无效。')
        const files = (m.files ?? []).map((f) =>
          f.image
            ? { name: String(f.name), picture: picture(f.image) }
            : { name: String(f.name), text: String(f.text ?? '') },
        )
        put('message', m.id, { role: m.role, content: m.content, files })
      }
      return {
        missing(ids, kind = 'message') {
          if (!Array.isArray(ids) || !ids.every(isId)) throw Error('无效的消息引用。')
          return ids.filter((id) => !exists.get(...scope, kind, id))
        },
        save,
        resolve(m) {
          if ('content' in m) save(m)
          // Do not load messages covered by an earlier checkpoint until a
          // history lookup explicitly requests them.
          let prior
          const data = () => {
            prior ??= get('message', m.id)
            if (!prior) throw Error('历史消息索引已过期，请重试。')
            return prior
          }
          return {
            id: m.id,
            turn: m.turn,
            get role() {
              return data().role
            },
            get content() {
              return data().content
            },
            get files() {
              return data().files
            },
          }
        },
        record(step, output, imported = false) {
          const { id, name, label, state, code, plan, added, removed } = step
          if (!isId(id) || typeof name !== 'string' || typeof label !== 'string')
            throw Error('操作记录无效。')
          const details = { id, name, label, state, code, plan, added, removed, imported }
          const result = Array.isArray(output) ? { picture: picture(output[0].image_url) } : { output }
          put('step', id, { ...details, ...result })
          put('hint', id, { ...details, output: typeof output === 'string' ? output.slice(-240) : undefined })
        },
        hints: () => hints.all(...scope).map((row) => JSON.parse(row.body)),
        readStep: (id) => get('step', id),
        readPicture: (id) => get('picture', id),
      }
    },
  }
}
