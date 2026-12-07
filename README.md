# ripgrep for Dopame OS

基于开源项目 [BurntSushi/ripgrep](https://github.com/BurntSushi/ripgrep) 迁移打包的 Dopame OS 全文搜索应用。

## 原项目信息

- **原项目**：`BurntSushi/ripgrep`
- **版本**：`16.0.0`（rev `669cb4c755`）
- **许可证**：`Unlicense OR MIT`（完整许可证文件见本目录 [UNLICENSE](./UNLICENSE)、[LICENSE-MIT](./LICENSE-MIT)、[COPYING](./COPYING)）

## 安装与运行（干净 Dopame OS）

本应用已通过 `backend.files` 将静态编译的 Linux x86_64 `rg` 二进制（`x86_64-unknown-linux-musl`）完整打包在应用内，**无需目标系统预装 `ripgrep` 或任何额外依赖**。

在 Dopame OS 中直接安装应用包并打开即可使用。

本地开发与打包命令：

```bash
npm install
acdev check
acdev build
acdev dev
```

## 改了什么与为什么

原项目 `ripgrep` 是一个纯 Rust 命令行工具，没有图形界面。为适配 Dopame OS 应用形态：

1. **新增薄后端（`server.ts`）**：由 Dopame OS 运行时（Bun）拉起，通过 `node:child_process` 调用随包携带的 `bin/rg`（Linux x86_64 静态二进制），以 `--json` 模式流式解析匹配结果，并通过同源 SSE（`GET /api/search`）实时推送给前端页面；同时提供目录浏览（`/api/dirs`）、文件类型列表（`/api/types`）、文件内容读取（`/api/file`）与状态持久化（`/api/state`）。
2. **新增语义化网页界面（`index.html`、`src/style.css`、`src/main.js`）**：提供目录选择、关键字/正则搜索、UTF-8 字节偏移高亮、文件类型筛选、区分大小写切换及代码行定位预览。
3. **数据与设置持久化**：最近目录、搜索历史与匹配偏好保存在应用数据目录（优先使用 `$ACDE_DATA_DIR`，回退 `$XDG_DATA_HOME/ripgrep-acde`），退出重开后自动恢复。

## 随包程序与通信方式

- **随包程序**：`bin/rg`（来自 `ripgrep-16.0.0-x86_64-unknown-linux-musl.tar.gz`，在 `acde.config.jsonc` 的 `backend.files` 中声明，构建时保留可执行权限并拷贝至 `backend/bin/rg`）。
- **通信方式**：
  - 前端页面通过同源 `fetch('/api/...')` 与 `EventSource('/api/search?...')` 访问后端。
  - 后端通过子进程管道（`stdout`/`stderr`）与 `rg` 进程通信，并在请求中止或达到结果上限时自动结束 `rg` 子进程。

## 核心功能验证步骤

1. **选一个目录，按关键字搜索并列出文件和行**
   - 点击「选择目录」打开目录选择对话框（或直接在「搜索目录」输入框填入路径），选择一个包含源码或文本的目录并点击「选择此目录」。
   - 在「搜索内容」输入框输入关键字（如 `function` 或 `TODO`），点击「搜索」。
   - 验证左侧「匹配结果」按文件分组流式列出所有匹配的文件路径与行号。
2. **用正则搜索，匹配处高亮**
   - 点击「正则 (.*)」开关使其处于激活状态。
   - 输入正则表达式（如 `export\s+(default|function)`），点击「搜索」。
   - 验证结果中匹配片段以高亮样式（`<mark>`）准确标注（支持中文等多字节 UTF-8 字符）。
3. **按文件类型过滤、区分大小写**
   - 在「文件类型」下拉框选择特定类型（如 `ts`、`md`、`rust`），或点击「区分大小写 (Aa)」开关。
   - 重新点击「搜索」，验证仅返回符合所选类型与大小写规则的结果。
4. **点结果打开文件并定位到那一行**
   - 点击左侧任意一条搜索结果行。
   - 验证右侧「文件预览」区打开该文件内容、高亮目标行并自动滚动定位到该行。

## 新增功能说明与验证方法

1. **上下文预览行数切换（0 / 2 / 5 行）**
   - 用途：在搜索结果列表中直接查看匹配行前后的上下文代码，无需逐个打开文件。
   - 验证：将「上下文」下拉框切换为 `2 行` 后搜索，结果列表中匹配行前后会以次要样式展示相邻行。
2. **Glob 过滤与隐藏文件开关**
   - 用途：支持通过 `--glob` 规则（如 `!node_modules, !*.min.js`）排除或限定路径，并可切换是否搜索 `.git` / 点号开头的隐藏文件。
   - 验证：在「Glob 过滤」输入 `!*.json` 并点击「搜索」，结果中将排除所有 `.json` 文件。
3. **搜索历史与设置持久化**
   - 用途：自动记录最近目录、匹配开关偏好与最近 20 条搜索历史到应用数据目录，重启应用后不丢失。
   - 验证：执行一次搜索并切换选项后，完全退出应用重新打开，确认目录与开关状态保持不变，点击顶部「历史记录」可一键复用历史查询。
4. **导出搜索结果（Markdown / JSON）**
   - 用途：将当前搜索到的文件与匹配行导出为 `.md` 或 `.json` 文件，方便归档或分享。
   - 验证：搜索出结果后，点击右上角「导出 MD」或「导出 JSON」，浏览器/应用将触发对应结果文件下载。

## 总管 AI 适配说明

- **总管能操作**：界面全部采用原生 `<button>`、`<input>`、`<select>`、`<dialog>` 与 `<label>`，为所有图标/开关/结果行提供清晰的中文文本与 `aria-label`，状态栏使用 `role="status"` 与 `aria-live="polite"`。
- **总管能调用**：在 `acde.config.jsonc` 中声明并由前端通过 `acde:actions` 注册了 4 个操作：`search_text`、`open_file_line`、`list_file_types`、`list_directories`。

## 使用的 AI 工具

- 本迁移工程的代码编写、界面设计与文档整理使用 **Antigravity (Google DeepMind)** 辅助完成。

## 已知问题与限制

- 为保证界面在超大目录（如系统根目录）下不卡死，单次搜索默认最多返回 **500 条** 匹配结果，超出时会自动截断并在状态栏提示。
- 文件预览区单文件读取上限为 **2 MB**，超出部分会截断显示并提示；二进制文件会提示无法以文本形式预览。
- 本地 Windows 开发调试时使用同目录下的 `bin/rg.exe`（未列入 `backend.files`，不会打入 Dopame OS 最终发布包）。
