import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createAPI } from './api.mjs'
const edition = process.argv.includes('--installed') ? 'installed' : 'source'
const fingerprint = createHash('sha256')
  .update(import.meta.url)
  .update(edition)
fingerprint.update(await readFile('dist/index.html'))
for (const dir of ['server', 'shared']) {
  for (const file of (await readdir(dir)).sort()) {
    if (/\.(mjs|cs)$/.test(file)) fingerprint.update(await readFile(dir + '/' + file))
  }
}
const build = fingerprint.digest('hex')
const api = createAPI()
const desktop = process.env.YINGLUO_DESKTOP_SECRET
delete process.env.YINGLUO_DESKTOP_SECRET
const port = Number(process.env.YINGLUO_PORT || 5180)
const url = 'http://127.0.0.1:' + port
function launch() {
  console.log('Yingluo Agent  ' + url + '/')
  if (
    process.platform === 'win32' &&
    process.argv.includes('--open') &&
    process.env.YINGLUO_NO_OPEN !== '1'
  ) {
    const browser = spawn('explorer.exe', [url + '/'], { windowsHide: true, detached: true, stdio: 'ignore' })
    browser.on('error', () => console.log('请在浏览器中打开上述地址。'))
    browser.unref()
  }
}
const server = createServer((req, res) => {
  if (desktop && req.headers['x-yingluo-desktop'] !== desktop) {
    res.writeHead(403).end()
    return
  }
  return api(req, res, async () => {
    res.setHeader('X-Yingluo-Edition', edition)
    res.setHeader('X-Yingluo-Build', build)
    const url = req.url.split('?')[0]
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    )
    if (url === '/' || url === '/index.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.setHeader('Cache-Control', 'no-cache')
      try {
        return res.end(await readFile('dist/index.html'))
      } catch {
        return res.writeHead(503, { 'Retry-After': '2' }).end()
      }
    }
    if (url === '/logo.svg' || /^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(url)) {
      try {
        const data = await readFile('dist' + url)
        res.setHeader(
          'Content-Type',
          url.endsWith('.js') ? 'text/javascript' : url.endsWith('.css') ? 'text/css' : 'image/svg+xml',
        )
        return res.end(data)
      } catch {}
    }
    res.writeHead(404).end()
  })
})
if (desktop) {
  process.stdin.on('end', () => {
    server.close(() => process.exit(0))
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 2000).unref()
  })
  process.stdin.resume()
}
server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE' && process.argv.includes('--open')) {
    try {
      const existing = await fetch(url + '/api/session', {
        method: 'POST',
        headers: { Origin: url, 'X-Yingluo': 'local', 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(1500),
        redirect: 'error',
      })
      const home = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'error' })
      await home.body?.cancel()
      if (existing.ok && (await existing.json()).session && home.headers.get('x-yingluo-build') === build) {
        launch()
        return
      }
    } catch {}
  }
  console.error(
    err.code === 'EADDRINUSE'
      ? '本机端口 ' + port + ' 已被其他版本或程序占用。请先从托盘退出安装版或关闭旧服务，再重新启动。'
      : err.message,
  )
  process.exitCode = 1
})
server.listen(port, '127.0.0.1', launch)
