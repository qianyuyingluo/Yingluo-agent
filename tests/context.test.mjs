import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createModel } from '../server/model.mjs'
import { createAPI } from '../server/api.mjs'
import { openProject, UndoLog } from '../server/workspace.mjs'
import { openArchive } from '../server/archive.mjs'
import { TaskMemory } from '../server/evidence.mjs'
import { runAgent, Reviews } from '../server/agent.mjs'
import { modelWindow, policy, usagePrice } from '../shared/context.mjs'
import { tokens, clip, Ledger } from '../server/tokens.mjs'

async function service(t, fn) {
  const calls = []
  const http = createServer(async (req, res) => {
    let text = ''
    for await (const b of req) text += b
    const body = JSON.parse(text)
    const api = req.url.endsWith('/responses')
    const input = api ? body.input : body.messages
    const item = { body, api, input, auth: req.headers.authorization }
    calls.push(item)
    const result = fn(item, calls)
    res.writeHead(result.status || 200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result))
  })
  await new Promise((r) => http.listen(0, '127.0.0.1', r))
  t.after(() => {
    http.closeAllConnections()
    http.close()
  })
  return { endpoint: 'http://127.0.0.1:' + http.address().port + '/v1', calls }
}
async function temp(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'yingluo-managed-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
function response(api, text, tools = [], usage) {
  return api
    ? {
        output: [
          ...(text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] : []),
          ...tools.map(([name, args]) => ({
            type: 'function_call',
            name,
            arguments: JSON.stringify(args),
            call_id: randomUUID(),
          })),
        ],
        usage,
      }
    : {
        choices: [
          {
            message: {
              role: 'assistant',
              content: text,
              tool_calls: tools.map(([name, args]) => ({
                id: randomUUID(),
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
            },
          },
        ],
        usage,
      }
}
const signal = () => new AbortController().signal
const msg = (role, content) => ({ role, id: randomUUID(), content })
const ask = (content = '帮我核对最新版本') => msg('user', content)
const reply = (content) => msg('assistant', content)
const long = '早期日志，检查代码和真实安装状态。'.repeat(800)
const base = {
  mode: 'api',
  model: 'test',
  stream: false,
  context: { windowK: 8, threshold: 75, summaryK: 1 },
}
const isSummary = ({ input }) => input[0]?.content?.startsWith?.('请把下列历史记录')

test('independent windows, decimal presets, tokenizer and prices', () => {
  assert.deepEqual(modelWindow({ maxK: 258, windowK: 64 }, 475), { max: 258, base: 64, windowK: 258 })
  assert.equal(modelWindow({ maxK: 1200 }, 1101).windowK, 1101)
  assert.equal(modelWindow().windowK, 32)
  assert.equal(policy({ threshold: 999, summaryK: -1 }).threshold, 95)
  assert.equal(policy().summaryK, 32)
  assert.equal(usagePrice({ input: 4, cached: 1, output: 10 }, 1e6, 5e5, 1e5), 3.5)
  assert.equal(usagePrice({}, 10, 0, 0), undefined)
  assert(tokens(clip('早期' + long + '最终结果', 64)) <= 64)
  assert.doesNotThrow(() => tokens('<|endoftext|>'))
})
for (const api of [false, true]) {
  const name = api ? 'Responses' : 'Chat'
  test(
    name + ' compresses overlong history once, bills both requests, leaves raw messages unchanged',
    async (t) => {
      const server = await service(t, (item) =>
        response(item.api, isSummary(item) ? '保留原始目标，测试已通过。' : '继续核对。', [], {
          prompt_tokens: 321,
          completion_tokens: 15,
          prompt_tokens_details: { cached_tokens: 120 },
        }),
      )
      const config = {
        ...base,
        endpoint: server.endpoint + (api ? '/responses' : ''),
        prices: { input: 1, output: 2, cached: 0.1 },
      }
      const events = []
      const messages = [ask('只改动画'), reply(long), ask('现在不要再安装')]
      const model = await createModel(config, messages, null, null, { emit: (e) => events.push(e) })
      const result = await model.step([], signal(), () => {})
      assert.equal(result.calls.length, 0)
      assert.equal(server.calls.length, 2)
      const [summarize, main] = server.calls
      assert(isSummary(summarize))
      assert.equal(api ? summarize.body.max_output_tokens : summarize.body.max_tokens, 1000)
      assert(!main.input.some((m) => m.role === 'system'))
      assert.equal(main.body.instructions, undefined)
      assert.equal(main.input.at(-1).content, '现在不要再安装')
      assert.match(JSON.stringify(main.input), /只改动画/)
      assert.match(JSON.stringify(main.input), /保留原始目标/)
      assert(!JSON.stringify(main.input).includes('早期日志'))
      const checkpoint = events.find((e) => e.type === 'compacted').checkpoint
      assert(checkpoint.after < checkpoint.before)
      assert.equal(checkpoint.source, 'model')
      assert.equal(checkpoint.through, messages[1].id)
      assert.equal(messages[1].content, long)
      const usage = events.filter((e) => e.type === 'usage').at(-1).usage
      assert.equal(usage.input, 642)
      assert.equal(usage.requests, 2)
      assert(usage.cost > 0)
      assert.equal(usage.cached, 240)
      const stats = events.filter((e) => e.type === 'window').at(-1).stats
      assert.equal(stats.inputUsed, 321)
      assert.equal(stats.used, 321 + tokens('继续核对。'))
      const next = await createModel(config, [...messages, reply('收到'), ask('进度？')], null, null, {
        checkpoint,
      })
      await next.step([], signal(), () => {})
      assert.equal(server.calls.length, 3)
      assert.match(JSON.stringify(server.calls.at(-1).input), /保留原始目标/)
    },
  )
  test(
    name +
      ' retains completed edits and command evidence through many large pictures and real context compaction',
    async (t) => {
      const root = await temp(t)
      const project = await openProject(root)
      const events = []
      const pic = Buffer.alloc(480000, 66)
      Buffer.from('89504e470d0a1a0a', 'hex').copy(pic)
      for (let i = 0; i < 12; i++) {
        pic[10] = i
        await writeFile(path.join(root, i + '.png'), pic)
      }
      const steps = [
        [['write_file', { path: 'panel-motion.js', content: 'export const ok=true' }]],
        [['run_command', { command: 'node -e "console.log(12345)"' }]],
        ...Array.from({ length: 12 }, (_, i) => [['view_image', { path: i + '.png' }]]),
      ]
      let index = 0
      const server = await service(t, (item) => {
        if (isSummary(item)) return response(api, '任务仍在执行，请参考工具记录。')
        return response(
          api,
          index === steps.length ? '完成' : '分析性能日志 '.repeat(205),
          steps[index++] ?? [],
        )
      })
      const archive = openArchive(':memory:')
      t.after(() => archive.close())
      const scoped = archive.bind(randomUUID(), project)
      await runAgent({
        config: {
          ...base,
          endpoint: server.endpoint + (api ? '/responses' : ''),
          rounds: 22,
          context: { ...base.context, images: 2 },
        },
        project,
        permission: 'full',
        undo: new UndoLog(),
        reviews: new Reviews(),
        signal: signal(),
        messages: [ask('检查抽屉动画并核对设备上的版本')],
        emit: (e) => events.push(e),
        session: { archive: scoped },
      })
      assert.equal(await readFile(path.join(root, 'panel-motion.js'), 'utf8'), 'export const ok=true')
      assert.equal(index, 15)
      assert(events.filter((e) => e.type === 'compacted').length >= 2)
      const final = JSON.stringify(server.calls.at(-1).input)
      assert.match(final, /已执行 write_file panel-motion.js/)
      assert.match(final, /退出码 0/)
      assert.match(final, /12345/)
      assert.match(final, /检查抽屉动画/)
      assert.equal((final.match(/data:image/g) ?? []).length, 2)
      for (const r of server.calls) {
        if (isSummary(r)) assert(!JSON.stringify(r.input).includes('data:image'))
        else {
          const ids = r.input.flatMap((x) =>
            x.type === 'function_call' ? [x.call_id] : (x.tool_calls?.map((q) => q.id) ?? []),
          )
          const results = r.input.flatMap((x) =>
            x.type === 'function_call_output' ? [x.call_id] : x.role === 'tool' ? [x.tool_call_id] : [],
          )
          assert.deepEqual(results, ids)
        }
      }
      const terminal = events.filter((e) => e.step?.state === 'done').map((e) => e.step)
      const memory = new TaskMemory({
        archive: scoped,
        refs: terminal.map((s) => ({ id: s.id, undone: s.name === 'write_file' })),
        redact: String,
      })
      assert.match(memory.render(new Set(), 1000), /已撤销 write_file/)
      assert.match(memory.read(terminal[1].id, false), /12345/)
      assert(memory.read(terminal[2].id, true)[0].image_url.length > 400000)
    },
  )
}

test('cross-provider summary is explicit, credential isolated and can fall back locally', async (t) => {
  const alt = await service(t, () => ({ status: 503 }))
  const main = await service(t, () => response(false, '完成'))
  const config = {
    ...base,
    endpoint: main.endpoint,
    key: 'main-key',
    summaryConnection: { ...base, endpoint: alt.endpoint + '/responses', key: 'other-key' },
  }
  const events = []
  const m = await createModel(config, [ask('重要目标'), reply(long), ask()], null, null, {
    emit: (e) => events.push(e),
  })
  await m.step([], signal(), () => {})
  assert.equal(alt.calls[0].auth, 'Bearer other-key')
  assert(!JSON.stringify(alt.calls[0].body).includes('main-key'))
  assert.equal(main.calls[0].auth, 'Bearer main-key')
  assert(!JSON.stringify(main.calls[0].body).includes('other-key'))
  const checkpoint = events.find((e) => e.type === 'compacted').checkpoint
  assert.equal(checkpoint.source, 'local')
  assert(tokens(checkpoint.text) <= 1000)
})
test('manual local compaction does not double-count a long opening message or call an API', async (t) => {
  const events = []
  const server = await service(t, () => response(false, '完成'))
  const config = { ...base, endpoint: server.endpoint, context: { windowK: 258, summaryModel: 'local' } }
  const history = [ask('原始要求 ' + '待验证的项目记录。'.repeat(90) + '用户纠正'), reply('本地验证结束。')]
  const model = await createModel(config, history, null, null, { manual: true, emit: (e) => events.push(e) })
  await model.step([], signal(), () => {})
  const checkpoint = events.find((e) => e.type === 'compacted').checkpoint
  assert.equal(server.calls.length, 0)
  assert(checkpoint.before > checkpoint.after)
  const next = await createModel(config, [...history, ask()], null, null, { checkpoint })
  await next.step([], signal(), () => {})
  const input = JSON.stringify(server.calls[0].input)
  assert.equal(input.split('原始要求').length, 2)
  assert(input.includes('用户纠正'))
})

test('disabled auto, oversized latest input, no price and budget limits block before dispatch', async (t) => {
  const server = await service(t, () => response(false, '不应请求'))
  const config = { ...base, endpoint: server.endpoint }
  for (const [context, messages, prices, expected] of [
    [{ auto: false }, [ask('最早'), reply(long), ask()], undefined, /上下文不足/],
    [{}, [ask(long)], undefined, /超出可用上下文/],
    [{ taskLimit: 10 }, [ask()], undefined, /单价/],
    [{ taskLimit: 0.001 }, [ask()], { input: 5, output: 10 }, /单次任务预算/],
  ]) {
    const model = await createModel({ ...config, context: { ...base.context, ...context }, prices }, messages)
    await assert.rejects(
      model.step([], signal(), () => {}),
      expected,
    )
  }
  assert.equal(server.calls.length, 0)
})
test('one retry on explicit context error only, no silent retry on 429 or arbitrary 400', async (t) => {
  for (const code of [400, 429, 413]) {
    const server = await service(t, (item, calls) =>
      calls.length === 1 ? { status: code, error: 'other' } : response(false, 'ok'),
    )
    const model = await createModel(
      { ...base, endpoint: server.endpoint, context: { ...base.context, summaryModel: 'local' } },
      [ask('目标'), reply(long.slice(0, 950)), ask()],
    )
    const attempt = model.step([], signal(), () => {})
    if (code === 413) await attempt
    else await assert.rejects(attempt, new RegExp(String(code)))
    assert.equal(server.calls.length, code === 413 ? 2 : 1)
  }
})
test('stop repeated tool loops before a fourth call, keep tool-free final response', async (t) => {
  const project = await openProject(await temp(t))
  const e = []
  const server = await service(t, ({ body }) =>
    response(false, body.tools ? '' : '停止', body.tools ? [['list_files', {}]] : []),
  )
  await runAgent({
    config: { ...base, rounds: 10000, endpoint: server.endpoint },
    messages: [ask()],
    project,
    permission: 'read',
    signal: signal(),
    emit: (v) => e.push(v),
  })
  assert.equal(server.calls.length, 5)
  assert.equal(e.filter((v) => v.step?.state === 'done').length, 3)
  assert(e.some((v) => v.type === 'notice'))
})
test('archive survives restart, scopes receipts, deduplicates picture references and erases on forget', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'yingluo-sqlite-'))
  let db = openArchive(directory)
  const id = randomUUID()
  const m = {
    ...ask('hello'),
    files: [
      { name: 'test1', image: 'data:sample' },
      { name: 'test2', image: 'data:sample' },
    ],
  }
  db.bind(id).save(m)
  db.charge(2)
  db.close()
  db = openArchive(directory)
  t.after(async () => {
    db.close()
    await rm(directory, { recursive: true, force: true })
  })
  const archive = db.bind(id)
  assert.equal(db.daily(), 2)
  assert.deepEqual(archive.missing([m.id]), [])
  assert.deepEqual(db.bind(randomUUID()).missing([m.id]), [m.id])
  assert.deepEqual(db.bind(id, { root: 'another' }).missing([m.id]), [m.id])
  const loaded = archive.resolve({ id: m.id })
  assert(!JSON.stringify(loaded).includes('data:sample'))
  assert.equal(loaded.files[0].picture, loaded.files[1].picture)
  assert.equal(archive.readPicture(loaded.files[0].picture), 'data:sample')
  db.forget(id)
  assert.equal(archive.readPicture(loaded.files[0].picture), undefined)
  assert.throws(() => archive.resolve({ id: m.id }).content)
})
test('concurrent estimated costs reserve and release daily allowance', () => {
  let charged = 0,
    reserved = 0
  const bank = {
    charge: (n) => (charged += n),
    daily: () => charged + reserved,
    reserve: (n) => (reserved += n),
  }
  const first = new Ledger({ dailyLimit: 1 }, bank, () => {})
  const second = new Ledger({ dailyLimit: 1 }, bank, () => {})
  const prices = { input: 1, output: 3 }
  first.reserve(prices, 300000, 100000)
  assert.throws(() => second.reserve(prices, 300000, 100000), /每日预算/)
  first.release()
  second.reserve(prices, 300000, 100000)
  second.release()
  assert.equal(reserved, 0)
})

