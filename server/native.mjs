import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { resolveEntry } from './workspace.mjs'

const exec = promisify(execFile)
const windows = process.platform === 'win32'
const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const builtin = path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const spawnOptions = { windowsHide: true, encoding: 'utf8', maxBuffer: 16384 }
const encoded = (text) => Buffer.from(text, 'utf16le').toString('base64')
const psArgs = (script) => [
  '-NoProfile',
  '-NoLogo',
  '-NonInteractive',
  '-OutputFormat',
  'Text',
  '-EncodedCommand',
  encoded(script),
]

export async function localProxy() {
  const explicit = process.env.HTTPS_PROXY || process.env.https_proxy
  if (explicit) return explicit
  if (!windows) return
  try {
    const { stdout } = await exec(
      builtin,
      psArgs(
        "$u=[Uri]'https://api.deepseek.com/';$p=[Net.WebRequest]::GetSystemWebProxy().GetProxy($u);if($p.IsLoopback -and $p.Scheme -eq 'http'){$p.AbsoluteUri}",
      ),
      { ...spawnOptions, timeout: 4500 },
    )
    return stdout.trim() || undefined
  } catch {
    return
  }
}

export async function pickDirectory(signal) {
  const opts = { ...spawnOptions, timeout: 180000, signal }
  if (windows) {
    const selection = [
      "$ErrorActionPreference='Stop'",
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
      'Add-Type -AssemblyName PresentationFramework',
      'if ("Microsoft.Win32.OpenFolderDialog" -as [type]) {',
      '  $picker=New-Object Microsoft.Win32.OpenFolderDialog',
      '  $picker.Title="选择项目文件夹 · Yingluo"',
      '  if($picker.ShowDialog()){[Console]::Write($picker.FolderName)}',
      '} else {',
      '  Add-Type -AssemblyName System.Windows.Forms',
      '  $picker=New-Object System.Windows.Forms.FolderBrowserDialog',
      '  $picker.Description="选择项目文件夹 · Yingluo"',
      '  if($picker.ShowDialog() -eq "OK"){[Console]::Write($picker.SelectedPath)}',
      '}',
    ].join('\n')
    const args = ['-STA', ...psArgs(selection)]
    try {
      return (await exec('pwsh.exe', args, opts)).stdout.trim()
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      return (await exec(builtin, args, opts)).stdout.trim()
    }
  }
  try {
    if (process.platform === 'darwin')
      return (
        await exec('osascript', ['-e', 'POSIX path of (choose folder with prompt "选择项目文件夹")'], opts)
      ).stdout.trim()
    return (
      await exec('zenity', ['--file-selection', '--directory', '--title=选择项目文件夹'], opts)
    ).stdout.trim()
  } catch (e) {
    if (e.code === 1) return ''
    throw e
  }
}

export const shellName = windows ? 'Windows PowerShell 5.1' : '/bin/sh'
function commandEnv() {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (
      /(secret|key|token|password|passphrase|auth|credential|cookie|openai|deepseek|codex|proxy|^npm_|^node_options|^ssh_)/i.test(
        name,
      )
    )
      continue
    env[name] = value
  }
  // Avoid inheriting npm's injected .bin from the agent's installation.
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path')
  if (key)
    env[key] = env[key]
      .split(path.delimiter)
      .filter((p) => !/[\\/]node_modules[\\/]\.bin[\\/]?$/.test(p))
      .join(path.delimiter)
  return { ...env, NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', PYTHONIOENCODING: 'utf-8' }
}

export async function runCommand(project, command, cwd, signal, redact, onChunk) {
  const loc = await resolveEntry(project, cwd || '', { allowRoot: true })
  if (!loc.stat.isDirectory()) throw Error('命令工作目录不存在。')
  signal.throwIfAborted()
  const ps = [
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding',
    "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
    // Prefer the official Windows command shims without changing PowerShell execution policy.
    "foreach($name in 'npm','npx','pnpm','yarn','corepack'){ $shim=Get-Command ($name+'.cmd') -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; if($shim){ Set-Alias -Name $name -Value $shim.Source } }",
    // Wait for a go-ahead after startup. Cancellation during shell initialization
    // must not race a new child process against taskkill's process-tree snapshot.
    '[Console]::Out.Write([char]6); [Console]::Out.Flush()',
    "if ([Console]::ReadLine() -ne 'run') { exit 1 }",
    'try {',
    command,
    'if(-not $?){if($LASTEXITCODE){exit $LASTEXITCODE};exit 1}',
    '} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
  ].join('\n')
  return await new Promise((resolve, reject) => {
    const proc = spawn(windows ? builtin : '/bin/sh', windows ? psArgs(ps) : ['-c', command], {
      cwd: loc.file,
      windowsHide: true,
      env: commandEnv(),
      detached: !windows,
      stdio: [windows ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    let launched = !windows
    // The shell can exit between its readiness marker and the stdin write.
    proc.stdin?.on('error', () => {})
    let output = '',
      stopped = '',
      truncated = false,
      settled = false
    const stop = (why) => {
      if (stopped || settled) return
      stopped = why
      if (!proc.pid) return
      if (!launched) {
        proc.stdin.end()
        proc.kill()
        return
      }
      if (windows)
        execFile(
          path.join(sys, 'taskkill.exe'),
          ['/PID', String(proc.pid), '/T', '/F'],
          { windowsHide: true },
          () => {
            if (!settled) proc.kill()
          },
        )
      else {
        try {
          process.kill(-proc.pid, 'SIGKILL')
        } catch {
          proc.kill()
        }
      }
    }
    const abort = () => stop('已停止命令')
    const timeout = setTimeout(() => stop('命令执行超过 120 秒'), 120000)
    const publish = () =>
      onChunk(redact(output) + (truncated ? '\n…输出过长，仅保留最后 24,000 个字符。' : ''))
    const timer = setInterval(() => {
      if (output && output !== last) {
        last = output
        publish()
      }
    }, 400)
    let last = ''
    signal.addEventListener('abort', abort, { once: true })
    function finish(error, code) {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      clearInterval(timer)
      signal.removeEventListener('abort', abort)
      if (error) {
        reject(error)
        return
      }
      const text = redact(output) + (truncated ? '\n…输出已截断。' : '')
      resolve({
        exitCode: code,
        ok: !stopped && code === 0,
        output: (stopped || '退出码 ' + code) + '\n' + text,
      })
    }
    for (const stream of [proc.stderr, proc.stdout]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        if (!launched && stream === proc.stdout && chunk.includes('\x06')) {
          if (stopped || signal.aborted) return
          launched = true
          proc.stdin.end('run\r\n')
          chunk = chunk.replace('\x06', '')
        }
        output += chunk
        if (output.length > 24000) {
          output = output.slice(-24000)
          truncated = true
        }
      })
    }
    proc.on('error', (e) => finish(e))
    proc.on('close', (code) => finish(null, code))
  })
}
