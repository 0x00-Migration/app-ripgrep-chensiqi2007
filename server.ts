import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function resolveRgBinary(): string {
  const exeName = process.platform === 'win32' ? 'rg.exe' : 'rg'
  const bundled = path.join(__dirname, 'bin', exeName)
  if (fs.existsSync(bundled)) return bundled
  return exeName
}

function resolveDataDir(): string {
  const candidates = [
    process.env.ACDE_DATA_DIR,
    process.env.XDG_DATA_HOME ? path.join(process.env.XDG_DATA_HOME, 'ripgrep-acde') : undefined,
    path.join(os.homedir(), '.local', 'share', 'ripgrep-acde'),
    path.join(os.tmpdir(), 'ripgrep-acde'),
  ].filter((p): p is string => Boolean(p))

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      return dir
    } catch {
      // Try next candidate
    }
  }
  return process.cwd()
}

const RG_BIN = resolveRgBinary()
const DATA_DIR = resolveDataDir()
const STATE_FILE = path.join(DATA_DIR, 'state.json')

interface SearchHistoryItem {
  query: string
  dir: string
  regex: boolean
  caseSensitive: boolean
  fileType: string
  glob: string
  contextLines: number
  hidden: boolean
  timestamp: string
}

interface AppPreferences {
  regex: boolean
  caseSensitive: boolean
  fileType: string
  glob: string
  contextLines: number
  hidden: boolean
  maxResults: number
}

interface AppState {
  lastDirectory: string
  recentDirectories: string[]
  searchHistory: SearchHistoryItem[]
  preferences: AppPreferences
}

function getDefaultDirectory(): string {
  const home = os.homedir()
  if (home && fs.existsSync(home)) return home
  return process.cwd()
}

function defaultState(): AppState {
  const defDir = getDefaultDirectory()
  return {
    lastDirectory: defDir,
    recentDirectories: [defDir],
    searchHistory: [],
    preferences: {
      regex: false,
      caseSensitive: false,
      fileType: '',
      glob: '',
      contextLines: 0,
      hidden: false,
      maxResults: 500,
    },
  }
}

async function readState(): Promise<AppState> {
  try {
    const raw = await fsp.readFile(STATE_FILE, 'utf8')
    const parsed = JSON.parse(raw) as Partial<AppState>
    const base = defaultState()
    return {
      lastDirectory:
        typeof parsed.lastDirectory === 'string' && parsed.lastDirectory.trim()
          ? parsed.lastDirectory
          : base.lastDirectory,
      recentDirectories: Array.isArray(parsed.recentDirectories)
        ? parsed.recentDirectories.filter((d): d is string => typeof d === 'string').slice(0, 10)
        : base.recentDirectories,
      searchHistory: Array.isArray(parsed.searchHistory)
        ? parsed.searchHistory.slice(0, 20)
        : base.searchHistory,
      preferences: {
        ...base.preferences,
        ...(parsed.preferences ?? {}),
      },
    }
  } catch {
    return defaultState()
  }
}

