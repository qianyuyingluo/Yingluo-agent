import { palette } from './theme'
import {
  attachments,
  runLocal,
  type Project,
  type Permission,
  type Step,
  type Usage,
  type Attachment,
} from './local'
import { CodeXml, Feather, ListChecks, TextQuote } from 'lucide-react'
import { policy, type Policy } from '../shared/context.mjs'
import type { Checkpoint, WindowStats } from './local'

export const prompts = [
  { name: '写作润色', Icon: Feather, text: '请帮我润色下面这段文字，保留原意，让表达更自然、简洁。\n\n' },
  { name: '编写代码', Icon: CodeXml, text: '请帮我编写一段代码，给出运行示例并解释关键步骤。我的需求是：' },
  { name: '总结内容', Icon: TextQuote, text: '请用一句话概括下面的内容，再列出三个关键要点。\n\n' },
  {
    name: '制定计划',
    Icon: ListChecks,
    text: '请帮我制定一份可执行的计划，按阶段列出任务、时间和检查标准。我的目标是：',
  },
]

export const agents = [{ name: 'Yingluo Agent' }, { name: '写作助手' }, { name: '编程助手' }]
export type ModelConnection = {
  label: string
  endpoint: string
  model: string
  models: import('./models').ModelRow[]
  key: string
  effort: string
}
export type Settings = ModelConnection & {
  context: Policy
  others: ModelConnection[]
  slot: number
  accent: string
  theme: 'light' | 'dark' | 'auto'
  sendKey: 'Enter' | 'Ctrl+Enter'
  name: string
  rounds: number
  system: string
  stream: boolean
}
export const defaults: Settings = {
  context: policy(),
  accent: palette[0][1],
  theme: 'light',
  sendKey: 'Enter',
  name: '本地用户',
  label: '',
  others: [],
  slot: 0,
  endpoint: 'https://api.openai.com/v1',
  model: '',
  models: [],
  key: '',
  effort: '',
  rounds: 24,
  system: '',
  stream: true,
}

export type Message = {
  id?: string
  notice?: string
  finalText?: string
  role: 'assistant' | 'user'
  content: string
  file?: { name: string; text: string }
  files?: Attachment[]
  steps?: Step[]
  usage?: Usage
  phase?: string
  turn?: string
  error?: string
  agent?: string
}
export type Conversation = {
  windows?: Record<string, number>
  checkpoints?: Checkpoint[]
  stats?: WindowStats
  extraUsage?: Usage[]
  id: string
  title: string
  messages: Message[]
  agent: number
  project?: Project
  permission?: Permission
}

export async function complete(
  settings: Settings,
  agent: number,
  messages: Message[],
  signal: AbortSignal,
  append: (text: string) => void,
) {
  if (settings.model) {
    return runLocal(settings, messages, signal, (event) => {
      if (event.type === 'text') append(event.text)
    })
  }

  const last = messages.at(-1)!
  const text = last.content
  let example = '你好！我是 ' + agents[agent].name + '。你可以试试发送消息、切换助手和搜索历史对话。'
  if (attachments(last).length)
    example = '已收到 ' + attachments(last).length + ' 份附件。演示模式不分析附件，请切换到真实模型。'
  else if (/代码|编程/.test(text) || agent === 2)
    example = '下面是一段 Python 示例，运行后会在终端输出一句问候。\n\n```python\nprint("你好，世界！")\n```'
  else if (/计划/.test(text))
    example =
      '可以这样安排一周的学习计划。\n\n1. **第 1 天**　确定目标，拆成三个小任务。\n2. **第 2–6 天**　每天练习 30 分钟，记录问题。\n3. **第 7 天**　完成一次独立练习，检查进度。'
  else if (/概括|总结/.test(text))
    example = '总结时可以先用一句话写出结论，再分三点说明依据、影响和下一步行动。'
  else if (/写作|润色/.test(text) || agent === 1)
    example =
      '试着把「我们将会在明天的时候进行一次讨论」改成「我们明天讨论」。删去多余的时间词和动词，句子就更清楚了。'
  const answer = example + '\n\n*这是本地演示回复。在「设置 → 模型连接」中配置接口，即可使用真实模型。*'
  for (let i = 0; i < answer.length; i += 3) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    signal.throwIfAborted()
    append(answer.slice(i, i + 3))
  }
}

export function errorMessage(e: unknown) {
  if (e instanceof TypeError) return '无法连接接口，请检查网络、接口地址。'
  if (e instanceof SyntaxError) return '无法解析回复，请确认接口兼容 OpenAI。'
  return e instanceof Error ? e.message : '请求失败，请重试。'
}
