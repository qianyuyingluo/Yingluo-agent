import { chromium } from 'playwright'
import { createServer as createVite } from 'vite'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'yingluo-project-ui-'))
const workspace = path.join(temp, '用户项目 with spaces')
const file = path.join(workspace, 'calc.ts')
const original = 'export const value = 10;\n'
const reqs = []
process.env.YINGLUO_DATA_DIR=':memory:'
const failures = []
const server = createServer(async (req, res) => {
  let data = ''
  for await (const part of req) data += part
  const body = JSON.parse(data)
  reqs.push({ body, key: req.headers.authorization })
  const { messages } = body
  const current = messages.findLast((m) => m.role === 'user')
  const text = current.content
  const last = messages.at(-1)
  const history = messages.slice(messages.indexOf(current) + 1)
  const count = history.filter((m) => m.role === 'tool').length
  let message = { role: 'assistant', content: '本轮已完成。请查看 [文件](calc.ts#L1)。' }
  function call(name, args, content = '') {
    message = {
      role: 'assistant',
      content,
      tool_calls: [
        { type: 'function', id: 'tool' + reqs.length, function: { name, arguments: JSON.stringify(args) } },
      ],
    }
  }
  if (text === '查看图组' && !count) {
    message = {role:'assistant', content:'', tool_calls: Array.from({length: 4}, (_,i) => ({
      id:'image'+i, type:'function', function:{name:'view_image',arguments:JSON.stringify({path:i+'.png'})}
    }))}
  }
  if (text === '读取再修改' || text === '只读挑战') {
    if (!count) call('read_file', { path: 'calc.ts' }, '先检查文件。')
    if (count === 1) call('edit_file', { path: 'calc.ts', old_text: '10', new_text: '20' })
  } else if (text === '新建文件' && count === 0)
    call('write_file', { path: 'nested/example.md', content: 'Hello!' })
  else if (text === '删除文件') {
    if (!count) call('read_file', { path: 'nested/example.md' })
    if (count === 1) call('delete_file', { path: 'nested/example.md' })
  } else if (text === '命令' && !count) call('run_command', { command: 'node -e "console.log(333)"' })
  else if (text === '等待取消' && !count)
    call('run_command', { command: 'node -e "console.log(333);setTimeout(()=>console.log(1),10000)"' })
  else if (text === '不许越界' && !count) call('read_file', { path: '../outside.txt' })
  else if (text === '步骤' && !count)
    call('update_plan', { steps: [{ text: '构建测试', status: 'completed' }] })
  if (last.role === 'tool' && text === '只读挑战')
    assert(!body.tools?.some((tool) => tool.function.name === 'write_file'))
  if (body.stream && text !== '查看图组') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const sse = (choice) => res.write('data: ' + JSON.stringify({ choices: [choice] }) + '\r\n\r\n')
    if (message.content) sse({ delta: { content: message.content } })
    if (message.tool_calls) {
      const c = message.tool_calls[0]
      sse({
        delta: {
          tool_calls: [
            { ...c, index: 0, function: { ...c.function, arguments: c.function.arguments.slice(0, 4) } },
          ],
        },
      })
      sse({ delta: { tool_calls: [{ index: 0, function: { arguments: c.function.arguments.slice(4) } }] } })
    }
    sse({ delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' })
    res.end('data: [DONE]\n\n')
  } else {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message }] }))
  }
})

