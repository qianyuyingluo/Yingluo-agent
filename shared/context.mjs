// Decimal K/M throughout. These are user budgets, never claims about a provider.
export const presets = [32, 64, 128, 258, 475, 512, 1000]
export const maxK = 16000
export function integer(n, low, high, fallback) {
  return Number.isFinite(n) ? Math.max(low, Math.min(high, Math.round(n))) : fallback
}
export function modelWindow(row = {}, override) {
  const max = integer(row.maxK, 4, maxK, 1000)
  const base = integer(row.windowK, 4, max, Math.min(max, 32))
  const windowK = integer(override, 4, max, base)
  return { max, base, windowK }
}
export function policy(p = {}) {
  return {
    auto: p.auto !== false,
    threshold: integer(p.threshold, 50, 95, 80),
    summaryK: integer(p.summaryK, 1, 128, 32),
    images: integer(p.images, 0, 8, 2),
    loops: p.loops !== false,
    evidence: p.evidence !== false,
    indicator: p.indicator !== false,
    showCost: p.showCost === true,
    summaryModel: typeof p.summaryModel === 'string' ? p.summaryModel : '',
    taskLimit: positive(p.taskLimit),
    dailyLimit: positive(p.dailyLimit),
  }
}
function positive(n) {
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function usagePrice(prices, input, cached, output) {
  if (!prices || ![prices.input, prices.output].every((n) => Number.isFinite(n) && n >= 0)) return
  const hitPrice = Number.isFinite(prices.cached) && prices.cached >= 0 ? prices.cached : prices.input
  return ((input - cached) * prices.input + cached * hitPrice + output * prices.output) / 1e6
}

// Frontend preview only. The server replaces this with actual input usage or a tokenizer estimate.
export function previewTokens(text = '') {
  if (!text.length) return 0
  let total = 0
  for (const c of text) {
    const u = c.codePointAt(0)
    total += u > 65535 ? 2 : u > 127 ? 1 : 0.3
  }
  return Math.ceil(total)
}
export const pictureTokens = 1024
