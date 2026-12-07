const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

const state = {
  searching: false,
  eventSource: null,
  regex: false,
  caseSensitive: false,
  hidden: false,
  fileType: '',
  contextLines: 0,
  glob: '',
  lastDirectory: '',
  recentDirectories: [],
  searchHistory: [],
  resultsByFile: new Map(),
  totalMatches: 0,
  activeFile: '',
  activeLine: 0,
  browsingDir: '',
}

const el = {
  rgVersion: document.getElementById('rg-version'),
  form: document.getElementById('search-form'),
  inputDir: document.getElementById('input-dir'),
  inputQuery: document.getElementById('input-query'),
  btnBrowseDir: document.getElementById('btn-browse-dir'),
  btnSearch: document.getElementById('btn-search'),
  btnStop: document.getElementById('btn-stop'),
  btnRegex: document.getElementById('btn-regex'),
  btnCase: document.getElementById('btn-case'),
  btnHidden: document.getElementById('btn-hidden'),
  selectType: document.getElementById('select-type'),
  selectContext: document.getElementById('select-context'),
  inputGlob: document.getElementById('input-glob'),
  statusText: document.getElementById('status-text'),
  statusStats: document.getElementById('status-stats'),
  errorBanner: document.getElementById('error-banner'),
  errorText: document.getElementById('error-text'),
  btnDismissError: document.getElementById('btn-dismiss-error'),
  resultsCount: document.getElementById('results-count'),
  resultsEmpty: document.getElementById('results-empty'),
  resultsList: document.getElementById('results-list'),
  viewerTitle: document.getElementById('viewer-title'),
  viewerMeta: document.getElementById('viewer-meta'),
  viewerEmpty: document.getElementById('viewer-empty'),
  viewerContent: document.getElementById('viewer-content'),
  btnHistory: document.getElementById('btn-history'),
  btnExportMd: document.getElementById('btn-export-md'),
  btnExportJson: document.getElementById('btn-export-json'),
  dirDialog: document.getElementById('dir-dialog'),
  dirQuickRoots: document.getElementById('dir-quick-roots'),
  btnDirUp: document.getElementById('btn-dir-up'),
  dirCurrentPath: document.getElementById('dir-current-path'),
  dirList: document.getElementById('dir-list'),
  btnDirClose: document.getElementById('btn-dir-close'),
  btnDirCancel: document.getElementById('btn-dir-cancel'),
  btnDirConfirm: document.getElementById('btn-dir-confirm'),
  historyDialog: document.getElementById('history-dialog'),
  historyEmpty: document.getElementById('history-empty'),
  historyList: document.getElementById('history-list'),
  btnHistoryClose: document.getElementById('btn-history-close'),
  btnHistoryOk: document.getElementById('btn-history-ok'),
  btnHistoryClear: document.getElementById('btn-history-clear'),
}

function showError(msg) {
  el.errorText.textContent = msg
  el.errorBanner.hidden = false
}

function clearError() {
  el.errorBanner.hidden = true
  el.errorText.textContent = ''
}

function setToggle(button, active) {
  button.setAttribute('aria-pressed', active ? 'true' : 'false')
}

function syncControlsFromState() {
  el.inputDir.value = state.lastDirectory
  setToggle(el.btnRegex, state.regex)
  setToggle(el.btnCase, state.caseSensitive)
  setToggle(el.btnHidden, state.hidden)
  el.selectType.value = state.fileType
  el.selectContext.value = String(state.contextLines)
  el.inputGlob.value = state.glob
}

async function persistState() {
  try {
    await fetch('/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lastDirectory: state.lastDirectory,
        recentDirectories: state.recentDirectories,
        searchHistory: state.searchHistory,
        preferences: {
          regex: state.regex,
          caseSensitive: state.caseSensitive,
          fileType: state.fileType,
          glob: state.glob,
          contextLines: state.contextLines,
          hidden: state.hidden,
          maxResults: 500,
        },
      }),
    })
  } catch {
    // Non-fatal if persistence request fails
  }
}

