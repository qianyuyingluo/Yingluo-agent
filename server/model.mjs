import { apiUrl, usesFileKey, deepEndpoint } from '../shared/endpoint.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fetch, ProxyAgent } from 'undici'
import { localProxy } from './native.mjs'
import { imageType } from './workspace.mjs'

let proxy
let lastProxyCheck = 0
async function network() {
  if (Date.now() - lastProxyCheck > 60000) {
    const url = await localProxy()
    const previous = proxy
    proxy = url ? new ProxyAgent(url) : undefined
    lastProxyCheck = Date.now()
    previous?.close().catch(() => {})
  }
  return proxy
}
export async function diskKey() {
  try {
    const file = path.join(process.cwd(), 'apikey.txt')
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > 2048 || stat.nlink !== 1) return ''
    const text = (await fs.readFile(file, 'utf8')).trim()
    return /^[\x21-\x7e]{12,512}$/.test(text) ? text : ''
  } catch {
    return ''
  }
}

export function scrub(text, key = '') {
  if (key) text = text.replaceAll(key, '[已隐藏]')
  return text
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{16,}|AKIA[A-Z0-9]{16})/g, '[已隐藏]')
    .replace(
      /((?:bearer|api[_-]?key|access[_-]?token|password|client_secret)[\s"':=]+)[\w./+=~-]{5,}/gi,
      '$1[已隐藏]',
    )
}

export async function discover({ endpoint, key }, signal) {
  const base = apiUrl(endpoint).replace(/\/(chat\/completions|responses)$/, '')
  const official = usesFileKey(endpoint)
  const token = key?.trim() || (official ? await diskKey() : '')
  const res = await fetch(base + '/models', {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    dispatcher: official ? await network() : undefined,
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  })
  if (!res.ok) {
    await res.body?.cancel()
    throw Error('获取失败（' + res.status + '），请检查地址和密钥，或直接填写模型 ID。')
  }
  const { data } = await res.json()
  if (!Array.isArray(data)) throw Error('接口没有返回模型列表，请直接填写模型 ID。')
  return [...new Set(data.map((row) => row?.id).filter((id) => typeof id === 'string' && id.trim()))].slice(
    0,
    5000,
  )
}

// Retain only text tool exchanges for follow-ups. No reasoning or image payloads.
export class TurnCache {
  #turns = new Map()
  #size = 0
  forget(id) {
    this.#size -= this.#turns.get(id)?.size ?? 0
    this.#turns.delete(id)
  }
  save(scope, items) {
    const trace = items.filter((x) => ['function_call', 'function_call_output', 'message'].includes(x.type))
    if (
      !trace.some((x) => x.type === 'function_call') ||
      trace.some((x) => x.type === 'function_call_output' && typeof x.output !== 'string')
    )
      return
    const size = Buffer.byteLength(JSON.stringify(trace))
    if (size > 128 * 1024) return
    const id = crypto.randomUUID()
    this.#turns.set(id, { trace, scope, size, expires: Date.now() + 30 * 60 * 1000 })
    this.#size += size
    while (this.#turns.size > 80 || this.#size > 4 * 1024 * 1024) this.forget(this.#turns.keys().next().value)
    return id
  }
  lookup(scope, id) {
    const turn = this.#turns.get(id)
    if (!turn || turn.scope !== scope) return
    if (turn.expires < Date.now()) {
      this.forget(id)
      return
    }
    return turn.trace
  }
}

export function conversation(messages, responses, vision, recall) {
  if (!Array.isArray(messages) || messages.at(-1)?.role !== 'user') throw Error('请输入任务。')
  return messages.flatMap((m, i) => {
    if (!['user', 'assistant'].includes(m.role) || typeof m.content !== 'string')
      throw Error('消息格式无效。')
    if (m.role === 'assistant') {
      if (m.turn && i >= messages.length - 5 && responses) {
        const prior = recall?.(m.turn)
        if (prior) return prior
      }
      return { role: m.role, content: m.content }
    }
    const blocks = []
    let text = m.content
    for (const file of m.files ?? []) {
      if (file.image) {
        if (!vision) throw Error('当前模型不支持图片，请切换到支持图片的模型。')
        if (
          typeof file.image !== 'string' ||
          file.image.length > 9_000_000 ||
          !/^data:image\/(?:png|jpeg|gif|webp);base64,/.test(file.image) ||
          !imageType(Buffer.from(file.image.split(',')[1].slice(0, 32), 'base64'))
        )
          throw Error('不支持的图片内容。')
        blocks.push(
          responses
            ? { type: 'input_image', image_url: file.image }
            : { type: 'image_url', image_url: { url: file.image } },
        )
      } else if (typeof file.text === 'string') text += '\n\n附件「' + file.name + '」\n' + file.text
    }
    if (!blocks.length) return { role: m.role, content: text }
    if (text) blocks.unshift({ type: responses ? 'input_text' : 'text', text })
    return { role: m.role, content: blocks }
  })
}

async function* streamEvents(body) {
  let buffer = ''
  const decoder = new TextDecoder()
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    if (buffer.length > 24 * 1024 * 1024) throw Error('响应事件过大。')
    for (const raw of lines) {
      if (!raw.startsWith('data:')) continue
      const data = raw.slice(5).trim()
      if (!data || data === '[DONE]') continue
      yield JSON.parse(data)
    }
  }
  buffer += decoder.decode()
  if (buffer.startsWith('data:') && buffer.slice(5).trim() !== '[DONE]') yield JSON.parse(buffer.slice(5))
}

async function parseResponse(res, responses, onText) {
  const streaming = res.headers.get('content-type')?.includes('text/event-stream')
  let value,
    printed = false
  if (!streaming) value = await res.json()
  else {
    const calls = []
    let text = '',
      think = '',
      usage,
      finish
    for await (const event of streamEvents(res.body)) {
      if (event.error || event.type === 'response.failed')
        throw Error('模型返回错误，请检查模型、输入格式和额度。')
      if (responses) {
        if (event.type === 'response.output_text.delta' && event.delta) {
          onText(event.delta)
          printed = true
        }
        if (['response.completed', 'response.incomplete'].includes(event.type)) {
          value = event.response
          break
        }
      } else {
        const choice = event.choices?.[0],
          delta = choice?.delta
        if (event.usage) usage = event.usage
        if (choice?.finish_reason) finish = choice.finish_reason
        if (delta?.content) {
          text += delta.content
          onText(delta.content)
          printed = true
        }
        if (delta?.reasoning_content) think += delta.reasoning_content
        for (const part of delta?.tool_calls ?? []) {
          const index = part.index ?? 0
          if (!Number.isInteger(index) || index < 0 || index > 63) throw Error('不支持的并发工具数量。')
          const call = (calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } })
          if (part.id) call.id = part.id
          if (part.function?.name) call.function.name += part.function.name
          if (part.function?.arguments) call.function.arguments += part.function.arguments
        }
      }
    }
    if (!responses) {
      if (!finish && calls.length) throw Error('工具参数传输中断。')
      const message = {
        role: 'assistant',
        content: text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
        ...(think ? { reasoning_content: think } : {}),
      }
      value = { choices: [{ message, finish_reason: finish }], usage }
    }
  }
  if (!value) throw Error('模型连接中断，未收到完成事件。')
  if (value.error || value.status === 'failed') throw Error('模型服务未完成请求。')
  if (value.status === 'incomplete' || value.choices?.[0]?.finish_reason === 'length')
    throw Error('本轮输出已达上限，请拆分任务后继续。')
  const msg = value.choices?.[0]?.message
  const outputs = responses ? value.output : [msg]
  const text = responses
    ? outputs
        ?.filter((o) => o.type === 'message')
        .flatMap((o) => o.content)
        .map((p) => p.text || p.refusal || '')
        .join('')
    : msg?.content
  const calls = responses
    ? outputs
        ?.filter((o) => o.type === 'function_call')
        .map((o) => ({ id: o.call_id, name: o.name, args: o.arguments }))
    : (msg?.tool_calls ?? []).map((o) => ({ id: o.id, name: o.function.name, args: o.function.arguments }))
  if (!text && !calls?.length) throw Error('模型未返回可用内容。')
  if (text && !printed) onText(text)
  if (
    (calls?.length ?? 0) > 64 ||
    calls?.some((c) => !c.id || typeof c.name !== 'string' || typeof c.args !== 'string')
  )
    throw Error('工具调用格式无效。')
  return { outputs, calls, usage: value.usage }
}

