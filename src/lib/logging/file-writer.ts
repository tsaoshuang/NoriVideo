/**
 * Server-side log file writer.
 *
 * Routes log events to per-project log files following the naming convention:
 *   - `admin_{projectName}.log`    – API / user-facing operations
 *   - `Internal_{projectName}.log` – worker / internal operations
 *
 * This module is Edge-safe at import-time: all Node.js APIs are accessed via
 * async dynamic `import('node:fs')` calls that only run at write-time.
 *
 * The writer is intentionally fire-and-forget: callers should never await it
 * and logging failures should never crash the application.
 */

// ─── environment guard ────────────────────────────────────────────────

function isEdgeOrBrowser(): boolean {
    if (typeof window !== 'undefined') return true
    const g = globalThis as { EdgeRuntime?: unknown }
    return typeof g.EdgeRuntime === 'string'
}

// ─── node module cache ────────────────────────────────────────────────
// We cache lazily so the module stays Edge-safe at import time.

type NodeModules = {
    fs: typeof import('node:fs')
    path: typeof import('node:path')
    cwd: string
}

let nodeModulesCache: NodeModules | null | 'pending' | undefined

async function getNodeModules(): Promise<NodeModules | null> {
    if (nodeModulesCache === null) return null
    if (nodeModulesCache && nodeModulesCache !== 'pending') return nodeModulesCache
    if (isEdgeOrBrowser()) {
        nodeModulesCache = null
        return null
    }

    // Only one concurrent initialisation
    if (nodeModulesCache === 'pending') {
        // Another call is already initialising – yield and retry
        await new Promise((r) => setTimeout(r, 0))
        return getNodeModules()
    }
    nodeModulesCache = 'pending'

    try {
        // 使用 new Function() 间接导入，绕过 Next.js 静态分析器的 Edge Runtime 检查。
        // 运行时行为与直接 import() 完全一致，但打包器不会静态追踪这些模块。
        const dynamicImport = new Function('m', 'return import(m)') as (m: string) => Promise<unknown>
        const [fs, path] = await Promise.all([
            dynamicImport('node:fs'),
            dynamicImport('node:path'),
        ]) as [typeof import('node:fs'), typeof import('node:path')]
        // process.cwd() 同理，用 new Function 包裹避免静态分析追踪
        const getCwd = new Function('return process.cwd()') as () => string
        const resolved: NodeModules = { fs, path, cwd: getCwd() }
        nodeModulesCache = resolved
        return resolved
    } catch {
        nodeModulesCache = null
        return null
    }
}

// ─── project-name cache ───────────────────────────────────────────────
const MAX_PROJECT_NAME_CACHE = 500
const MISSING_PROJECT_TTL_MS = 10 * 60 * 1000
const MAX_BUFFERED_PROJECTS = 50
const MAX_BUFFERED_LINES_PER_PROJECT = 20
const VIRTUAL_PROJECT_IDS = new Set([
    'global-asset-hub',
    'global',
    'asset-hub',
    'system',
    'video-repaint',
])

const projectNameCache = new Map<string, string>()
const missingProjectCache = new Map<string, number>()
const pendingLookups = new Set<string>()
const activeLogRotations = new Set<string>()

function isVirtualProjectId(projectId: string): boolean {
    return VIRTUAL_PROJECT_IDS.has(projectId) || projectId.startsWith('assistant:')
}

function setBoundedCache<V>(map: Map<string, V>, key: string, value: V, maxSize: number): void {
    map.delete(key)
    map.set(key, value)
    if (map.size > maxSize) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) map.delete(oldest)
    }
}

/** Register a known projectId → projectName mapping. */
export function registerProjectName(projectId: string, projectName: string): void {
    if (projectId && projectName) {
        missingProjectCache.delete(projectId)
        setBoundedCache(projectNameCache, projectId, projectName, MAX_PROJECT_NAME_CACHE)
    }
}

/**
 * Resolve projectName from cache or DB.
 * Returns `null` if the name cannot be resolved right now.
 */
async function resolveProjectName(projectId: string): Promise<string | null> {
    if (isVirtualProjectId(projectId)) return null

    const cached = projectNameCache.get(projectId)
    if (cached) return cached

    const missingUntil = missingProjectCache.get(projectId)
    if (missingUntil && Date.now() < missingUntil) return null

    // Avoid duplicate concurrent lookups for the same projectId.
    if (pendingLookups.has(projectId)) return null
    pendingLookups.add(projectId)

    try {
        const { prisma } = await import('@/lib/prisma')
        const project = await prisma.project.findUnique({
            where: { id: projectId },
            select: { name: true },
        })
        if (project?.name) {
            setBoundedCache(projectNameCache, projectId, project.name, MAX_PROJECT_NAME_CACHE)
            return project.name
        }
        setBoundedCache(missingProjectCache, projectId, Date.now() + MISSING_PROJECT_TTL_MS, MAX_PROJECT_NAME_CACHE)
    } catch {
        // Swallow lookup errors – better to lose a log line than crash.
    } finally {
        pendingLookups.delete(projectId)
    }

    return null
}

