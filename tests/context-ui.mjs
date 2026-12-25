import { chromium } from 'playwright'
import { createServer as createVite } from 'vite'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
process.env.YINGLUO_DATA_DIR = ':memory:'
const calls = []
const mock = createServer(async (req, res) => {
  let raw = ''
  for await (const part of req) raw += part
  const body = JSON.parse(raw)
  calls.push(body)
  const summary = !!body.max_tokens
  const last = body.messages.at(-1)
  const tool = last.content === '测试工具'
  const message = tool
    ? {
        role: 'assistant',
        content: '检查项目。',
        tool_calls: [
          {
            id: 'step1',
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({ path: 'demo.txt', content: 'hello world' }),
            },
          },
        ],
      }
    : {
        role: 'assistant',
        content: summary
          ? '压缩结果，保留编号 A-123。'
          : last.content === '长文本'
            ? '历史材料 '.repeat(1600)
            : last.content.startsWith?.('整理项目')
              ? '已整理项目笔记，验收编号为 **A-123**。下一步需要在设备上检查长对话的滚动表现。'
              : '完成。',
      }
  res.setHeader('content-type', 'application/json')
  res.end(
    JSON.stringify({
      choices: [{ message }],
      usage: {
        prompt_tokens: summary ? 200 : 46000,
        completion_tokens: 15,
        prompt_tokens_details: { cached_tokens: 12000 },
      },
    }),
  )
})
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
const endpoint = 'http://127.0.0.1:' + mock.address().port + '/v1'
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'yingluo-context-ui-'))
let vite, browser, p
const errors = []
const shot = async (name) => {
  if (process.env.SNAPSHOT)
    await p.screenshot({ path: '.playwright/context-' + name + '.png', animations: 'disabled' })
}
try {
  if (!process.env.AGENT_URL) {
    vite = await createVite({ server: { host: '127.0.0.1', port: 5196 } })
    await vite.listen()
  }
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  })
  p = await browser.newPage({ viewport: { width: 1270, height: 820 } })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.addInitScript((endpoint) => {
    if (!localStorage.getItem('yingluo.settings'))
      localStorage.setItem(
        'yingluo.settings',
        JSON.stringify({
          endpoint,
          model: 'mini',
          label: '本机',
          models: [
            { id: 'mini', name: '示例模型', vision: true, prices: { input: 2, cached: 1, output: 8 } },
          ],
          others: [
            {
              label: '备用',
              endpoint: endpoint + '/test',
              model: 'mini',
              models: [{ id: 'mini', windowK: 128, maxK: 258, vision: true }],
            },
          ],
        }),
      )
  }, endpoint)
  const title = (s) => p.getByTitle(s, { exact: true })
  const text = (s) => p.getByText(s, { exact: true })
  const label = (s) => p.getByLabel(s, { exact: true })
  const panel = p.locator('.context-panel')
  const meter = p.locator('.context-meter')
  const ring = async () => {
    await meter.click()
    await panel.waitFor()
  }
  const close = async () => {
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
  }
  const send = async (value) => {
    await label('消息').fill(value)
    await label('消息').press('Enter')
    await p.locator('article.user').last().filter({ hasText: value }).waitFor()
    await title('停止生成').waitFor({ state: 'hidden' })
    assert.equal(await p.locator('article.assistant').last().locator('.danger').count(), 0)
  }
  const value = async () => label('上下文长度（K）').inputValue()
  await p.goto(process.env.AGENT_URL || vite.resolvedUrls.local[0])
  await ring()
  assert.equal(await value(), '32')
  await text('475K').click()
  assert.equal(await value(), '475')
  const bar = label('上下文长度')
  await bar.press('ArrowRight')
  assert.equal(await value(), '476')
  const box = await bar.boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + 5)
  await p.mouse.down()
  await p.mouse.move(box.x + box.width * 0.7, box.y + 8)
  assert.notEqual(await value(), '476')
  await p.mouse.up()
  await label('上下文长度（K）').fill('258')
  await label('上下文长度（K）').press('Enter')
  await shot('empty')
  assert.equal(await value(), '258')
  assert.equal(calls.length, 0)
  await close()
  await p.locator('input[type=file]').setInputFiles({
    name: '项目笔记.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('历史材料 '.repeat(11450) + '编号 A-123'),
  })
  await title('移除附件').waitFor()
  await send('整理项目笔记，保留验收编号和待办事项。')
  await meter.hover()
  await p.locator('.context-tip').waitFor()
  assert.match(await p.locator('.context-tip').innerText(), /18% 已用（剩余 82%）/)
  await shot('tip')
  await ring()
  await shot('panel')
  await text('查看详情').click()
  await text('12,000').waitFor()
  await shot('details')
  await title('返回').click()
  await text('立即压缩').click()
  await p.locator('.thread .compact-note').waitFor()
  assert.equal(calls.length, 2)
  await close()
  await send('记得之前吗')
  const sent = JSON.stringify(calls.at(-1).messages)
  assert.match(sent, /A-123/)
  assert(!sent.includes('历史材料'))
  await title('切换模型').click()
  await p.locator('.endpoint-group').nth(1).locator('button').click()
  await ring()
  assert.equal(await value(), '128')
  assert.equal(await text('475K').count(), 0)
  await close()
  await title('切换模型').click()
  await p.locator('.endpoint-group').first().locator('button').click()
  await ring()
  assert.equal(await value(), '258')
  await title('上下文设置').click()
  await label('摘要长度上限（K）').fill('5')
  await label('摘要长度上限（K）').press('Enter')
  await label('压缩触发阈值').press('ArrowLeft')
  await shot('settings')
  await text('模型连接').click()
  await p.locator('.model-context summary').click()
  await label('模型最大上下文（K）').fill('475')
  await label('模型最大上下文（K）').press('Enter')
  await text('64K').click()
  await p.locator('.model-context .limits, .model-context .prices').scrollIntoViewIfNeeded()
  await shot('model')
  await text('保存设置').click()
  await p.reload()
  await p.locator('.history button').first().click()
  await ring()
  assert.equal(await value(), '258')
  await close()
  await p.locator('.new').click()
  await ring()
  assert.equal(await value(), '64')
  assert.equal(await text('512K').count(), 0)
  await close()
  await send('长文本')
  await ring()
  await label('上下文长度（K）').fill('4')
  await label('上下文长度（K）').press('Enter')
  await close()
  await send('最新要求')
  assert.match(JSON.stringify(calls.at(-1)), /A-123/)
  assert.equal(calls.at(-1).messages.at(-1).content, '最新要求')
  await p.locator('.new').click()
  const sample = await p.locator('.composer').screenshot()
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'input.png', mimeType: 'image/png', buffer: sample })
  await title('移除附件').waitFor()
  await send('附件存储测试')
  const src = 'data:image/png;base64,' + sample.toString('base64')
  assert.equal(calls.at(-1).messages.at(-1).content.at(-1).image_url.url, src)
  await p.reload()
  await p.locator('.history button').filter({ hasText: '附件存储测试' }).first().click()
  await title('查看原图').click()
  await p.locator('dialog img').evaluate((img) => img.decode())
  assert((await p.locator('dialog img').getAttribute('src')).startsWith('blob:'))
  await p.keyboard.press('Escape')
  await send('附件后续')
  assert.equal(calls.at(-1).messages[0].content.at(-1).image_url.url, src)
  await p.locator('.new').click()
  await text('选择文件夹').click()
  await label('文件夹路径').fill(folder)
  await text('打开').click()
  await label('消息').fill('测试工具')
  await label('消息').press('Enter')
  await text('允许写入').waitFor()
  await ring()
  await text('32K').click()
  await close()
  await text('允许写入').click()
  await title('停止生成').waitFor({ state: 'hidden' })
  assert.equal(await fs.readFile(path.join(folder, 'demo.txt'), 'utf8'), 'hello world')
  await p.waitForFunction(async () => {
    const db = await new Promise((resolve) => {
      const open = indexedDB.open('yingluo-agent')
      open.onsuccess = () => resolve(open.result)
    })
    const records = await new Promise((resolve) => {
      const req = db.transaction('conversations').objectStore('conversations').getAll()
      req.onsuccess = () => resolve(req.result)
    })
    db.close()
    return records.some((c) => c.title === '测试工具' && c.stats?.limit === 32000)
  })
  await send('回忆上次执行')
  assert.match(JSON.stringify(calls.at(-1).messages), /已执行 write_file demo.txt/)
  await title('关闭文件面板').click()
  await p.setViewportSize({ width: 375, height: 720 })
  await title('切换深色').click()
  await ring()
  await shot('phone')
  const bounds = await panel.boundingBox()
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 375 && bounds.y >= 0 && bounds.y + bounds.height <= 720)
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await title('上下文设置').click()
  await shot('phone-settings')
  assert(await p.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await label('压缩模型').selectOption('local')
  await text('保存设置').click()
  await ring()
  await text('查看详情').click()
  await shot('phone-details')
  await close()
  assert(await p.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await title('临时对话').click()
  const count = calls.length
  await send('原始要求 ' + '待验证的项目记录。'.repeat(90) + '用户纠正')
  await ring()
  await text('立即压缩').click()
  await p.locator('.thread .compact-note').waitFor()
  assert.equal(calls.length, count + 1)
  await title('上下文设置').click()
  await label('单次任务预算（元）').fill('0.001')
  await text('保存设置').click()
  await label('消息').fill('检查费用限制')
  await label('消息').press('Enter')
  await p
    .locator('article.assistant')
    .last()
    .getByText(/单次任务预算/)
    .waitFor()
  assert.equal(calls.length, count + 1)
  await title('退出临时对话').click()
  assert.deepEqual(errors, [])
  console.log('通过：上下文圆环、预设和拖动、按对话与接口保存、自动及手动压缩、执行记录、小屏深色布局。')
} catch (e) {
  if (p) {
    console.log((await p.locator('body').innerText()).slice(-850), errors)
    await p.screenshot({ path: '.playwright/context-fail.png' })
  }
  throw e
} finally {
  await browser?.close()
  await vite?.close()
  mock.closeAllConnections()
  mock.close()
  await fs.rm(folder, { recursive: true, force: true })
}