export async function createModel(config, messages, cache, projectId) {
  const legacy = config.mode === 'deepseek'
  if (!legacy && config.mode !== 'api') throw Error('请选择真实模型。')
  const endpoint = legacy ? deepEndpoint : apiUrl(config.endpoint)
  const official = usesFileKey(endpoint)
  const responses = endpoint.endsWith('/responses')
  const model = legacy ? config.deepModel : config.model
  if (typeof model !== 'string' || !model.trim()) throw Error('请填写模型 ID。')
  const key = (legacy ? config.deepKey : config.key)?.trim() || (official ? await diskKey() : '')
  if (official && !key) throw Error('请填写 API 密钥或使用本地 apikey.txt。')
  const effort =
    typeof config.effort === 'string' && config.effort.trim() && config.effort.length <= 64
      ? config.effort
      : undefined
  const wire = effort ? (responses ? { reasoning: { effort } } : { reasoning_effort: effort }) : {}
  const system = typeof config.system === 'string' && config.system.trim() ? config.system : undefined
  const vision = config.vision !== false && (!official || model !== 'deepseek-v4-pro')
  const scope = JSON.stringify([projectId, endpoint, model])
  const input = conversation(messages, responses, vision, (id) => cache?.lookup(scope, id))
  if (!responses && system) input.unshift({ role: 'system', content: system })
  const initialLength = input.length
  // Keep the user's conversation intact. Evict only whole tool rounds, including
  // all outputs for parallel calls, so no orphan tool IDs reach either API.
  const pendingImages = []
  let batchStart = initialLength
  let bytes = 0
  const rounds = []
  function trimHistory() {
    if (input.length === batchStart) return
    const size = Buffer.byteLength(JSON.stringify(input.slice(batchStart)))
    rounds.push({ size, count: input.length - batchStart })
    bytes += size
    while (rounds.length > 1 && (rounds.length > 100 || bytes > 320 * 1024)) {
      const oldest = rounds.shift()
      bytes -= oldest.size
      input.splice(initialLength, oldest.count)
    }
    batchStart = input.length
  }
  return {
    vision,
    redact: (text) => scrub(String(text), key),
    async step(tools, signal, onText) {
      // A Chat Completions tool message is text-only. Finish the complete
      // batch of tool replies before attaching its images to the next input.
      if (pendingImages.length) input.push({ role: 'user', content: pendingImages.splice(0) })
      trimHistory()
      const stream = config.stream !== false
      let body
      if (responses) {
        body = { model, stream, input, max_output_tokens: 16384, ...wire }
        if (!official) body.store = false
        if (system) body.instructions = system
        if (tools.length) body.tools = tools
      } else {
        body = { model, stream, messages: input, ...wire }
        if (tools.length) body.tools = tools.map(({ type, ...fn }) => ({ type, function: fn }))
      }
      const json = JSON.stringify(body)
      if (Buffer.byteLength(json) > 46 * 1024 * 1024) throw Error('对话或图片过大，建议新建对话继续。')
      const request = AbortSignal.any([signal, AbortSignal.timeout(240000)])
      let res
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          signal: request,
          dispatcher: official ? await network() : undefined,
          redirect: 'error',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
          body: json,
        })
      } catch (e) {
        if (signal.aborted) throw signal.reason
        throw Error('连接模型失败，请检查网络、服务地址和系统代理。' + (e.cause?.code ?? ''))
      }
      if (!res.ok) {
        const reasons = {
          400: '请求格式或上下文不符合模型要求',
          401: '请检查 API 密钥',
          402: '账户余额不足',
          403: '无访问权限',
          404: '请检查接口和模型名称',
          413: '输入过大',
          422: '模型参数有误',
          429: '请求过于频繁，请稍后重试',
          503: '服务繁忙，请稍后重试',
        }
        await res.body?.cancel()
        throw Error('模型接口返回 ' + res.status + '，' + (reasons[res.status] ?? '服务暂时不可用') + '。')
      }
      const result = await parseResponse(res, responses, onText)
      if (result.calls.length) input.push(...result.outputs)
      else if (official && responses && cache && input.length > initialLength)
        result.turn = cache.save(scope, [...input.slice(initialLength), ...result.outputs])
      return result
    },
    result(call, output) {
      if (responses) input.push({ type: 'function_call_output', call_id: call.id, output })
      else {
        if (Array.isArray(output))
          for (const picture of output)
            pendingImages.push({ type: 'image_url', image_url: { url: picture.image_url } })
        input.push({
          role: 'tool',
          tool_call_id: call.id,
          content: typeof output === 'string' ? output : '已读取图片。',
        })
      }
    },
  }
}