function renderHighlightedText(container, text, submatches) {
  const cleanText = text.replace(/\r?\n$/, '')
  if (!submatches || submatches.length === 0) {
    container.textContent = cleanText
    return
  }

  // ripgrep --json reports UTF-8 byte offsets for submatches
  const bytes = utf8Encoder.encode(cleanText)
  const sorted = [...submatches].sort((a, b) => a.start - b.start)
  let cursor = 0

  for (const sm of sorted) {
    const start = Math.max(cursor, Math.min(sm.start, bytes.length))
    const end = Math.max(start, Math.min(sm.end, bytes.length))
    if (start > cursor) {
      container.appendChild(document.createTextNode(utf8Decoder.decode(bytes.subarray(cursor, start))))
    }
    if (end > start) {
      const mark = document.createElement('mark')
      mark.textContent = utf8Decoder.decode(bytes.subarray(start, end))
      container.appendChild(mark)
    }
    cursor = end
  }

  if (cursor < bytes.length) {
    container.appendChild(document.createTextNode(utf8Decoder.decode(bytes.subarray(cursor))))
  }
}

function getOrCreateFileGroup(filePath) {
  let group = state.resultsByFile.get(filePath)
  if (group) return group

  const li = document.createElement('li')
  li.className = 'file-group'

  const header = document.createElement('div')
  header.className = 'file-group-header'
  header.textContent = filePath

  const ul = document.createElement('ul')
  ul.className = 'match-list'

  li.appendChild(header)
  li.appendChild(ul)
  el.resultsList.appendChild(li)

  group = { filePath, items: [], ul }
  state.resultsByFile.set(filePath, group)
  return group
}

function appendResultLine(filePath, lineNumber, lineText, submatches, isContext) {
  const group = getOrCreateFileGroup(filePath)
  const itemLi = document.createElement('li')
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = `match-btn${isContext ? ' is-context' : ''}`
  btn.setAttribute('aria-label', `打开 ${filePath} 第 ${lineNumber} 行`)
  btn.dataset.file = filePath
  btn.dataset.line = String(lineNumber)

  const numSpan = document.createElement('span')
  numSpan.className = 'line-num'
  numSpan.textContent = String(lineNumber)

  const textSpan = document.createElement('span')
  textSpan.className = 'line-text'
  renderHighlightedText(textSpan, lineText, submatches)

  btn.appendChild(numSpan)
  btn.appendChild(textSpan)
  btn.addEventListener('click', () => {
    void openFileAtLine(filePath, lineNumber, submatches)
  })

  itemLi.appendChild(btn)
  group.ul.appendChild(itemLi)

  if (!isContext) {
    group.items.push({
      lineNumber,
      text: lineText.replace(/\r?\n$/, ''),
      submatches,
    })
  }
}

async function openFileAtLine(filePath, lineNumber, submatches = []) {
  clearError()
  state.activeFile = filePath
  state.activeLine = lineNumber

  for (const btn of el.resultsList.querySelectorAll('.match-btn.is-active')) {
    btn.classList.remove('is-active')
  }
  const activeBtn = [...el.resultsList.querySelectorAll('.match-btn')].find(
    (b) => b.dataset.file === filePath && b.dataset.line === String(lineNumber)
  )
  if (activeBtn) activeBtn.classList.add('is-active')

  el.viewerTitle.textContent = filePath
  el.viewerMeta.textContent = `加载第 ${lineNumber} 行...`

  try {
    const res = await fetch(`/api/file?path=${encodeURIComponent(filePath)}&line=${lineNumber}`)
    const data = await res.json()
    if (!res.ok) {
      showError(data.error || '读取文件失败')
      el.viewerMeta.textContent = '读取失败'
      return
    }

    el.viewerEmpty.hidden = true
    el.viewerContent.hidden = false
    el.viewerContent.innerHTML = ''

    if (data.binary) {
      el.viewerMeta.textContent = '二进制文件'
      const msg = document.createElement('div')
      msg.className = 'empty-state'
      msg.textContent = '该文件为二进制文件，无法以文本形式预览。'
      el.viewerContent.appendChild(msg)
      return { ok: true, lineCount: 0 }
    }

    const fragment = document.createDocumentFragment()
    let targetEl = null
    for (let i = 0; i < data.lines.length; i++) {
      const num = i + 1
      const row = document.createElement('div')
      row.className = `code-line${num === lineNumber ? ' is-target' : ''}`
      row.dataset.line = String(num)

      const numSpan = document.createElement('span')
      numSpan.className = 'code-line-num'
      numSpan.textContent = String(num)

      const textSpan = document.createElement('span')
      textSpan.className = 'code-line-text'
      if (num === lineNumber && submatches.length > 0) {
        renderHighlightedText(textSpan, data.lines[i], submatches)
      } else {
        textSpan.textContent = data.lines[i]
      }

      row.appendChild(numSpan)
      row.appendChild(textSpan)
      fragment.appendChild(row)
      if (num === lineNumber) targetEl = row
    }

    el.viewerContent.appendChild(fragment)
    el.viewerMeta.textContent = `第 ${lineNumber} / ${data.totalLines} 行${data.truncated ? '（仅显示前 2MB）' : ''}`

    if (targetEl) {
      targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    return { ok: true, lineCount: data.totalLines }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err))
    return { ok: false, error: String(err) }
  }
}

