import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import ignore from 'ignore'
import { createTwoFilesPatch } from 'diff'

const MAX_TEXT = 1_048_576
const MAX_PICTURE = 6 * 1024 * 1024
const skipped = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.venv',
  'venv',
  'dist',
  'build',
  '.next',
  '.cache',
  '__pycache__',
  '.pytest_cache',
  '.idea',
  '.gradle',
  'target',
  'coverage',
  '.playwright',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.codex',
  '.claude',
  '.azure',
  '.yingluo',
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.docker',
  '.yarnrc',
  '.yarnrc.yml',
])
const sensitive =
  /^(?:\.env(?:\.|$)|\.yingluo-|(?:api[-_]?keys?|credentials?|secrets?|passwords?|tokens?|auth|id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:[._-]|$))|\.(?:pem|key|crt|p12|pfx|kdbx|jks|keystore|ovpn|der)$/i
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const keyPattern =
  /(?:\bsk-[a-zA-Z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{25,}|AKIA[A-Z0-9]{16})/
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const member = (root, candidate) => {
  const rel = path.relative(root, candidate)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
const unsafeName = (part) =>
  !part ||
  skipped.has(part.toLowerCase()) ||
  sensitive.test(part) ||
  reserved.test(part) ||
  /[<>:"|?*\x00-\x1f]|[. ]$|~\d/.test(part)

export function cleanPath(input, allowRoot = false) {
  if (typeof input !== 'string' || input.length > 1400 || /^[\\/]|^[a-z]:/i.test(input))
    throw Error('请使用项目内的相对路径。')
  const parts = input
    .replaceAll('\\', '/')
    .split('/')
    .filter((p) => p && p !== '.')
  if (!parts.length && !allowRoot) throw Error('文件路径不能为空。')
  if (parts.some(unsafeName)) throw Error('受保护的文件、父级目录或不允许的路径。')
  return parts.join('/')
}

export function imageType(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpeg'
  if (['GIF89a', 'GIF87a'].includes(buffer.subarray(0, 6).toString())) return 'gif'
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP')
    return 'webp'
}

function readUtf8(data) {
  if (data.includes(0)) throw Error('二进制文件或非 UTF-8 文本，无法读取。')
  let text
  try {
    text = utf8.decode(data)
  } catch {
    throw Error('文件不是 UTF-8 文本。')
  }
  if (keyPattern.test(text)) throw Error('内容疑似包含凭据，已跳过。')
  return text
}

async function tryStat(file) {
  try {
    return await fs.lstat(file)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}

export async function openProject(input) {
  if (
    typeof input !== 'string' ||
    !path.isAbsolute(input) ||
    /^[/\\]{2}/.test(input) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(input))
  )
    throw Error('请输入本机项目文件夹的绝对路径。')
  const root = await fs.realpath(input)
  if (
    !path.relative(path.parse(root).root, root) ||
    !path.relative(os.homedir(), root) ||
    root
      .split(path.sep)
      .some((p) =>
        ['.ssh', '.gnupg', '.aws', '.codex', '.claude', '.git', '.kube'].includes(p.toLowerCase()),
      ) ||
    [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].some(
      (p) => p && member(p, root),
    )
  )
    throw Error('请选择具体项目，不能直接打开磁盘、用户主目录或受保护的系统目录。')
  const stat = await fs.lstat(root)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('请选择有效的文件夹。')
  await fs.access(root)
  let branch
  try {
    const git = path.join(root, '.git'),
      head = path.join(git, 'HEAD')
    if (
      (await fs.lstat(git)).isDirectory() &&
      (await fs.lstat(head)).isFile() &&
      (await fs.stat(head)).size < 1024
    ) {
      branch = (await fs.readFile(head, 'utf8')).trim().replace(/^ref: refs\/heads\//, '')
      if (/^[a-f0-9]{40,64}$/i.test(branch)) branch = branch.slice(0, 8)
    }
  } catch {}
  return { id: randomUUID(), name: path.basename(root), root, branch, dev: stat.dev, ino: stat.ino }
}

// Recheck the root and each path component for every operation, including after a review.
export async function resolveEntry(project, rel, { allowRoot = false, missing = false, mkdir = false } = {}) {
  const name = cleanPath(rel, allowRoot)
  const root = project.root
  let current = root,
    stat = await fs.lstat(root)
  if (stat.isSymbolicLink() || stat.dev !== project.dev || stat.ino !== project.ino || !stat.isDirectory())
    throw Error('项目文件夹已变化，请重新打开。')
  const parts = name ? name.split('/') : []
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part)
    if (!member(root, current)) throw Error('路径越出项目。')
    stat = await tryStat(current)
    if (!stat && i < parts.length - 1 && mkdir) {
      await fs.mkdir(current)
      stat = await fs.lstat(current)
    }
    if (!stat) {
      if (missing) return { file: path.join(root, name), name }
      throw Error('未找到项目中的路径：' + name)
    }
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1)))
      throw Error('禁止访问符号链接、联接点、硬链接或特殊文件。')
    if (i < parts.length - 1 && !stat.isDirectory()) throw Error('路径中包含非目录。')
    const real = await fs.realpath(current)
    if (!member(root, real) || path.relative(real, current) !== '') throw Error('禁止重定向的项目路径。')
  }
  return { file: current, stat, name }
}

