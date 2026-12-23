// Explicit opt-in only: this sends a generated screenshot and disposable sample project to DeepSeek.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { strict as assert } from 'node:assert'
import { chromium } from 'playwright'
import { Reviews, runAgent } from '../server/agent.mjs'
import { openProject, UndoLog } from '../server/workspace.mjs'
if (!process.argv.includes('--live')) throw Error('请显式传入 --live，测试会调用计费接口。')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yingluo-flash-'))
const reviews = new Reviews()
const undo = new UndoLog()
const before = 'export const sum = (a, b) => a - b;\n'
const expected = 'export const sum = (a, b) => a + b;\n'
const calc = path.join(root, 'calc.mjs')
const code = 'F' + Math.floor(10000 + Math.random() * 89999)
let browser
try {
  await fs.writeFile(calc, before)
  await fs.writeFile(
    path.join(root, 'check.mjs'),
    "import {sum} from './calc.mjs';import assert from 'node:assert/strict';assert.equal(sum(5,3),8);console.log('CHECK_PASS')\n",
  )
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  })
  const p = await browser.newPage({ viewport: { width: 480, height: 160 } })
  await p.setContent(
    '<body style="display:grid;place-items:center;background:#e5efff;color:#123678;font: bold 70px Arial">' +
      code +
      '</body>',
  )
  const image = 'data:image/png;base64,' + (await p.screenshot()).toString('base64')
  await browser.close()
  const project = await openProject(root)
  const steps = new Map()
  let answer = '',
    usage
  const request = {
    mode: 'deepseek',
    deepModel: 'deepseek-flash',
    effort: 'low',
    system: '',
    rounds: 8,
    stream: true,
  }
  await runAgent({
    project,
    config: request,
    messages: [
      {
        role: 'user',
        content:
          '请在当前项目用工具读取 calc.mjs，把 sum 的减法修成加法，仅改一个字符，保留其他内容和末尾换行。然后用命令 node check.mjs 验证。最后报告测试结果，并准确写出附图中显示的编号。',
        files: [{ name: 'sample.png', image }],
      },
    ],
    permission: 'ask',
    reviews,
    undo,
    signal: AbortSignal.timeout(120000),
    emit: (event) => {
      if (event.type === 'text') answer += event.text
      if (event.type === 'usage') usage = event.usage
      if (event.type !== 'step') return
      const s = event.step
      const previous = steps.get(s.id)
      if (!previous || previous.state !== s.state) console.log(s.name, s.state, s.label)
      steps.set(s.id, s)
      if (s.state === 'waiting') {
        const edit =
          s.label === 'calc.mjs' &&
          s.operation === 'edit' &&
          s.added === 1 &&
          s.removed === 1 &&
          s.diff
            .split('\n')
            .filter((l) => l.startsWith('+'))
            .join('\n') ===
            '+' + expected.trimEnd()
        const check =
          s.name === 'run_command' &&
          s.label === 'node check.mjs' &&
          s.cwd === root &&
          Array.from(steps.values()).some((step) => step.undoId)
        reviews.answer(s.id, edit || check)
      }
    },
  })
  const all = Array.from(steps.values())
  if (!answer.includes(code)) console.log('expected', code, 'received', answer.slice(-600))
  console.log({
    vision: answer.includes(code),
    edited: (await fs.readFile(calc, 'utf8')) === expected,
    verified: all.some((s) => s.code === 0 && s.output.includes('CHECK_PASS')),
    usage,
  })
  assert(answer.includes(code))
  assert.equal(await fs.readFile(calc, 'utf8'), expected)
  assert(all.some((s) => s.code === 0 && s.output.includes('CHECK_PASS')))
  await undo.undo(project, all.find((s) => s.undoId).undoId)
  assert.equal(await fs.readFile(calc, 'utf8'), before)
  console.log('真实 Flash 图片识别、读写、确认、命令和撤销通过。')
} finally {
  await browser?.close()
  if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('yingluo-flash-'))
    await fs.rm(root, { recursive: true, force: true })
}