function stopSearch() {
  if (state.eventSource) {
    state.eventSource.close()
    state.eventSource = null
  }
  state.searching = false
  el.btnSearch.disabled = false
  el.btnStop.hidden = true
}

function runSearch(overrideParams = null) {
  clearError()
  stopSearch()

  const dir = (overrideParams?.dir ?? el.inputDir.value).trim()
  const query = (overrideParams?.query ?? el.inputQuery.value)
  const regex = overrideParams?.regex ?? state.regex
  const caseSensitive = overrideParams?.caseSensitive ?? state.caseSensitive
  const fileType = (overrideParams?.fileType ?? el.selectType.value).trim()
  const contextLines = overrideParams?.contextLines ?? Number(el.selectContext.value || 0)
  const glob = (overrideParams?.glob ?? el.inputGlob.value).trim()
  const hidden = overrideParams?.hidden ?? state.hidden

  if (!dir) {
    showError('请先选择或输入搜索目录')
    return Promise.resolve({ ok: false, error: '缺少搜索目录' })
  }
  if (!query) {
    showError('请输入搜索关键字或正则表达式')
    return Promise.resolve({ ok: false, error: '缺少搜索关键字' })
  }

  state.lastDirectory = dir
  state.regex = Boolean(regex)
  state.caseSensitive = Boolean(caseSensitive)
  state.fileType = fileType
  state.contextLines = Number(contextLines) || 0
  state.glob = glob
  state.hidden = Boolean(hidden)
  state.recentDirectories = [dir, ...state.recentDirectories.filter((d) => d !== dir)].slice(0, 10)
  state.searchHistory = [
    {
      query,
      dir,
      regex: state.regex,
      caseSensitive: state.caseSensitive,
      fileType: state.fileType,
      glob: state.glob,
      contextLines: state.contextLines,
      hidden: state.hidden,
      timestamp: new Date().toISOString(),
    },
    ...state.searchHistory.filter((h) => !(h.query === query && h.dir === dir && h.regex === state.regex)),
  ].slice(0, 20)
  syncControlsFromState()
  void persistState()

  state.resultsByFile.clear()
  state.totalMatches = 0
  el.resultsList.innerHTML = ''
  el.resultsEmpty.hidden = true
  el.resultsCount.textContent = '0 条'
  el.btnExportMd.disabled = true
  el.btnExportJson.disabled = true

  state.searching = true
  el.btnSearch.disabled = true
  el.btnStop.hidden = false
  el.statusText.textContent = '正在搜索...'
  el.statusStats.textContent = ''

  const params = new URLSearchParams({
    q: query,
    dir,
    regex: state.regex ? '1' : '0',
    caseSensitive: state.caseSensitive ? '1' : '0',
    type: state.fileType,
    context: String(state.contextLines),
    glob: state.glob,
    hidden: state.hidden ? '1' : '0',
    maxResults: '500',
  })

  return new Promise((resolve) => {
    const es = new EventSource(`/api/search?${params.toString()}`)
    state.eventSource = es
    let finished = false
    let errorMsg = ''

    const finish = (statusMsg) => {
      if (finished) return
      finished = true
      stopSearch()
      el.statusText.textContent = statusMsg
      el.resultsEmpty.hidden = state.resultsByFile.size > 0
      el.btnExportMd.disabled = state.totalMatches === 0
      el.btnExportJson.disabled = state.totalMatches === 0
      resolve({
        ok: !errorMsg,
        error: errorMsg || undefined,
        matchCount: state.totalMatches,
        fileCount: state.resultsByFile.size,
      })
    }

    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data)
        if (msg.type === 'match' && msg.data?.path?.text) {
          state.totalMatches++
          appendResultLine(
            msg.data.path.text,
            msg.data.line_number,
            msg.data.lines?.text ?? '',
            msg.data.submatches ?? [],
            false
          )
          el.resultsCount.textContent = `${state.totalMatches} 条 / ${state.resultsByFile.size} 文件`
        } else if (msg.type === 'context' && msg.data?.path?.text) {
          appendResultLine(
            msg.data.path.text,
            msg.data.line_number,
            msg.data.lines?.text ?? '',
            [],
            true
          )
        } else if (msg.type === 'truncated') {
          el.statusStats.textContent = `已达上限 ${msg.limit} 条，结果已截断`
        } else if (msg.type === 'summary') {
          const elapsed = msg.data?.elapsed_total?.human ?? ''
          if (elapsed) el.statusStats.textContent = `耗时 ${elapsed}`
        } else if (msg.type === 'error') {
          errorMsg = msg.message || '搜索出错'
          showError(errorMsg)
        } else if (msg.type === 'done') {
          if (errorMsg) {
            finish(`搜索出错：${errorMsg}`)
          } else if (state.totalMatches === 0) {
            finish('搜索完成，未找到匹配项。')
          } else {
            finish(`搜索完成：在 ${state.resultsByFile.size} 个文件中找到 ${state.totalMatches} 处匹配。`)
          }
        }
      } catch {
        // Ignore parse error
      }
    }

    es.onerror = () => {
      if (!finished) {
        if (state.searching) {
          errorMsg = '搜索连接中断或参数无效'
          showError(errorMsg)
          finish('搜索中断')
        }
      }
    }
  })
}