async function writeState(next: AppState): Promise<void> {
  await fsp.mkdir(DATA_DIR, { recursive: true })
  const tmp = `${STATE_FILE}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
  await fsp.rename(tmp, STATE_FILE)
}

function runRgCapture(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(RG_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      resolve({ code: 2, stdout: '', stderr: err.message })
    })
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

let cachedTypes: Array<{ name: string; globs: string[] }> | null = null

async function getFileTypes(): Promise<Array<{ name: string; globs: string[] }>> {
  if (cachedTypes) return cachedTypes
  const res = await runRgCapture(['--type-list'])
  if (res.code !== 0) return []
  const types = res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(':')
      if (idx === -1) return null
      const name = line.slice(0, idx).trim()
      const globs = line
        .slice(idx + 1)
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean)
      return { name, globs }
    })
    .filter((item): item is { name: string; globs: string[] } => item !== null)
  cachedTypes = types
  return types
}

async function listDirectories(targetPath?: string | null) {
  const fallback = getDefaultDirectory()
  let current = targetPath && targetPath.trim() ? path.resolve(targetPath.trim()) : fallback
  try {
    const stat = await fsp.stat(current)
    if (!stat.isDirectory()) current = path.dirname(current)
  } catch {
    current = fallback
  }

  const parent = path.dirname(current)
  const entries = await fsp.readdir(current, { withFileTypes: true })
  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => ({
      name: e.name,
      path: path.join(current, e.name),
      hidden: e.name.startsWith('.'),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const roots: Array<{ label: string; path: string }> = [
    { label: '主目录', path: os.homedir() },
    { label: '当前工作区', path: process.cwd() },
  ]
  if (process.platform !== 'win32') {
    roots.push({ label: '根目录 /', path: '/' })
  }

  return {
    current,
    parent: parent !== current ? parent : null,
    roots,
    dirs,
  }
}

async function readFileForViewer(filePath: string) {
  const resolved = path.resolve(filePath)
  const stat = await fsp.stat(resolved)
  if (!stat.isFile()) {
    throw new Error('目标路径不是普通文件')
  }

  const MAX_BYTES = 2 * 1024 * 1024 // 2 MB cap for UI responsiveness
  const truncated = stat.size > MAX_BYTES
  const handle = await fsp.open(resolved, 'r')
  try {
    const toRead = Math.min(stat.size, MAX_BYTES)
    const buf = Buffer.alloc(toRead)
    await handle.read(buf, 0, toRead, 0)

    // Detect binary content by checking for NUL byte in the first 8 KB
    const sampleLen = Math.min(toRead, 8192)
    for (let i = 0; i < sampleLen; i++) {
      if (buf[i] === 0) {
        return {
          path: resolved,
          size: stat.size,
          binary: true,
          truncated,
          lines: [] as string[],
          totalLines: 0,
        }
      }
    }

    const text = buf.toString('utf8')
    const lines = text.split(/\r?\n/)
    return {
      path: resolved,
      size: stat.size,
      binary: false,
      truncated,
      lines,
      totalLines: lines.length,
    }
  } finally {
    await handle.close()
  }
}

function handleSearchStream(request: Request, url: URL): Response {
  const query = url.searchParams.get('q') ?? ''
  const dir = (url.searchParams.get('dir') ?? '').trim()
  const regex = url.searchParams.get('regex') === '1'
  const caseSensitive = url.searchParams.get('caseSensitive') === '1'
  const fileType = (url.searchParams.get('type') ?? '').trim()
  const globRaw = (url.searchParams.get('glob') ?? '').trim()
  const hidden = url.searchParams.get('hidden') === '1'
  const contextLines = Math.max(0, Math.min(10, Number.parseInt(url.searchParams.get('context') ?? '0', 10) || 0))
  const maxResults = Math.max(10, Math.min(2000, Number.parseInt(url.searchParams.get('maxResults') ?? '500', 10) || 500))

  if (!query) {
    return Response.json({ error: '请输入搜索关键字或正则表达式' }, { status: 400 })
  }
  if (!dir) {
    return Response.json({ error: '请先选择搜索目录' }, { status: 400 })
  }

  const resolvedDir = path.resolve(dir)
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    return Response.json({ error: `目录不存在或不可访问: ${resolvedDir}` }, { status: 400 })
  }

  const args: string[] = [
    '--json',
    '--line-number',
    '--column',
    '--with-filename',
    '--color=never',
    '--no-heading',
  ]

  if (!regex) args.push('--fixed-strings')
  args.push(caseSensitive ? '--case-sensitive' : '--ignore-case')
  if (fileType) args.push('--type', fileType)
  if (hidden) args.push('--hidden')
  if (contextLines > 0) args.push('--context', String(contextLines))

  if (globRaw) {
    for (const part of globRaw.split(',')) {
      const g = part.trim()
      if (g) args.push('--glob', g)
    }
  }

  args.push('--', query, resolvedDir)

  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      let matchCount = 0
      let truncated = false
      let stderrText = ''

      const sendEvent = (payload: unknown) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
        } catch {
          closed = true
        }
      }

      const closeStream = () => {
        if (closed) return
        closed = true
        try {
          controller.close()
        } catch {
          // already closed
        }
      }

      const child = spawn(RG_BIN, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      const onAbort = () => {
        if (!child.killed) child.kill()
        closeStream()
      }
      request.signal.addEventListener('abort', onAbort, { once: true })

      child.stderr.on('data', (chunk: Buffer) => {
        stderrText += chunk.toString('utf8')
      })

      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })

      rl.on('line', (line) => {
        if (closed || !line.trim()) return
        try {
          const msg = JSON.parse(line) as { type?: string }
          if (msg.type === 'match') {
            if (matchCount >= maxResults) {
              if (!truncated) {
                truncated = true
                sendEvent({ type: 'truncated', limit: maxResults })
                if (!child.killed) child.kill()
              }
              return
            }
            matchCount++
          }
          sendEvent(msg)
        } catch {
          // Ignore malformed JSON line
        }
      })

      child.on('error', (err) => {
        sendEvent({ type: 'error', message: `无法启动 rg: ${err.message}` })
        closeStream()
      })

      child.on('close', (code) => {
        request.signal.removeEventListener('abort', onAbort)
        if (!closed) {
          // rg exits 0 (matches), 1 (no matches), 2 (error)
          if (code === 2 && stderrText.trim() && !truncated) {
            sendEvent({ type: 'error', message: stderrText.trim() })
          }
          sendEvent({
            type: 'done',
            exitCode: code ?? 0,
            matchCount,
            truncated,
          })
          closeStream()
        }
      })
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  })
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    try {
      if (url.pathname === '/api/info') {
        const ver = await runRgCapture(['--version'])
        return Response.json({
          rgBinary: RG_BIN,
          rgVersion: ver.stdout.split(/\r?\n/)[0] || 'unknown',
          platform: process.platform,
          defaultDir: getDefaultDirectory(),
          dataDir: DATA_DIR,
        })
      }

      if (url.pathname === '/api/types') {
        const types = await getFileTypes()
        return Response.json({ types })
      }

      if (url.pathname === '/api/dirs') {
        const result = await listDirectories(url.searchParams.get('path'))
        return Response.json(result)
      }

      if (url.pathname === '/api/search') {
        return handleSearchStream(request, url)
      }

      if (url.pathname === '/api/file') {
        const target = url.searchParams.get('path')
        if (!target) return Response.json({ error: '缺少 path 参数' }, { status: 400 })
        const data = await readFileForViewer(target)
        return Response.json(data)
      }

      if (url.pathname === '/api/state') {
        if (request.method === 'GET') {
          const state = await readState()
          return Response.json(state)
        }
        if (request.method === 'POST') {
          const body = (await request.json()) as Partial<AppState>
          const current = await readState()
          const next: AppState = {
            lastDirectory:
              typeof body.lastDirectory === 'string' && body.lastDirectory.trim()
                ? body.lastDirectory.trim()
                : current.lastDirectory,
            recentDirectories: Array.isArray(body.recentDirectories)
              ? body.recentDirectories.filter((d): d is string => typeof d === 'string').slice(0, 10)
              : current.recentDirectories,
            searchHistory: Array.isArray(body.searchHistory)
              ? body.searchHistory.slice(0, 20)
              : current.searchHistory,
            preferences: {
              ...current.preferences,
              ...(body.preferences ?? {}),
            },
          }
          await writeState(next)
          return Response.json(next)
        }
      }

      return Response.json({ error: 'Not found' }, { status: 404 })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return Response.json({ error: message }, { status: 500 })
    }
  },
}
