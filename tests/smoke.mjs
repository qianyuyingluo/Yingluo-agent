import { strict as assert } from 'node:assert'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { createServer as createMock } from 'node:http'
const requests = []
process.env.YINGLUO_DATA_DIR=':memory:'
const mock = createMock(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  requests.push([req.url, req.headers.authorization, JSON.parse(raw)])
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(
    'data: {"choices":[{"delta":{"content":"模拟"}}]}\n\ndata: {"choices":[{"delta":{"content":"成功"}}]}\n\ndata: [DONE]\n\n',
  )
})
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
const endpoint = 'http://127.0.0.1:' + mock.address().port + '/v1/'

const server = await createServer({ server: { host: '127.0.0.1', port: 5192 } })
await server.listen()
let browser
try {
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  })
  const p = await browser.newPage()
  await p.addInitScript(() => {
    if (!localStorage.getItem('yingluo.settings'))
      localStorage.setItem('yingluo.settings', JSON.stringify({ mode: 'demo', rounds: 24 }))
  })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(4500)
  const text = (s) => p.getByText(s, { exact: true })
  const title = (s) => p.getByTitle(s, { exact: true })
  const message = p.getByLabel('消息', { exact: true })
  const settings = p.getByRole('button', { name: '设置', exact: true })
  const stored = () =>
    p.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const conn = indexedDB.open('yingluo-agent')
          conn.onerror = () => reject(conn.error)
          conn.onsuccess = () => {
            const db = conn.result
            const q = db.transaction('conversations').objectStore('conversations').getAll()
            q.onsuccess = () => {
              resolve(JSON.stringify([localStorage, q.result]))
              db.close()
            }
            q.onerror = () => {
              reject(q.error)
              db.close()
            }
          }
        }),
    )
  await p.goto(server.resolvedUrls.local[0])
  await text('今天想做点什么？').waitFor()
  assert.equal(await p.locator('canvas').count(), 0)
  await text('编写代码').click()
  assert.match(await message.inputValue(), /代码/)
  await message.press('Enter')
  await title('停止生成').click()
  await text('已停止生成').waitFor()
  await title('重新生成').click()
  await title('重新生成').waitFor()
  await p.locator('.new').click()
  await message.fill('中断测试')
  await message.press('Enter')
  await title('停止生成').waitFor()
  await p.locator('.new').click()
  await p.keyboard.press('Control+k')
  await p.getByPlaceholder('搜索标题或消息内容').fill('中断')
  await p.locator('.results button').click()
  await text('已停止生成').waitFor()
  await title('临时对话').click()
  await message.fill('临时私密消息')
  await message.press('Enter')
  await title('重新生成').waitFor()
  assert(!(await stored()).includes('临时私密消息'))
  assert((await stored()).includes('中断测试'))
  await title('退出临时对话').click()
  await settings.click()
  const accent = () => p.locator('.app').evaluate((el) => el.style.getPropertyValue('--chosen'))
  const hex = p.getByLabel('重点色十六进制值')
  assert.equal(await accent(), '#3988ef')
  await title('薄荷绿').click()
  assert.equal(await accent(), '#109b84')
  await text('取消').click()
  assert.equal(await accent(), '#3988ef')
  await settings.click()
  await hex.fill('zzz')
  await text('保存设置').click()
  await p.locator('.accent-field .danger').waitFor()
  await hex.fill('#1280bd')
  assert.equal(await accent(), '#1280bd')
  await p.getByLabel('显示名称').fill('小明')
  await text('深色').click()
  await text('助手指令').click()
  const prompt = p.locator('dialog textarea')
  assert.equal(await prompt.inputValue(), '')
  const custom = '  用中文回答\n保留换行。  '
  await prompt.fill(custom)
  await text('模型连接').click()
  assert.equal(await p.getByText('添加提供商').count(), 0)
  await p.getByLabel('工具调用轮数上限').selectOption('10000')
  await p.getByLabel('接口地址').fill(endpoint)
  await p.getByLabel(/API 密钥/).fill('fake-test-key')
  await p.getByLabel('模型 ID').fill('test-model')
  await text('测试连接').click()
  await text('连接成功').waitFor()
  await text('保存设置').click()
  await p.locator('.app.dark').waitFor()
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'test.md', mimeType: 'text/markdown', buffer: Buffer.from('附件内容') })
  await text('test.md').waitFor()
  await message.fill('你好')
  await message.press('Enter')
  await text('模拟成功').waitFor()
  assert.equal(requests.length, 2)
  const [url, auth, body] = requests.at(-1)
  assert.equal(url, '/v1/chat/completions')
  assert(!('reasoning_effort' in body))
  assert.equal(auth, 'Bearer fake-test-key')
  assert.deepEqual(
    requests[0][2].messages.map((m) => m.role),
    ['user'],
  )
  assert.deepEqual(
    body.messages.map((m) => m.role),
    ['system', 'user'],
  )
  assert.deepEqual(body.messages[0], { role: 'system', content: custom })
  assert.match(body.messages.at(-1).content, /附件内容/)
  assert(!(await stored()).includes('fake-test-key'))
  await p.reload()
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('yingluo.settings')).rounds), 10000)
  await text('小明').waitFor()
  await p.locator('.app.dark').waitFor()
  assert.equal(await accent(), '#1280bd')
  for (const [index, value] of ['', '  \n ', ''].entries()) {
    if (index > 0) {
      await p.locator('.agent').click()
      await text(index === 1 ? '写作助手' : '编程助手').click()
    }
    await title('助手指令').click()
    if (index === 0) assert.equal(await prompt.inputValue(), custom)
    await prompt.fill(value)
    await text('保存设置').click()
    await message.fill('测试空提示词')
    await message.press('Enter')
    await text('模拟成功').waitFor()
    assert.deepEqual(requests.at(-1)[2].messages, [{ role: 'user', content: '测试空提示词' }])
    await p.locator('.new').click()
  }
  await settings.click()
  await text('模型连接').click()
  assert.equal(await p.locator('[type=password]').inputValue(), '')
  await text('通用').click()
  await text('恢复默认').click()
  assert.equal(await accent(), '#3988ef')
  await p.getByLabel('自定义重点色').fill('#aaddff')
  assert.equal(await hex.inputValue(), '#aaddff')
  await text('清空记录').click()
  await text('确认清空全部').click()
  await text('保存设置').click()
  await text('暂无对话记录').waitFor()
  await p.setViewportSize({ width: 375, height: 720 })
  await title('展开侧栏').click()
  await settings.click()
  await text('模型连接').click()
  assert(await p.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await p.keyboard.press('Escape')
  await title('收起侧栏').click()
  assert(await p.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(errors, [])
  console.log('对话、历史、临时模式、设置、模拟接口与小屏布局检查通过')
} finally {
  await browser?.close()
  await server.close()
  mock.closeAllConnections()
  mock.close()
}