async function loadDirBrowser(targetPath) {
  try {
    const res = await fetch(`/api/dirs?path=${encodeURIComponent(targetPath || '')}`)
    const data = await res.json()
    if (!res.ok) {
      showError(data.error || '无法读取目录列表')
      return
    }
    state.browsingDir = data.current
    el.dirCurrentPath.textContent = data.current
    el.btnDirUp.disabled = !data.parent
    el.btnDirUp.onclick = () => {
      if (data.parent) void loadDirBrowser(data.parent)
    }

    el.dirQuickRoots.innerHTML = ''
    for (const root of data.roots) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'btn btn-small'
      btn.textContent = root.label
      btn.addEventListener('click', () => void loadDirBrowser(root.path))
      el.dirQuickRoots.appendChild(btn)
    }
    for (const recent of state.recentDirectories.slice(0, 3)) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'btn btn-small'
      btn.textContent = `最近: ${recent.split(/[\\/]/).filter(Boolean).pop() || recent}`
      btn.title = recent
      btn.addEventListener('click', () => void loadDirBrowser(recent))
      el.dirQuickRoots.appendChild(btn)
    }

    el.dirList.innerHTML = ''
    for (const d of data.dirs) {
      const li = document.createElement('li')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'dir-item-btn'
      btn.textContent = `📁 ${d.name}`
      btn.addEventListener('click', () => void loadDirBrowser(d.path))
      li.appendChild(btn)
      el.dirList.appendChild(li)
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err))
  }
}

