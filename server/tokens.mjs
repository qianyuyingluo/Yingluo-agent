import { countTokens, setMergeCacheSize } from 'gpt-tokenizer/encoding/o200k_base'
import { pictureTokens, usagePrice } from '../shared/context.mjs'

// Approximate for other tokenizers. Never tokenize the base64 bytes, charge pictures separately.
setMergeCacheSize(1024)
const options = { disallowedSpecial: new Set() }
export function tokens(text) {
  if (!text) return 0
  let n = 0
  for (let i = 0; i < text.length; i += 8192) n += countTokens(text.slice(i, i + 8192), options)
  return n
}
export function clip(text, max) {
  if (max < 1) return ''
  if (tokens(text) <= max) return text
  const marker = '\n…[节选]…\n'
  if (max <= 12) return '…'
  let lo = 0,
    hi = Math.min(text.length, max * 16)
  const pick = (n) =>
    text.slice(0, Math.ceil(n * 0.65)) + marker + (n >= 3 ? text.slice(-Math.floor(n * 0.35)) : '')
  while (lo < hi) {
    const mid = Math.ceil((hi + lo) / 2)
    if (tokens(pick(mid)) <= max) lo = mid
    else hi = mid - 1
  }
  return pick(lo)
}
export function countItems(items) {
  let images = 0,
    text = 0
  for (const item of items) {
    const plain = JSON.stringify(item, (k, v) => {
      if (k === 'image_url') {
        images += pictureTokens
        return undefined
      }
      return v
    })
    text += tokens(plain) + 3
  }
  return { text, images }
}
export const total = (parts) => Object.values(parts).reduce((sum, n) => sum + n, 0)

export function account(raw, estimate, outputEstimate) {
  const read = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : undefined)
  const input = read(raw?.input_tokens ?? raw?.prompt_tokens)
  const output = read(raw?.output_tokens ?? raw?.completion_tokens)
  const cached =
    read(
      raw?.input_tokens_details?.cached_tokens ??
        raw?.prompt_tokens_details?.cached_tokens ??
        raw?.prompt_cache_hit_tokens,
    ) ?? 0
  return {
    input: input ?? estimate,
    output: output ?? outputEstimate,
    cached: Math.min(cached, input ?? estimate),
    estimated: input === undefined || output === undefined,
    measured: input !== undefined,
  }
}

// All prices are per million tokens. Reserve at the uncached rate before
// dispatch, then reconcile with provider usage, including summary requests.
export class Ledger {
  constructor(context, bank, emit) {
    this.policy = context
    this.bank = bank
    this.emit = emit
    this.usage = { input: 0, output: 0, cached: 0, estimated: false, round: 0, requests: 0 }
    this.reserved = 0
    this.cost = 0
    this.missing = false
  }
  reserve(prices, input, output) {
    const cost = usagePrice(prices, input, 0, output)
    const { taskLimit, dailyLimit } = this.policy
    if (taskLimit || dailyLimit) {
      if (cost === undefined) throw Error('已设置费用上限，请先在模型选项填写输入和输出单价。')
      if (taskLimit && this.cost + cost > taskLimit)
        throw Error('下一次调用预计可能超过单次任务预算，已暂停。请调整预算后继续。')
      if (dailyLimit && this.bank && this.bank.daily() + cost > dailyLimit)
        throw Error('下一次调用预计可能超过每日预算，已暂停。请调整预算后继续。')
    }
    this.reserved = cost ?? 0
    this.bank?.reserve(this.reserved)
  }
  release() {
    this.bank?.reserve(-this.reserved)
    this.reserved = 0
  }
  report(result, prices, input, output, summary) {
    const used = account(result.usage, input, output)
    const amount = usagePrice(prices, used.input, used.cached, used.output)
    const u = this.usage
    if (amount === undefined) this.missing = true
    else {
      this.cost += amount
      this.bank?.charge(amount)
    }
    u.input += used.input
    u.output += used.output
    u.cached += used.cached
    u.estimated ||= used.estimated
    u.requests++
    if (!summary) u.round++
    u.cost = this.missing ? undefined : this.cost
    this.emit({ type: 'usage', usage: { ...u } })
    return used
  }
}