test('the window follows live changes and deduplicates only identical read results', async (t) => {
  const server = await service(t, () => response(false, '', [['read_file', { path: 'x.txt' }]]))
  const control = {},
    events = []
  const model = await createModel({ ...base, endpoint: server.endpoint }, [ask()], undefined, undefined, {
    control,
    emit: (e) => events.push(e),
  })
  for (let i = 0; i < 4; i++) {
    const result = await model.step([], signal(), () => {})
    if (i === 1) control.windowK = 258
    const content = i === 2 ? '文件已改变' : '相同的读取内容 '.repeat(201)
    model.result(result.calls[0], content)
  }
  const last = server.calls.at(-1).input.filter((x) => x.role === 'tool')
  assert.equal(last.length, 3)
  assert.match(last[0].content, /原文保留/)
  assert.equal(last[1].content, '相同的读取内容 '.repeat(201))
  assert.equal(last[2].content, '文件已改变')
  assert.equal(events.filter((e) => e.type === 'window').at(-1).stats.limit, 258000)
})

test('index 100+ MiB of previous attachments over bounded requests, window contains only 2 images, forget erases', async (t) => {
  const serviceApi = createAPI({ hasKey: false, dataDir: ':memory:' })
  const http = createServer((req, res) => serviceApi(req, res, () => res.writeHead(404).end()))
  await new Promise((r) => http.listen(0, '127.0.0.1', r))
  t.after(() => {
    http.closeAllConnections()
    http.close()
    serviceApi.close()
  })
  const url = 'http://127.0.0.1:' + http.address().port
  let session = ''
  const post = async (method, body) => {
    const res = await fetch(url + '/api/' + method, {
      method: 'POST',
      headers: {
        origin: url,
        'content-type': 'application/json',
        'x-yingluo': 'local',
        'x-session': session,
      },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, 200)
    return method === 'run' ? res.text() : res.json()
  }
  session = (await post('session', {})).session
  const chat = randomUUID(),
    history = []
  const mib = 1024 * 1024
  let expected = 0,
    received = 0
  const png = Buffer.alloc(3 * mib, 46)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png)
  for (let i = 0; i < 26; i++) {
    png[10] = i
    const image = 'data:image/png;base64,' + png.toString('base64')
    expected += image.length
    const m = { ...ask('第 ' + i + ' 张'), files: [{ name: i + '.png', image }] }
    const a = reply('结果 ' + i)
    await post('history', { chat, messages: [m, a] })
    history.push({ id: m.id }, { id: a.id })
  }
  assert(expected > 100 * mib)
  const mock = await service(t, (item) => {
    received = JSON.stringify(item.input).length
    return response(false, '完成')
  })
  const data = {
    id: randomUUID(),
    chat,
    indexed: true,
    config: { ...base, endpoint: mock.endpoint, context: { windowK: 32, images: 2 } },
    messages: [...history, ask('最终判断')],
  }
  assert(JSON.stringify(data).length < 5000)
  const log = await post('run', data)
  assert(!log.includes('"type":"error"'), log)
  assert.equal(mock.calls.length, 1)
  const pictures = mock.calls[0].input.filter((m) => Array.isArray(m.content))
  assert.equal(pictures.length, 2)
  assert(pictures[0].content[0].text.includes('24'))
  assert(pictures[1].content[0].text.includes('25'))
  assert(received < 9 * mib)
  await post('forget', { chats: [chat] })
  const check = await post('history', { chat, ids: history.map((m) => m.id) })
  assert.equal(check.missing.length, history.length)
})