function openHistoryDialog() {
  el.historyList.innerHTML = ''
  el.historyEmpty.hidden = state.searchHistory.length > 0
  for (const item of state.searchHistory) {
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'history-item-btn'
    const flags = [
      item.regex ? '正则' : '关键字',
      item.caseSensitive ? '区分大小写' : '忽略大小写',
      item.fileType ? `类型:${item.fileType}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    btn.textContent = `${item.query}  [${flags}]  —  ${item.dir}`
    btn.addEventListener('click', () => {
      el.historyDialog.close()
      el.inputQuery.value = item.query
      void runSearch(item)
    })
    li.appendChild(btn)
    el.historyList.appendChild(li)
  }
  el.historyDialog.showModal()
}

function exportResults(format) {
  if (state.totalMatches === 0) return
  const entries = [...state.resultsByFile.values()].map((g) => ({
    file: g.filePath,
    matches: g.items.map((m) => ({ line: m.lineNumber, text: m.text })),
  }))

  let content = ''
  let mime = 'text/plain;charset=utf-8'
  let ext = 'txt'

  if (format === 'json') {
    content = JSON.stringify({ query: el.inputQuery.value, dir: state.lastDirectory, results: entries }, null, 2)
    mime = 'application/json;charset=utf-8'
    ext = 'json'
  } else {
    const lines = [`# ripgrep 搜索结果`, `- 目录: \`${state.lastDirectory}\``, `- 查询: \`${el.inputQuery.value}\``, `- 匹配数: ${state.totalMatches}`, '']
    for (const entry of entries) {
      lines.push(`## ${entry.file}`)
      for (const m of entry.matches) {
        lines.push(`- L${m.line}: \`${m.text.trim()}\``)
      }
      lines.push('')
    }
    content = lines.join('\n')
    mime = 'text/markdown;charset=utf-8'
    ext = 'md'
  }

  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `ripgrep-results.${ext}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

async function registerAcdeActions() {
  try {
    const mod = await import('acde:actions')
    const actions = mod.actions
    if (!actions || typeof actions.handle !== 'function') return

    actions.handle('search_text', async (args) => {
      if (!args || typeof args.query !== 'string' || !args.query) {
        return { error: { code: 'bad_args', message: '缺少 query 参数' } }
      }
      const res = await runSearch({
        dir: typeof args.dir === 'string' && args.dir ? args.dir : state.lastDirectory,
        query: args.query,
        regex: Boolean(args.regex),
        caseSensitive: Boolean(args.caseSensitive),
        fileType: typeof args.fileType === 'string' ? args.fileType : '',
        contextLines: typeof args.contextLines === 'number' ? args.contextLines : 0,
        glob: typeof args.glob === 'string' ? args.glob : '',
        hidden: Boolean(args.hidden),
      })
      if (!res.ok) {
        return { error: { code: 'SEARCH_FAILED', message: res.error || '搜索失败' } }
      }
      const files = [...state.resultsByFile.values()].slice(0, 30).map((g) => ({
        file: g.filePath,
        matches: g.items.slice(0, 20).map((m) => ({ line: m.lineNumber, text: m.text })),
      }))
      return { ok: true, output: { matchCount: res.matchCount, fileCount: res.fileCount, files } }
    })

    actions.handle('open_file_line', async (args) => {
      const filePath = typeof args?.path === 'string' ? args.path : ''
      const line = typeof args?.line === 'number' && args.line > 0 ? args.line : 1
      if (!filePath) return { error: { code: 'bad_args', message: '缺少 path 参数' } }
      const res = await openFileAtLine(filePath, line)
      if (!res?.ok) return { error: { code: 'OPEN_FAILED', message: res?.error || '打开文件失败' } }
      return { ok: true, output: { path: filePath, line, lineCount: res.lineCount } }
    })

    actions.handle('list_file_types', async (_args, call) => {
      const resp = await fetch('/api/types', { signal: call?.signal })
      const data = await resp.json()
      return { ok: true, output: { count: data.types?.length ?? 0, types: data.types ?? [] } }
    })

    actions.handle('list_directories', async (args, call) => {
      const target = typeof args?.path === 'string' ? args.path : state.lastDirectory
      const resp = await fetch(`/api/dirs?path=${encodeURIComponent(target || '')}`, { signal: call?.signal })
      const data = await resp.json()
      if (!resp.ok) return { error: { code: 'LIST_FAILED', message: data.error || '读取目录失败' } }
      return { ok: true, output: data }
    })
  } catch {
    // Running outside acde action host (e.g. plain browser)
  }
}

async function init() {
  el.form.addEventListener('submit', (e) => {
    e.preventDefault()
    void runSearch()
  })
  el.btnStop.addEventListener('click', () => {
    stopSearch()
    el.statusText.textContent = '已手动停止搜索。'
  })
  el.btnDismissError.addEventListener('click', clearError)

  el.btnRegex.addEventListener('click', () => {
    state.regex = !state.regex
    setToggle(el.btnRegex, state.regex)
    void persistState()
  })
  el.btnCase.addEventListener('click', () => {
    state.caseSensitive = !state.caseSensitive
    setToggle(el.btnCase, state.caseSensitive)
    void persistState()
  })
  el.btnHidden.addEventListener('click', () => {
    state.hidden = !state.hidden
    setToggle(el.btnHidden, state.hidden)
    void persistState()
  })
  el.selectType.addEventListener('change', () => {
    state.fileType = el.selectType.value
    void persistState()
  })
  el.selectContext.addEventListener('change', () => {
    state.contextLines = Number(el.selectContext.value || 0)
    void persistState()
  })
  el.inputGlob.addEventListener('change', () => {
    state.glob = el.inputGlob.value.trim()
    void persistState()
  })

  el.btnBrowseDir.addEventListener('click', () => {
    el.dirDialog.showModal()
    void loadDirBrowser(el.inputDir.value.trim() || state.lastDirectory)
  })
  el.btnDirClose.addEventListener('click', () => el.dirDialog.close())
  el.btnDirCancel.addEventListener('click', () => el.dirDialog.close())
  el.btnDirConfirm.addEventListener('click', () => {
    if (state.browsingDir) {
      state.lastDirectory = state.browsingDir
      el.inputDir.value = state.browsingDir
      void persistState()
    }
    el.dirDialog.close()
  })

  el.btnHistory.addEventListener('click', openHistoryDialog)
  el.btnHistoryClose.addEventListener('click', () => el.historyDialog.close())
  el.btnHistoryOk.addEventListener('click', () => el.historyDialog.close())
  el.btnHistoryClear.addEventListener('click', () => {
    state.searchHistory = []
    void persistState()
    openHistoryDialog()
  })

  el.btnExportMd.addEventListener('click', () => exportResults('md'))
  el.btnExportJson.addEventListener('click', () => exportResults('json'))

  try {
    const [infoRes, typesRes, stateRes] = await Promise.all([
      fetch('/api/info'),
      fetch('/api/types'),
      fetch('/api/state'),
    ])
    if (infoRes.ok) {
      const info = await infoRes.json()
      el.rgVersion.textContent = info.rgVersion || 'ripgrep'
    }
    if (typesRes.ok) {
      const typesData = await typesRes.json()
      for (const t of typesData.types ?? []) {
        const opt = document.createElement('option')
        opt.value = t.name
        opt.textContent = `${t.name} (${t.globs.slice(0, 3).join(', ')})`
        el.selectType.appendChild(opt)
      }
    }
    if (stateRes.ok) {
      const saved = await stateRes.json()
      state.lastDirectory = saved.lastDirectory || ''
      state.recentDirectories = saved.recentDirectories || []
      state.searchHistory = saved.searchHistory || []
      state.regex = Boolean(saved.preferences?.regex)
      state.caseSensitive = Boolean(saved.preferences?.caseSensitive)
      state.hidden = Boolean(saved.preferences?.hidden)
      state.fileType = saved.preferences?.fileType || ''
      state.contextLines = Number(saved.preferences?.contextLines || 0)
      state.glob = saved.preferences?.glob || ''
      syncControlsFromState()
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err))
  }

  await registerAcdeActions()
}

void init()
