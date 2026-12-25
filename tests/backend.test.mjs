import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { openProject, readEntry, scan, commit, propose, UndoLog, cleanPath } from '../server/workspace.mjs'
import { createAPI } from '../server/api.mjs'
import { Reviews, runAgent, toolsFor } from '../server/agent.mjs'
import { runCommand } from '../server/native.mjs'
import { createModel, conversation, scrub, TurnCache } from '../server/model.mjs'

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yingluo-test-'))
  const dir = path.join(temp, '样例 项目')
  await fs.mkdir(dir)
  t.after(async () => {
    if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith('yingluo-test-'))
      await fs.rm(temp, { recursive: true, force: true })
  })
  return { temp, dir, p: await openProject(dir) }
}
async function serve(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return 'http://127.0.0.1:' + server.address().port
}
test('workspace rejects absolute paths, traversal, aliases, sensitive files, junctions and hardlinks', async (t) => {
  const { temp, dir, p } = await fixture(t)
  for (const name of [
    '../x',
    'src/../../foo',
    'C:foo',
    'C:/foo',
    '/etc/passwd',
    '..\\escape',
    'file.txt:stream',
    '\\\\server\\share',
    'x./secret',
    'NUL.txt',
    '.git/HEAD',
    'apikey.TXT',
    '.env.local',
    '.ssh/config',
    'x/APIKEY~1.txt',
    'a/secret.pem',
  ])
    assert.throws(() => cleanPath(name), name)
  await assert.rejects(openProject(path.parse(dir).root))
  await assert.rejects(openProject(os.homedir()))
  await fs.mkdir(path.join(temp, 'other'))
  const secret = path.join(temp, 'other', 'outside.txt')
  await fs.writeFile(secret, 'secret')
  await fs.symlink(
    path.join(temp, 'other'),
    path.join(dir, 'link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  await fs.link(secret, path.join(dir, 'ref.txt'))
  for (const entry of ['link/outside.txt', 'ref.txt']) {
    await assert.rejects(readEntry(p, entry))
    await assert.rejects(propose(p, 'write_file', { path: entry, content: 'bad' }, new Map()))
  }
  await assert.rejects(propose(p, 'write_file', { path: 'link/new.md', content: 'bad' }, new Map()))
  assert.equal(await fs.readFile(secret, 'utf8'), 'secret')
})
test('recursive listing and code search skip ignored entries and common credentials', async (t) => {
  const { dir, p } = await fixture(t)
  await fs.mkdir(path.join(dir, 'src'))
  const files = {
    '.gitignore': 'skip/*\nprivate.txt',
    'apikey.txt': 'needle',
    '.env': 'needle',
    'private.txt': 'needle',
    'src/demo.ts': '// one\nconst title = "Needle"',
    'src/.gitignore': 'other.ts',
    'src/other.ts': 'needle',
    'token-in-content.txt': 'sk-' + 'a'.repeat(34),
  }
  for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(dir, file), text)
  await assert.rejects(readEntry(p, 'token-in-content.txt'))
  const list = await scan(p, { recursive: true })
  assert(list.items.some((i) => i.path === 'src/demo.ts'))
  assert(!list.items.some((i) => ['.env', 'apikey.txt', 'private.txt', 'src/other.ts'].includes(i.path)))
  const result = await scan(p, { recursive: true, content: true, query: 'needle' })
  assert.deepEqual(result.items, [
    { path: 'src/demo.ts', line: 2, text: files['src/demo.ts'].split('\n')[1] },
  ])
  await fs.writeFile(path.join(dir, '.gitignore'), 'src/demo.ts\n')
  assert(!(await scan(p, { dir: 'src' })).items.some((item) => item.path === 'src/demo.ts'))
})
test('tool history is scoped, forgettable, and excludes reasoning and image payloads', () => {
  const cache = new TurnCache()
  const events = [
    { type: 'reasoning', content: 'private' },
    { type: 'function_call', call_id: 'one' },
    { type: 'function_call_output', call_id: 'one', output: 'result' },
  ]
  const turn = cache.save('project-A/flash', events)
  assert(turn)
  assert.deepEqual(cache.lookup('project-A/flash', turn), events.slice(1))
  assert.equal(cache.lookup('project-B/flash', turn), undefined)
  assert.equal(
    cache.save('project-A/flash', [...events, { type: 'function_call_output', output: [] }]),
    undefined,
  )
  const history = [
    { role: 'assistant', content: 'reply', turn },
    { role: 'user', content: 'later' },
  ]
  const recall = (id) => cache.lookup('project-A/flash', id)
  assert.deepEqual(conversation(history, true, true, recall), [...events.slice(1), history[1]])
  cache.forget(turn)
  assert.deepEqual(conversation(history, true, true, recall), [
    { role: 'assistant', content: 'reply' },
    history[1],
  ])
})
test('precise edits, BOM/CRLF, no clobber on conflict, create/delete and guarded undo', async (t) => {
  const { dir, p } = await fixture(t)
  const owner = new Map(),
    journal = new UndoLog()
  const input = '\ufefffirst\r\nhello\r\nhello\r\n'
  const file = path.join(dir, 'demo.md')
  await fs.writeFile(file, input)
  const args = { path: 'demo.md', old_text: 'hello', new_text: 'updated' }
  await assert.rejects(propose(p, 'edit_file', args, owner), /read_file/)
  owner.set('demo.md', (await readEntry(p, 'demo.md')).text)
  await assert.rejects(propose(p, 'edit_file', args, owner), /多次/)
  const change = await propose(p, 'edit_file', { ...args, replace_all: true }, owner)
  assert.equal(change.added, 2)
  assert.equal(change.removed, 2)
  assert.equal(change.after, input.replaceAll('hello', 'updated'))
  await fs.writeFile(file, 'manually edited')
  await assert.rejects(commit(p, change), /其他操作/)
  assert.equal(await fs.readFile(file, 'utf8'), 'manually edited')
  await fs.writeFile(file, input)
  await commit(p, change)
  const id = journal.add(p, change)
  await fs.writeFile(file, 'outside')
  await assert.rejects(journal.undo(p, id))
  await fs.writeFile(file, change.after)
  await journal.undo(p, id)
  assert.equal(await fs.readFile(file, 'utf8'), input)
  await assert.rejects(journal.undo(p, id))
  const add = await propose(p, 'write_file', { path: '子目录/a.js', content: 'abc' }, owner)
  await commit(p, add)
  assert.equal((await readEntry(p, '子目录/a.js')).text, 'abc')
  await journal.undo(p, journal.add(p, add))
  await assert.rejects(readEntry(p, '子目录/a.js'))
  const del = await propose(p, 'delete_file', { path: 'demo.md' }, owner)
  await commit(p, del)
  await assert.rejects(fs.access(file))
  await journal.undo(p, journal.add(p, del))
  assert.equal(await fs.readFile(file, 'utf8'), input)
})
test('read-only tool allowlist and single-use approvals; abort clears pending review', async (t) => {
  const { p } = await fixture(t)
  assert(
    !toolsFor('read', true).some((t) =>
      ['edit_file', 'write_file', 'run_command', 'delete_file'].includes(t.name),
    ),
  )
  assert(!toolsFor('ask', false).some((t) => t.name === 'view_image'))
  const reviews = new Reviews(),
    abort = new AbortController()
  const decision = reviews.wait('x', abort.signal)
  reviews.answer('x', false)
  assert.equal(await decision, false)
  assert.throws(() => reviews.answer('x', true))
  const missing = reviews.wait('y', abort.signal)
  abort.abort()
  await assert.rejects(missing)
  assert.equal(reviews.pending.size, 0)
  for (const permission of ['ask', 'read', 'auto']) {
    let round = 0
    const events = []
    const modelFactory = () => ({
      vision: false,
      redact: String,
      result: () => {},
      step: async () => ({
        calls: round++
          ? []
          : [{ name: 'write_file', id: 'a', args: JSON.stringify({ path: 'new.txt', content: 'new' }) }],
      }),
    })
    await runAgent({
      project: p,
      config: {},
      messages: [],
      permission,
      signal: new AbortController().signal,
      reviews,
      undo: new UndoLog(),
      modelFactory,
      emit: (e) => {
        if (e.type === 'step') events.push(e.step)
        if (e.step?.state === 'waiting') reviews.answer(e.step.id, false)
      },
    })
    assert.equal(events.at(-1).state, { ask: 'denied', read: 'failed', auto: 'done' }[permission])
    if (permission !== 'auto') await assert.rejects(readEntry(p, 'new.txt'))
  }
})
test('10,000 tool rounds and one tool-free summary, capped even for a higher request', async (t) => {
  const { p } = await fixture(t)
  let count = 0,
    summaries = 0,
    results = 0
  const plan = {
    name: 'update_plan',
    id: 'a',
    args: JSON.stringify({ steps: [{ text: 'ok', status: 'completed' }] }),
  }
  await runAgent({
    project: p,
    config: { rounds: 10001 },
    permission: 'read',
    messages: [],
    signal: new AbortController().signal,
    emit: () => {},
    modelFactory: () => ({
      redact: String,
      result: () => {
        results++
      },
      async step(tools) {
        if (!tools.length) {
          summaries++
          return { calls: [] }
        }
        count++
        return { calls: [plan] }
      },
    }),
  })
  assert.equal(count, 10000)
  assert.equal(results, 10000)
  assert.equal(summaries, 1)
})
test('automatic mode distinguishes literal diagnostics, arbitrary commands and execution hooks', async (t) => {
  const { p } = await fixture(t)
  const reviews = new Reviews()
  for (const [name, args, expected] of [
    ['run_command', { command: 'pwd' }, 'done'],
    ['run_command', { command: 'pwd; pwd' }, 'denied'],
    ['write_file', { path: 'package.json', content: '{}' }, 'denied'],
    ['write_file', { path: '.vscode/tasks.json', content: '{}' }, 'denied'],
  ]) {
    let called = false,
      last
    await runAgent({
      project: p,
      config: {},
      messages: [],
      signal: new AbortController().signal,
      permission: 'auto',
      reviews,
      undo: new UndoLog(),
      modelFactory: () => ({
        redact: String,
        result: () => {},
        async step() {
          if (called) return { calls: [] }
          called = true
          return { calls: [{ name, args: JSON.stringify(args), id: 'a' }] }
        },
      }),
      emit: (e) => {
        if (e.step) last = e.step
        if (e.step?.state === 'waiting') reviews.answer(e.step.id, false)
      },
    })
    assert.equal(last.state, expected, last.output)
  }
})
test('command runs in selected cwd, detects exit code, strips credentials, supports cancellation', async (t) => {
  const { p, dir } = await fixture(t)
  await fs.mkdir(path.join(dir, 'src'))
  process.env.YINGLUO_TEST_SECRET = 'must-not-pass'
  t.after(() => {
    delete process.env.YINGLUO_TEST_SECRET
  })
  const cmd = (text, signal = new AbortController().signal) =>
    runCommand(p, text, 'src', signal, scrub, () => {})
  const result = await cmd(
    'node -e "console.log(require(\'path\').basename(process.cwd()),process.env.YINGLUO_TEST_SECRET);process.exit(7)"',
  )
  assert.equal(result.exitCode, 7)
  assert.match(result.output, /src undefined/)
  assert(!result.output.includes('must-not-pass'))
  await assert.rejects(runCommand(p, 'echo x', '..', new AbortController().signal, scrub, () => {}))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1200)
  try {
    const stopped = await cmd('node -e "setTimeout(()=>console.log(\'late\'),15000)"', controller.signal)
    assert(!stopped.ok)
    assert.match(stopped.output, /已停止/)
    assert(!stopped.output.includes('late'))
  } finally {
    clearTimeout(timer)
  }
  if (process.platform === 'win32') {
    const startup = new AbortController()
    const early = setTimeout(() => startup.abort(), 80)
    try {
      const cancelled = await cmd('Start-Sleep -Milliseconds 500; Set-Content early.txt late', startup.signal)
      assert.match(cancelled.output, /已停止/)
      await assert.rejects(fs.access(path.join(dir, 'src', 'early.txt')))
    } finally {
      clearTimeout(early)
    }
    assert((await cmd('npm --version')).ok)
  }
})
test('local HTTP interface rejects foreign origins, missing tokens and unselected project IDs', async (t) => {
  const api = createAPI({ hasKey: true })
  const url = await serve(t, (req, res) => api(req, res, () => res.writeHead(404).end()))
  const post = (method, session = '', origin = url, body = {}) =>
    fetch(url + '/api/' + method, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-yingluo': 'local', 'x-session': session },
      body: JSON.stringify(body),
    })
  assert.equal((await post('session', '', 'https://example.com')).status, 403)
  assert.equal((await post('list')).status, 403)
  const meta = await (await post('session')).json()
  assert.deepEqual(Object.keys(meta).sort(), ['hasKey', 'session'])
  assert.equal((await post('list', meta.session, url, { project: 'unknown' })).status, 400)
  assert.equal((await post('session', meta.session, 'null')).status, 403)
  const { dir } = await fixture(t)
  const send = (action, body) => post(action, meta.session, url, body)
  const { id: project } = await (await send('open', { path: dir })).json()
  const access = { project, chat: 'one' }
  const run = { ...access, permission: 'full', id: 'run1' }
  assert.equal((await send('run', run)).status, 400)
  const { token } = await (await send('access', { ...access, allow: true })).json()
  assert(token)
  assert.equal((await send('run', { ...run, token, chat: 'two' })).status, 400)
  await send('access', { ...access, allow: false })
  assert.equal((await send('run', { ...run, token })).status, 400)
})
test('long calls retain user input and only complete batches of parallel tool calls', async (t) => {
  let n = 0
  const samples = []
  const endpoint = await serve(t, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { messages } = JSON.parse(body)
    samples.push(messages)
    n++
    const tool_calls = [1, 2].map((i) => ({
      type: 'function',
      id: n + '-' + i,
      function: { name: 'read_file', arguments: '{}' },
    }))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', tool_calls } }] }))
  })
  const model = await createModel(
    {
      mode: 'api',
      endpoint,
      model: 'test',
      system: 'custom',
      stream: false,
      context: { windowK: 64, summaryModel: 'local' },
    },
    [{ role: 'user', content: 'go' }],
  )
  for (let i = 0; i < 4; i++) {
    const result = await model.step([], new AbortController().signal, () => {})
    for (const call of result.calls) model.result(call, call.id + ' ' + 'x'.repeat(75000))
  }
  const last = samples.at(-1)
  assert.match(last[1].content, /历史摘要/)
  const active = last.filter((_, i) => i !== 1)
  assert.deepEqual(active.slice(0, 2), [
    { role: 'system', content: 'custom' },
    { role: 'user', content: 'go' },
  ])
  assert.equal(active.length, 8)
  for (const [i, num] of [
    [2, 2],
    [5, 3],
  ]) {
    const ids = active[i].tool_calls.map((c) => c.id)
    assert.deepEqual(ids, [num + '-1', num + '-2'])
    assert.deepEqual(
      active.slice(i + 1, i + 3).map((m) => m.tool_call_id),
      ids,
    )
  }
})
test('custom chat provider never receives file credentials or a default system prompt', async (t) => {
  const received = []
  const endpoint = await serve(t, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    received.push([req.headers.authorization, JSON.parse(raw)])
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }))
  })
  for (const system of ['', ' \n ', ' exact\ntext ']) {
    const model = await createModel(
      { mode: 'api', endpoint, model: 'sample', system, stream: false, deepKey: 'private' },
      [{ role: 'user', content: 'hello' }],
    )
    await model.step([], new AbortController().signal, () => {})
    const [auth, body] = received.at(-1)
    assert.equal(auth, undefined)
    assert.deepEqual(body.messages, [
      ...(system.trim() ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: 'hello' },
    ])
  }
  assert.throws(() => conversation([{ role: 'system', content: 'not allowed' }], true, true))
  assert.throws(() =>
    conversation(
      [{ role: 'user', content: '', files: [{ image: 'data:text/plain;base64,aA==' }] }],
      true,
      true,
    ),
  )
})
