export const deepEndpoint = 'https://api.deepseek.com/responses'

// A base URL uses Chat Completions. Existing full OpenAI paths need no extra selector.
export function apiUrl(address) {
  let url
  try {
    url = new URL(address.trim())
  } catch {
    throw Error('请输入完整的接口地址。')
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw Error('接口地址仅支持 HTTPS 或本机 HTTP，请去掉参数和登录信息。')
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = /\/(chat\/completions|responses)$/.test(path) ? path : (path || '/v1') + '/chat/completions'
  return url.href
}
export function usesFileKey(address) {
  try {
    return [
      deepEndpoint,
      'https://api.deepseek.com/chat/completions',
      'https://api.deepseek.com/v1/chat/completions',
    ].includes(apiUrl(address))
  } catch {
    return false
  }
}