// ─── file helpers ─────────────────────────────────────────────────────

/**
 * Sanitize a project name so it can be safely used as part of a file name.
 * Replaces characters that are invalid on macOS/Linux/Windows with '_'.
 */
function sanitizeProjectName(name: string): string {
    return name.replace(/[/\\:\0*?"<>|]/g, '_').trim() || 'unknown'
}

async function appendLineAsync(filePath: string, line: string): Promise<void> {
    const modules = await getNodeModules()
    if (!modules) return

    try {
        const dir = modules.path.dirname(filePath)
        await modules.fs.promises.mkdir(dir, { recursive: true })
        await modules.fs.promises.appendFile(filePath, line + '\n')
        // 写入后异步检查是否需要清理（fire-and-forget）
        void maybeCleanupProjectLog(filePath)
    } catch (err) {
        // Do not propagate, but surface so file-write failures are visible.
        console.error('[file-writer] Failed to write log line to', filePath, err)
    }
}

function buildLogFilePath(modules: NodeModules, prefix: string, projectName: string): string {
    const fileName = `${prefix}_${sanitizeProjectName(projectName)}.log`
    return modules.path.join(modules.cwd, 'logs', fileName)
}

// ─── 24h cleanup helpers ─────────────────────────────────────────────

const PROJECT_LOG_MAX_BYTES = 2 * 1024 * 1024 // 2 MB 触发清理
const LOG_RETENTION_MS = 24 * 60 * 60 * 1000   // 保留 24 小时

/**
 * 从日志内容中过滤掉 24 小时前的行。
 * 每行是 JSON，通过 "ts" 字段判断时间。
 */
function filterRecentLines(content: string): string {
    const cutoff = Date.now() - LOG_RETENTION_MS
    const lines = content.split('\n')
    const kept = lines.filter((line) => {
        if (!line.trim()) return false
        try {
            const parsed = JSON.parse(line) as { ts?: string }
            if (parsed.ts) {
                return new Date(parsed.ts).getTime() >= cutoff
            }
        } catch {
            // 非 JSON 行（如分隔符）保留
        }
        return true
    })
    return kept.join('\n')
}

/**
 * 若项目日志文件超过阈值，清理 24 小时前的内容。
 */
async function maybeCleanupProjectLog(filePath: string): Promise<void> {
    if (activeLogRotations.has(filePath)) return
    const modules = await getNodeModules()
    if (!modules) return
    activeLogRotations.add(filePath)
    try {
        const stat = await modules.fs.promises.stat(filePath)
        if (stat.size <= PROJECT_LOG_MAX_BYTES) return
        const content = await modules.fs.promises.readFile(filePath, 'utf-8')
        const cleaned = filterRecentLines(content)
        await modules.fs.promises.writeFile(filePath, cleaned + '\n')
    } catch {
        // 文件不存在或读写失败，忽略
    } finally {
        activeLogRotations.delete(filePath)
    }
}

// ─── prefix mapping ──────────────────────────────────────────────────

function getPrefix(module?: string): string {
    if (module && module.startsWith('worker')) return 'Internal'
    return 'admin'
}

// ─── buffered events ─────────────────────────────────────────────────
// When a log event arrives before the project name is resolved we buffer
// it so it can be flushed once the name becomes available.
const bufferedLines = new Map<string, string[]>()

async function flushBuffer(projectId: string, projectName: string): Promise<void> {
    const lines = bufferedLines.get(projectId)
    if (!lines || lines.length === 0) return
    bufferedLines.delete(projectId)

    const modules = await getNodeModules()
    if (!modules) return

    for (const entry of lines) {
        // The prefix was stored as a "|" delimited header: "prefix|json"
        const sepIdx = entry.indexOf('|')
        if (sepIdx === -1) continue
        const prefix = entry.slice(0, sepIdx)
        const json = entry.slice(sepIdx + 1)
        const filePath = buildLogFilePath(modules, prefix, projectName)
        void appendLineAsync(filePath, json)
    }
}

// ─── public API ──────────────────────────────────────────────────────

/**
 * Write a log line to the appropriate project log file.
 *
 * This function is fire-and-forget – the returned promise should be
 * `void`-ed by the caller.
 */
export async function writeLogToProjectFile(
    line: string,
    projectId: string | undefined,
    module: string | undefined,
): Promise<void> {
    if (isEdgeOrBrowser()) return
    if (!projectId || isVirtualProjectId(projectId)) return

    const prefix = getPrefix(module)

    // Fast path – projectName already cached
    const cachedName = projectNameCache.get(projectId)
    if (cachedName) {
        const modules = await getNodeModules()
        if (!modules) return
        const filePath = buildLogFilePath(modules, prefix, cachedName)
        void appendLineAsync(filePath, line)
        return
    }

    // Slow path – resolve asynchronously
    const projectName = await resolveProjectName(projectId)
    if (projectName) {
        // Flush anything that was buffered while we were resolving
        void flushBuffer(projectId, projectName)
        const modules = await getNodeModules()
        if (!modules) return
        const filePath = buildLogFilePath(modules, prefix, projectName)
        void appendLineAsync(filePath, line)
        return
    }

    // Skip buffering permanently missing project IDs to prevent unbounded heap growth
    const missingUntil = missingProjectCache.get(projectId)
    if (missingUntil && Date.now() < missingUntil) return

    // Name not yet available – buffer with strict bounds
    const buf = bufferedLines.get(projectId) || []
    if (buf.length < MAX_BUFFERED_LINES_PER_PROJECT) {
        buf.push(`${prefix}|${line}`)
        setBoundedCache(bufferedLines, projectId, buf, MAX_BUFFERED_PROJECTS)
    }
}

/**
 * Called when a project name becomes available to flush any buffered
 * log events for that project.
 */
export function onProjectNameAvailable(projectId: string, projectName: string): void {
    registerProjectName(projectId, projectName)
    void flushBuffer(projectId, projectName)
}

// ─── global log writer ──────────────────────────────────────────────

const GLOBAL_LOG_MAX_BYTES = 10 * 1024 * 1024 // 10 MB

/**
 * Write a log line to the global `app.log` file.
 * Automatically rotates asynchronously without blocking the event loop.
 */
export async function writeGlobalLogLine(line: string): Promise<void> {
    if (isEdgeOrBrowser()) return
    const modules = await getNodeModules()
    if (!modules) return

    const filePath = modules.path.join(modules.cwd, 'logs', 'app.log')
    try {
        await modules.fs.promises.mkdir(modules.path.dirname(filePath), { recursive: true })
        await modules.fs.promises.appendFile(filePath, line + '\n')

        if (!activeLogRotations.has(filePath)) {
            activeLogRotations.add(filePath)
            void (async () => {
                try {
                    const stat = await modules.fs.promises.stat(filePath)
                    if (stat.size > GLOBAL_LOG_MAX_BYTES) {
                        const content = await modules.fs.promises.readFile(filePath, 'utf-8')
                        const lines = content.split('\n')
                        const half = Math.floor(lines.length / 2)
                        await modules.fs.promises.writeFile(filePath, lines.slice(half).join('\n'))
                    }
                } catch {
                    // Ignore transient rotation errors
                } finally {
                    activeLogRotations.delete(filePath)
                }
            })()
        }
    } catch (err) {
        console.error('[file-writer] Failed to write global log line', err)
    }
}

// ─── log file access (for download API) ─────────────────────────────

export interface LogFileInfo {
    name: string
    sizeBytes: number
    modifiedAt: string
}

/**
 * List all log files in the logs directory.
 */
export async function getLogFilesList(): Promise<LogFileInfo[]> {
    if (isEdgeOrBrowser()) return []
    const modules = await getNodeModules()
    if (!modules) return []

    const logsDir = modules.path.join(modules.cwd, 'logs')
    try {
        const files = modules.fs.readdirSync(logsDir)
        return files
            .filter((f: string) => f.endsWith('.log'))
            .map((f: string) => {
                const stat = modules.fs.statSync(modules.path.join(logsDir, f))
                return {
                    name: f,
                    sizeBytes: stat.size,
                    modifiedAt: stat.mtime.toISOString(),
                }
            })
            .sort((a: LogFileInfo, b: LogFileInfo) => b.modifiedAt.localeCompare(a.modifiedAt))
    } catch {
        return []
    }
}

/**
 * Read and concatenate all log files into a single string for download.
 */
export async function readAllLogs(): Promise<string> {
    if (isEdgeOrBrowser()) return ''
    const modules = await getNodeModules()
    if (!modules) return ''

    const logsDir = modules.path.join(modules.cwd, 'logs')
    try {
        const files = modules.fs.readdirSync(logsDir)
            .filter((f: string) => f.endsWith('.log'))
            .sort()
        const sections: string[] = []
        for (const f of files) {
            const content = modules.fs.readFileSync(modules.path.join(logsDir, f), 'utf-8')
            sections.push(`\n========== ${f} ==========\n${content}`)
        }
        return sections.join('\n')
    } catch {
        return ''
    }
}
/**
 * 清理所有项目日志文件中 24 小时前的内容。
 * 供 watchdog 定期调用（建议每小时一次）。
 */
export async function cleanupAllProjectLogs(): Promise<void> {
    if (isEdgeOrBrowser()) return
    const modules = await getNodeModules()
    if (!modules) return

    const logsDir = modules.path.join(modules.cwd, 'logs')
    try {
        const files = modules.fs.readdirSync(logsDir)
        for (const f of files) {
            if (!f.endsWith('.log') || f === 'app.log') continue
            const filePath = modules.path.join(logsDir, f)
            try {
                const content = modules.fs.readFileSync(filePath, 'utf-8')
                const cleaned = filterRecentLines(content)
                modules.fs.writeFileSync(filePath, cleaned + '\n')
            } catch {
                // 单个文件失败不影响其他
            }
        }
    } catch {
        // logs 目录不存在等情况，忽略
    }
}
