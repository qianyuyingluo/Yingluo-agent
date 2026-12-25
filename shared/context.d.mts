export const presets: number[]
export const maxK: number
export const pictureTokens: number
export type Prices = { input?: number; output?: number; cached?: number }
export type Policy = {
  auto: boolean
  threshold: number
  summaryK: number
  images: number
  loops: boolean
  evidence: boolean
  indicator: boolean
  showCost: boolean
  summaryModel: string
  taskLimit: number
  dailyLimit: number
}
export function integer(n: unknown, low: number, high: number, fallback: number): number
export function policy(p?: Partial<Policy>): Policy
export function modelWindow(
  row?: { maxK?: number; windowK?: number },
  override?: number,
): { max: number; base: number; windowK: number }
export function previewTokens(text?: string): number
export function usagePrice(
  prices: Prices | undefined,
  input: number,
  cached: number,
  output: number,
): number | undefined
