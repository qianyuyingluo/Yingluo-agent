// Opt-in, two short requests with synthetic data only. No tools, project or archive.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { createModel } from '../server/model.mjs'
if (!process.argv.includes('--live')) throw Error('显式传入 --live 后将使用计费的 DeepSeek API。')
const config = {
  mode: 'deepseek',
  deepModel: 'deepseek-flash',
  effort: 'none',
  stream: false,
  context: { windowK: 4, maxK: 4, summaryK: 1 },
}
const code = 'YL-' + Math.floor(Math.random() * 90000 + 10000)
const history = [
  {
    id: randomUUID(),
    role: 'user',
    content: '请核对生成的测试项目的验收进度，记录需保留样例编号和未完成的事项。',
  },
  {
    id: randomUUID(),
    role: 'assistant',
    content:
      '历史检查记录如下。\n' +
      '已检查一条示例数据，无异常。\n'.repeat(38) +
      '样例编号为 ' +
      code +
      '。仍需验证页面滚动。',
  },
]
const usage = []
let checkpoint
const emit = (e) => {
  if (e.type === 'compacted') checkpoint = e.checkpoint
  if (e.type === 'usage') usage.push(e.usage)
}
const signal = AbortSignal.timeout(60000)
const main = await createModel(config, history, undefined, undefined, { manual: true, emit })
await main.step([], signal, () => {})
assert(checkpoint)
console.log(
  '摘要来源',
  checkpoint.source,
  '压缩前后估算',
  checkpoint.before,
  checkpoint.after,
  checkpoint.reason ?? '',
)
assert.equal(checkpoint.source, 'model')
assert(checkpoint.text.includes(code))
const next = await createModel(
  { ...config, stream: true },
  [...history, { id: randomUUID(), role: 'user', content: '只回复之前的样例编号。' }],
  undefined,
  undefined,
  { checkpoint, emit },
)
let answer = ''
await next.step([], signal, (part) => (answer += part))
assert(answer.includes(code))
console.log(
  '真实接口已从摘要找回随机编号，总用量',
  usage.reduce((sum, u) => sum + u.input + u.output, 0),
  'tokens',
)