async function readLimited(file, limit) {
  const handle = await fs.open(file, 'r')
  try {
    const s = await handle.stat()
    if (!s.isFile() || s.nlink > 1 || s.size > limit) throw Error('文件类型或大小不受支持。')
    const buffer = Buffer.alloc(s.size)
    let pos = 0
    while (pos < s.size) {
      const { bytesRead } = await handle.read(buffer, pos, s.size - pos, pos)
      if (!bytesRead) throw Error('读取期间文件有变化。')
      pos += bytesRead
    }
    return buffer
  } finally {
    await handle.close()
  }
}

export async function readEntry(project, rel, allowImage = false) {
  const { file, name, stat } = await resolveEntry(project, rel)
  if (!stat.isFile()) throw Error('这是一个文件夹，请先列出文件。')
  if (stat.size > (allowImage ? MAX_PICTURE : MAX_TEXT))
    throw Error('文件过大。文本上限 1 MiB，图片上限 6 MiB。')
  const data = await readLimited(file, allowImage ? MAX_PICTURE : MAX_TEXT)
  const type = imageType(data)
  if (type && allowImage)
    return { name, size: data.length, image: 'data:image/' + type + ';base64,' + data.toString('base64') }
  if (data.length > MAX_TEXT) throw Error('文本文件上限 1 MiB。')
  return { name, size: data.length, text: readUtf8(data) }
}

async function ignoreAt(dir, relative) {
  const file = path.join(dir, '.gitignore')
  try {
    const s = await fs.lstat(file)
    if (s.isFile() && s.nlink === 1 && s.size < 128 * 1024) {
      return {
        prefix: relative ? relative + '/' : '',
        rules: ignore().add((await readLimited(file, 128 * 1024)).toString()),
      }
    }
  } catch {}
}

// Breadth-first, capped scans; large generated trees and ignored files never enter a model request.
export async function scan(
  project,
  { dir = '', recursive = false, query = '', content = false, limit = 400, signal } = {},
) {
  const start = await resolveEntry(project, dir, { allowRoot: true })
  if (!start.stat.isDirectory()) throw Error('需要指定文件夹。')
  const needle = String(query).toLowerCase()
  if (content && !needle) throw Error('搜索内容不能为空。')
  const parents = []
  let prefix = ''
  for (const part of start.name.split('/').filter(Boolean)) {
    const parent = await ignoreAt(path.join(project.root, prefix), prefix)
    if (parent) parents.push(parent)
    prefix += (prefix ? '/' : '') + part
    if (parents.some((f) => f.rules.ignores(prefix.slice(f.prefix.length) + '/')))
      return { items: [], truncated: false }
  }
  const queue = [{ name: start.name, rules: parents }],
    items = []
  let examined = 0,
    bytes = 0,
    truncated = false
  outer: while (queue.length) {
    signal?.throwIfAborted()
    const { name, rules } = queue.shift()
    const { file } = await resolveEntry(project, name, { allowRoot: true })
    const own = await ignoreAt(file, name)
    const filters = own ? [...rules, own] : rules
    const entries = []
    for await (const e of await fs.opendir(file)) {
      if (unsafeName(e.name) || e.isSymbolicLink() || (!e.isFile() && !e.isDirectory())) continue
      if (entries.length >= 6000) {
        truncated = true
        break
      }
      entries.push(e)
    }
    entries.sort(
      (a, b) =>
        Number(b.isDirectory()) - Number(a.isDirectory()) ||
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
    )
    for (const e of entries) {
      if (++examined > 12000 || items.length >= limit || bytes > 24 * 1024 * 1024) {
        truncated = true
        break outer
      }
      signal?.throwIfAborted()
      const target = (name ? name + '/' : '') + e.name
      const folder = e.isDirectory()
      const check = target + (folder ? '/' : '')
      if (filters.some((f) => f.rules.ignores(check.slice(f.prefix.length)))) continue
      if (folder && recursive) queue.push({ name: target, rules: filters })
      if (!content) {
        if (needle && !target.toLowerCase().includes(needle)) continue
        items.push({ path: target, folder })
      } else if (
        !folder &&
        !/\.(png|jpe?g|webp|gif|ico|pdf|zip|mp[34]|woff2?|dll|exe|ttf|wasm|pyc)$/i.test(target)
      ) {
        let data
        try {
          data = await readEntry(project, target)
        } catch {
          continue
        }
        bytes += data.size
        const lines = data.text.split(/\r?\n/)
        for (let n = 0; n < lines.length; n++) {
          const col = lines[n].toLowerCase().indexOf(needle)
          if (col < 0) continue
          items.push({ path: target, line: n + 1, text: lines[n].slice(Math.max(0, col - 100), col + 250) })
          if (items.length >= limit) {
            truncated = true
            break outer
          }
        }
      }
    }
  }
  return { items, truncated }
}