let vite, browser, p
try {
  await fs.mkdir(workspace)
  await fs.writeFile(file, original)
  await fs.writeFile(path.join(workspace, 'apikey.txt'), 'fake-do-not-send')
  await fs.writeFile(path.join(workspace, '.env'), 'PRIVATE=fake-do-not-send')
  await fs.writeFile(path.join(temp, 'outside.txt'), 'outside-private')
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
  if (!process.env.AGENT_URL) {
    vite = await createVite({ server: { host: '127.0.0.1', port: 5195 } })
    await vite.listen()
  }
  const url = process.env.AGENT_URL || vite.resolvedUrls.local[0]
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  })
  p = await browser.newPage({ viewport: { width: 1400, height: 860 } })
  p.setDefaultTimeout(5500)
  p.on('pageerror', (e) => failures.push(e.message))
  await p.addInitScript((endpoint) => {
    if (!localStorage.getItem('yingluo.settings'))
      localStorage.setItem(
        'yingluo.settings',
        JSON.stringify({ mode: 'api', endpoint, model: 'fake', rounds: 8 }),
      )
  }, endpoint)
  const text = (s) => p.getByText(s, { exact: true })
  const title = (s) => p.getByTitle(s, { exact: true })
  const message = p.getByLabel('消息', { exact: true })
  const finish = async () => {
    await title('停止生成').waitFor({ state: 'hidden' })
    await p.locator('article.assistant').last().waitFor()
  }
  const send = async (s) => {
    await message.fill(s)
    await message.press('Enter')
    await p.locator('article.user').last().filter({ hasText: s }).waitFor()
  }
  await p.goto(url)
  await text('选择文件夹').click()
  await p.getByLabel('文件夹路径').fill(workspace)
  await text('打开').click()
  await text('calc.ts').waitFor()
  assert(!(await p.locator('.file-list').innerText()).includes('apikey.txt'))
  await text('calc.ts').click()
  await text('引用').click()
  await title('移除附件').click()
  await title('返回列表').click()
  await message.fill('请查看 @ca')
  await p.locator('.mentions button').first().waitFor()
  await message.press('Tab')
  await title('移除附件').waitFor()
  assert.equal(await message.inputValue(), '请查看 ')
  await title('移除附件').click()
  await send('读取再修改')
  await text('允许写入').waitFor()
  const firstAnswer = p.locator('article.assistant').first()
  const toggle = firstAnswer.locator('.toggle-tools')
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await firstAnswer.locator('.timeline .summary').count(), 1)
  assert(await text('允许写入').isVisible())
  assert.equal(await fs.readFile(file, 'utf8'), original)
  await p.locator('.new').click()
  await p.locator('.history .needs-review').waitFor()
  await p.locator('.history button').first().click()
  await text('允许写入').click()
  await finish()
  assert.equal(await fs.readFile(file, 'utf8'), original.replace('10', '20'))
  assert.equal(await p.locator('article.assistant').first().locator('p').first().innerText(), '先检查文件。')
  await toggle.click()
  assert.equal(await firstAnswer.locator('.timeline').count(), 0)
  assert(await firstAnswer.locator('.file-link').isVisible())
  await toggle.click()
  assert.equal(await firstAnswer.locator('.timeline .summary').count(), 2)
  await p.locator('article.assistant .file-link').first().click()
  assert.equal(await p.locator('.source .highlight').textContent(), 'export const value = 20;')
  await p.locator('.project-panel header>button').nth(1).click()
  await p.locator('.changes .summary').click()
  await p.locator('.changes .undo').click()
  await text('确认撤销').click()
  await text('已撤销文件变更').waitFor()
  assert.equal(await fs.readFile(file, 'utf8'), original)
  await send('读取再修改')
  await text('拒绝').click()
  await finish()
  await p.locator('.timeline .denied').waitFor()
  assert.equal(await fs.readFile(file, 'utf8'), original)
  await send('读取再修改')
  await text('允许写入').waitFor()
  await fs.writeFile(file, 'manual change')
  await text('允许写入').click()
  await finish()
  assert.equal(await fs.readFile(file, 'utf8'), 'manual change')
  await fs.writeFile(file, original)
  await text('请求批准').click()
  await text('仅查看').click()
  await send('只读挑战')
  await finish()
  assert.equal(await fs.readFile(file, 'utf8'), original)
  await send('不许越界')
  await finish()
  assert.equal(await p.locator('article.assistant').last().locator('.failed').count(), 1)
  await text('仅查看').click()
  await text('帮我批准').click()
  await send('新建文件')
  await finish()
  assert.equal(await fs.readFile(path.join(workspace, 'nested/example.md'), 'utf8'), 'Hello!')
  await send('删除文件')
  await text('允许删除').waitFor()
  await text('拒绝').click()
  await finish()
  assert.equal(await fs.readFile(path.join(workspace, 'nested/example.md'), 'utf8'), 'Hello!')
  await send('命令')
  await text('允许运行').click()
  await finish()
  await p.locator('article.assistant').last().locator('.summary').click()
  assert.match(await p.locator('article.assistant').last().locator('.output').textContent(), /333/)
  await send('等待取消')
  await text('允许运行').click()
  // Ensure this checks stopping the running child, not only its PowerShell launcher.
  await p.locator('.activity.running .output').filter({ hasText: '333' }).waitFor()
  await title('停止生成').click()
  await finish()
  await text('已停止生成').waitFor()
  await send('读取再修改')
  await finish()
  assert.equal(await fs.readFile(file, 'utf8'), original.replace('10', '20'))
  assert(!JSON.stringify(reqs).includes('outside-private'))
  assert(!JSON.stringify(reqs).includes('fake-do-not-send'))
  assert(reqs.every((r) => !r.key && !r.body.messages.some((m) => m.role === 'system')))
  console.log(
    '通过：带空格与中文路径、@ 引用、流式工具参数、任务切换、权限、编辑冲突、撤销、命令中断、密钥隔离。',
  )
  await text('帮我批准').click()
  await text('完全访问权限').click()
  await text('取消').click()
  assert(await text('帮我批准').isVisible())
  await text('帮我批准').click()
  await text('完全访问权限').click()
  await text('允许完全访问').click()
  await p.locator('.permissions[data-mode="full"]').waitFor()
  await send('命令')
  await finish()
  await p.locator('article.assistant').last().locator('.summary').click()
  assert.match(await p.locator('article.assistant').last().locator('.output').textContent(), /333/)
  await text('完全访问权限').click()
  assert(await p.locator('.permissions .popup [aria-pressed="true"] .lucide-check').isVisible())
  if (process.env.SNAPSHOT) await p.screenshot({ path: '.playwright/permissions.png' })
  await p.keyboard.press('Escape')
  await p.locator('.new').click()
  assert(await text('帮我批准').isVisible())
  await p.reload()
  await p.locator('.history button').first().click()
  await text('帮我批准').waitFor()
  await p.setViewportSize({ width: 375, height: 720 })
  await title('项目文件和变更').click()
  await p.locator('.project-panel .file-list').waitFor()
  assert(await p.locator('.project-panel').evaluate((e) => e.scrollWidth <= e.clientWidth))
  await title('关闭文件面板').click()
  await p.getByTitle('切换深色').click()
  await text('帮我批准').click()
  const popup = await p.locator('.permissions .popup').boundingBox()
  assert(popup.x >= 0 && popup.x + popup.width <= 375 && popup.y >= 0)
  if (process.env.SNAPSHOT) await p.screenshot({ path: '.playwright/permissions-mobile.png' })
  await text('请求批准').click()
  await send('读取再修改')
  await finish()
  assert(await p.locator('main').evaluate((e) => e.scrollWidth <= e.clientWidth))
  await p.setViewportSize({width:1180,height:780})
  await p.getByTitle('切换浅色').click()
  for(let i=0;i<4;i++){
    const png=await p.evaluate(i=>{
      const canvas=document.createElement('canvas')
      canvas.width=450
      canvas.height=140
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='#0c1222'
      ctx.fillRect(0,0,450,140)
      for(let k=0;k<3;k++){
        ctx.beginPath()
        ctx.strokeStyle=['#76bcff','#c5eeff','#9cebd9'][k]
        ctx.lineWidth=3
        for(let j=0;j<450;j++) ctx.lineTo(j,70+Math.sin(j/(16+i*6)+k)*Math.sin(j/145)*55)
        ctx.stroke()
      }
      return canvas.toDataURL().split(',')[1]
    },i)
    await fs.writeFile(path.join(workspace,i+'.png'),Buffer.from(png,'base64'))
  }
  await send('查看图组')
  await finish()
  const gallery=p.locator('.viewed')
  await gallery.getByText('已查看 4 张图像').waitFor()
  await gallery.locator('img').first().evaluate(img=>img.decode())
  if(process.env.SNAPSHOT) await gallery.screenshot({path:'.playwright/gallery.png'})
  await gallery.locator('.viewed-title').click()
  assert.equal(await gallery.locator('img').count(),0)
  await gallery.locator('.viewed-title').click()
  await gallery.locator('img').first().click()
  await text('下一张').click()
  assert.equal(await p.locator('.zoom').getAttribute('alt'),'1.png')
  await p.keyboard.press('Escape')
  await fs.unlink(path.join(workspace,'0.png'))
  await p.reload()
  await p.locator('.history button').first().click()
  await gallery.locator('img').first().evaluate(img=>img.decode())
  assert.equal(await gallery.locator('img').first().evaluate(img=>img.naturalWidth),450)
  console.log('通过：工具图组、折叠、放大、切图、源图删除后的历史快照。')
  assert.deepEqual(failures, [])
  console.log('通过：历史、深色模式和手机布局。')
} catch (e) {
  if (p) {
    await p.screenshot({ path: '.playwright/ui-error.png' })
    console.log('browser errors', failures)
  }
  throw e
} finally {
  await browser?.close()
  await vite?.close()
  server.closeAllConnections()
  server.close()
  if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith('yingluo-project-ui-'))
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
