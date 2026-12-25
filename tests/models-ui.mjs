import { chromium } from 'playwright'
import { createServer as createVite } from 'vite'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'

const calls = []
process.env.YINGLUO_DATA_DIR=':memory:'
const mock = createServer(async (req, res) => {
  let raw = ''
  for await (const part of req) raw += part
  calls.push({ path: req.url, token: req.headers.authorization, body: raw && JSON.parse(raw) })
  res.setHeader('content-type', 'application/json')
  res.end(
    JSON.stringify(
      req.url.endsWith('/models')
        ? { data: [{ id: 'mini' }, { id: 'full' }] }
        : { output: [{ type: 'message', content: [{ type: 'output_text', text: '模拟成功' }] }] },
    ),
  )
})
await new Promise((r) => mock.listen(0, '127.0.0.1', r))
const endpoint = 'http://127.0.0.1:' + mock.address().port + '/v1'
let vite, browser, p
try {
  if (!process.env.AGENT_URL) {
    vite = await createVite({ server: { host: '127.0.0.1', port: 5197 } })
    await vite.listen()
  }
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  })
  p = await browser.newPage({ viewport: { width: 1180, height: 840 } })
  p.setDefaultTimeout(4000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.addInitScript((endpoint) => {
    if (!localStorage.getItem('yingluo.settings'))
      localStorage.setItem(
        'yingluo.settings',
        JSON.stringify({
          profiles: [
            {
              id: 'deepseek-official',
              api: 'openai-responses',
              endpoint: 'https://api.deepseek.com/responses',
            },
            { id: 'mock', api: 'openai-responses', endpoint },
          ],
          provider: 'mock',
          model: 'mini',
          effort: 'low',
          rounds: 10000,
          credentials: { mock: 'stale' },
        }),
      )
  }, endpoint)
  await p.goto(process.env.AGENT_URL || vite.resolvedUrls.local[0])
  const title = (s) => p.getByTitle(s, { exact: true })
  const text = (s) => p.getByText(s, { exact: true })
  const label = (s) => p.getByLabel(s, { exact: true })
  const settings = () => p.evaluate(() => JSON.parse(localStorage.getItem('yingluo.settings')))
  await title('思考强度').click()
  const slider = p.getByRole('slider')
  assert.equal(await slider.getAttribute('aria-valuetext'), '低')
  await slider.press('End')
  assert.equal((await settings()).effort, 'high')
  await title('恢复默认强度').click()
  assert.equal((await settings()).effort, '')
  await title('配置模型').click()
  assert.equal(await label('接口地址').inputValue(), endpoint + '/responses')
  assert.equal(await label('模型 ID').inputValue(), 'mini')
  assert.equal(await label('API 密钥').inputValue(), '')
  await text('添加模型').click()
  await label('模型 ID').fill('mini')
  await text('保存设置').click()
  await p.getByText(/模型 ID 重复/).waitFor()
  await label('模型 ID').fill('third')
  await label('显示名称').fill('实验模型')
  await p.locator('.model-options summary').click()
  await p.locator('.model-options select').selectOption('custom')
  await label('高档发送值').fill('strong')
  await p.locator('.model-options summary').click()
  await label('API 密钥').fill('fake-key')
  await text('获取列表').click()
  await text('full').click()
  assert.equal(calls.at(-1).path, '/v1/models')
  assert.equal(calls.at(-1).token, 'Bearer fake-key')
  await text('测试连接').click()
  await text('连接成功').waitFor()
  assert.equal(calls.at(-1).body.model, 'full')
  assert.equal(calls.at(-1).body.instructions, undefined)
  assert.equal(calls.at(-1).body.reasoning, undefined)
  assert.equal(calls.at(-1).path, '/v1/responses')
  await text('保存设置').click()
  assert.equal((await settings()).rounds, 10000)
  assert(!JSON.stringify(await settings()).includes('fake-key'))
  assert(!('profiles' in (await settings())))
  assert.equal((await settings()).models.length, 3)
  await title('切换模型').click()
  await text('实验模型').click()
  await title('思考强度').click()
  await p.locator('.level-labels').getByText('高', { exact: true }).click()
  const message = label('消息')
  await message.fill('模拟')
  await message.press('Enter')
  await text('模拟成功').waitFor()
  assert.equal(calls.at(-1).body.model, 'third')
  assert.equal(calls.at(-1).body.reasoning.effort, 'strong')
  await title('切换模型').click()
  await text('full').click()
  const manage = async () => {
    await title('切换模型').click()
    await title('配置模型').click()
  }
  await manage()
  await label('接口名称').fill('主接口')
  await text('添加接口').click()
  assert.equal(await label('API 密钥').inputValue(), '')
  assert.equal(await label('模型 ID').inputValue(), '')
  await label('接口名称').fill('第二接口')
  await label('接口地址').fill(endpoint + '/second/responses')
  await label('API 密钥').fill('another-key')
  await label('模型 ID').fill('full')
  await text('保存设置').click()
  assert(!JSON.stringify(await settings()).includes('fake-key'))
  assert(!JSON.stringify(await settings()).includes('another-key'))
  const sendVia = async (index, path, token) => {
    await title('切换模型').click()
    await p.locator('.endpoint-group').nth(index).getByText('full', { exact: true }).click()
    await message.fill('测试' + index)
    await message.press('Enter')
    await p.locator('article.assistant').last().getByText('模拟成功').waitFor()
    await title('停止生成').waitFor({ state: 'hidden' })
    assert.equal(calls.at(-1).path, path)
    assert.equal(calls.at(-1).token, 'Bearer ' + token)
    assert.equal(calls.at(-1).body.model, 'full')
  }
  await sendVia(0, '/v1/responses', 'fake-key')
  await sendVia(1, '/v1/second/responses', 'another-key')
  await manage()
  await label('当前接口').selectOption('0')
  assert.equal(await label('API 密钥').inputValue(), 'fake-key')
  await text('保存设置').click()
  await manage()
  await label('接口地址').fill(endpoint + '/other')
  assert.equal(await label('API 密钥').inputValue(), '')
  await text('取消').click()
  await p.reload()
  await p.setViewportSize({ width: 375, height: 720 })
  await title('思考强度').click()
  const box = await p.locator('.effort-popup').boundingBox()
  assert(box.x >= 0 && box.x + box.width <= 375 && box.y >= 0)
  await manage()
  assert.equal(await label('API 密钥').inputValue(), '')
  assert.equal(await label('模型 ID').inputValue(), 'full')
  assert(await p.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await label('当前接口').selectOption('1')
  assert.equal(await label('接口名称').inputValue(), '第二接口')
  assert.equal(await label('API 密钥').inputValue(), '')
  await title('移除当前接口').click()
  await text('确认移除').click()
  assert.equal(await label('接口名称').inputValue(), '主接口')
  await label('当前模型').selectOption('1')
  assert.equal(await label('显示名称').inputValue(), '实验模型')
  await title('移除当前模型').click()
  await text('保存设置').click()
  assert.equal((await settings()).models.length, 2)
  assert.deepEqual(errors, [])
  console.log('通过：多接口切换与同名模型路由、旧设置迁移、获取当前接口模型列表、密钥隔离与手机布局。')
} catch (e) {
  if (p) await p.screenshot({ path: '.playwright/model-error.png' })
  throw e
} finally {
  await browser?.close()
  await vite?.close()
  mock.closeAllConnections()
  mock.close()
}