function withStyle(text, old) {
  const newline = old?.includes('\r\n') ? '\r\n' : '\n'
  const clean = text.replace(/\r?\n/g, newline)
  if (!old) return text
  return (old.startsWith('\ufeff') ? '\ufeff' : '') + clean.replace(/^\ufeff/, '')
}

export async function propose(project, kind, args, observed) {
  const { stat, name } = await resolveEntry(project, args.path, { missing: true })
  const before = stat ? (await readEntry(project, name)).text : null
  if (before !== null && observed.get(name) !== before)
    throw Error('请先用 read_file 读取此文件的最新内容，再修改。')
  if (before === null && typeof observed.get(name) === 'string') throw Error('文件已从磁盘移除，取消写入。')
  if (before === null && kind !== 'write_file') throw Error('文件不存在。')
  let after = null
  if (kind === 'write_file') {
    if (typeof args.content !== 'string') throw Error('需要提供完整的 content。')
    after = withStyle(args.content, before)
  } else if (kind === 'edit_file') {
    if (!args.old_text || typeof args.old_text !== 'string' || typeof args.new_text !== 'string')
      throw Error('请提供精确的原文和替换文本。')
    const old = args.old_text.replace(/\r\n/g, '\n')
    const text = before.replace(/\r\n/g, '\n')
    const i = text.indexOf(old)
    if (i < 0) throw Error('未找到目标文本，请重新读取文件。')
    if (text.indexOf(old, i + 1) >= 0 && args.replace_all !== true)
      throw Error('原文出现多次，请补充上下文或显式使用 replace_all。')
    const replacement = args.new_text.replace(/\r\n/g, '\n')
    after = withStyle(
      args.replace_all === true
        ? text.split(old).join(replacement)
        : text.slice(0, i) + replacement + text.slice(i + old.length),
      before,
    )
  } else if (kind !== 'delete_file') throw Error('不支持的文件操作。')
  if (after === before) throw Error('文件内容没有变化。')
  if (
    after !== null &&
    (Buffer.byteLength(after) > MAX_TEXT || after.includes('\0') || keyPattern.test(after))
  )
    throw Error('拒绝写入超过 1 MiB 的文本、二进制或疑似凭据。')
  const patch = createTwoFilesPatch('a/' + name, 'b/' + name, before ?? '', after ?? '', '', '', {
    context: 3,
    timeout: 900,
    maxEditLength: 15000,
  })
  if (!patch) throw Error('差异太大，请拆分为较小的编辑。')
  const diff = patch.split('\n').slice(3).join('\n')
  return {
    name,
    before,
    after,
    mode: stat?.mode,
    diff,
    added: diff.match(/^\+/gm)?.length ?? 0,
    removed: diff.match(/^-/gm)?.length ?? 0,
  }
}

const locks = new Set()
export async function commit(project, change) {
  const { name, before, after } = change
  const lock = path.join(project.root, name).toLowerCase()
  if (locks.has(lock)) throw Error('文件正在修改，请稍后重试。')
  locks.add(lock)
  let temp
  try {
    const { file, stat } = await resolveEntry(project, name, { missing: true, mkdir: before === null })
    if ((stat ? (await readEntry(project, name)).text : null) !== before)
      throw Error('文件已被其他操作更改，为保留你的修改，本次操作已取消。')
    if (after === null) await fs.unlink(file)
    else if (before === null) await fs.writeFile(file, after, { flag: 'wx', mode: change.mode })
    else {
      temp = path.join(path.dirname(file), '.yingluo-' + randomUUID() + '.tmp')
      await fs.writeFile(temp, after, { flag: 'wx', mode: stat.mode })
      if ((await readEntry(project, name)).text !== before) throw Error('文件已变化，请重新读取。')
      await fs.rename(temp, file)
      temp = undefined
    }
  } finally {
    if (temp) await fs.unlink(temp).catch(() => {})
    locks.delete(lock)
  }
}

export class UndoLog {
  #changes = new Map()
  #bytes = 0
  add(project, change) {
    const id = randomUUID(),
      size = ((change.before?.length ?? 0) + (change.after?.length ?? 0)) * 2
    this.#changes.set(id, { root: project.root, change, size })
    this.#bytes += size
    while (this.#changes.size > 200 || this.#bytes > 32 * 1024 * 1024)
      this.forget(this.#changes.keys().next().value)
    return id
  }
  forget(id) {
    this.#bytes -= this.#changes.get(id)?.size ?? 0
    this.#changes.delete(id)
  }
  async undo(project, id) {
    const entry = this.#changes.get(id)
    if (!entry || entry.root !== project.root) throw Error('撤销记录已过期或不属于该项目。')
    const { change } = entry
    await commit(project, { ...change, before: change.after, after: change.before })
    this.forget(id)
  }
}
