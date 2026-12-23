import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright'

// Only run by explicit request. The model sees only generated fixtures in an isolated folder.
if (!process.argv.includes('--live')) throw Error('显式传入 --live 后将使用计费的 DeepSeek API。')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yingluo-ui-'))
const pageUrl = process.env.AGENT_URL || 'http://127.0.0.1:5180/'
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
})
const p = await browser.newPage({ viewport: { width: 1430, height: 900 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
const message = p.getByLabel('消息', { exact: true })
const text = (s) => p.getByText(s, { exact: true })
const title = (s) => p.getByTitle(s, { exact: true })
p.setDefaultTimeout(35000)
const proof = 'SKY ' + Math.floor(Math.random() * 800 + 120)
const capture = async (name) => p.screenshot({ path: '.playwright/' + name + '.png' })
const finish = async () => {
  await title('停止生成').waitFor({ state: 'hidden', timeout: 60000 })
  await p.locator('.assistant').last().waitFor()
}
const file = path.join(root, 'sample.txt')
const input = 'color=blue\n'
try {
  // Test an independent visual question, then an edit with real user approval in the browser.
  await p.setContent(
    '<div style="background:#ecf5ff;font: bold 76px/2 Arial;color:#1250a5;text-align:center;width:460px">' +
      proof +
      '</div>',
  )
  const picture = await p.locator('div').screenshot()
  await p.goto(pageUrl)
  await text('DeepSeek Flash').waitFor()
  await title('思考强度').click()
  await p.locator('.level-labels').getByText('关闭', { exact: true }).click()
  await p.keyboard.press('Escape')
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: picture })
  await p.locator('.thumb').waitFor()
  await message.fill('请识别图片中的文字和编号，原样输出，不要解释。')
  await message.press('Enter')
  await finish()
  const answer = await p.locator('article.assistant').last().innerText()
  console.log('独立图片识别', answer.includes(proof))
  assert(answer.replaceAll(' ', '').includes(proof.replaceAll(' ', '')))
  await capture('vision')
  await fs.writeFile(file, input)
  await fs.writeFile(
    path.join(root, 'check.mjs'),
    "import {readFileSync} from 'node:fs';if(readFileSync('sample.txt','utf8').trim()!=='color=green')process.exit(1);console.log('COLOR_CHECK_OK')\n",
  )
  await text('选择文件夹').click()
  await p.getByLabel('文件夹路径').fill(root)
  await text('打开').click()
  await text('sample.txt').waitFor()
  await title('思考强度').click()
  await p.locator('.level-labels').getByText('低', { exact: true }).click()
  await p.keyboard.press('Escape')
  await message.fill(
    '请直接用文件工具读取 sample.txt，把文件中的 blue 改为 green，其他内容不动。改完只运行一次 node check.mjs，报告结果。',
  )
  await message.press('Enter')
  await text('允许写入').waitFor()
  await capture('approval')
  const card = p.locator('.activity.waiting')
  assert.equal(await card.locator('.diff-name').textContent(), 'sample.txt')
  assert.equal(await card.locator('.patch .add').textContent(), '+color=green')
  assert.equal(await fs.readFile(file, 'utf8'), input)
  await text('允许写入').click()
  await text('允许运行').waitFor()
  assert.equal(await card.locator('.cmd').textContent(), 'node check.mjs')
  assert((await card.locator('small').first().textContent()).endsWith(root))
  assert.equal(await fs.readFile(file, 'utf8'), 'color=green\n')
  await capture('command')
  await text('允许运行').click()
  await finish()
  await p.locator('.timeline .summary').filter({ hasText: '运行命令' }).last().click()
  assert((await p.locator('.output').last().textContent()).includes('COLOR_CHECK_OK'))
  await p.locator('.project-panel header>button').nth(1).click()
  await p.locator('.changes .summary').click()
  await capture('result')
  await p.locator('.changes .undo').click()
  await text('确认撤销').click()
  await text('已撤销文件变更').waitFor()
  assert.equal(await fs.readFile(file, 'utf8'), input)
  await p.reload()
  await p.locator('.history button').first().click()
  await p.locator('.timeline').waitFor()
  assert(await p.locator('.context-bar').getByText(path.basename(root)).isVisible())
  assert.deepEqual(errors, [])
  console.log('真实页面完成识图、项目选择、修改预览、批准、命令执行、审阅和撤销，刷新后历史可恢复。')
} catch (e) {
  await capture('live-error')
  throw e
} finally {
  await browser.close()
  if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('yingluo-ui-'))
    await fs.rm(root, { recursive: true, force: true })
}
