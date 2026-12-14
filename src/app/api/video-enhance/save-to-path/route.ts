import { mkdir, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { NextRequest, NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { getWorkspaceActor } from '@/lib/collaboration/access'
import { prisma } from '@/lib/prisma'
import { getObjectBuffer, toFetchableUrl } from '@/lib/storage'
import { safeFetch } from '@/lib/security/safe-fetch'

export const runtime = 'nodejs'

type SaveRequestBody = {
  taskIds?: unknown
  directoryPath?: unknown
}

const MAX_BATCH_SAVE_COUNT = 100

function sanitizeFileName(value: string): string {
  return value.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ') || 'enhanced-video.mp4'
}

function resultFileName(name: string): string {
  const rawName = name.split('?')[0] || 'enhanced-video'
  const withoutExt = rawName.replace(/\.[a-z0-9]{2,5}$/i, '')
  return `${sanitizeFileName(withoutExt)}-enhanced.mp4`
}

function makeUniqueFileName(fileName: string, usedNames: Set<string>): string {
  const normalized = sanitizeFileName(fileName)
  const extensionIndex = normalized.lastIndexOf('.')
  const baseName = extensionIndex > 0 ? normalized.slice(0, extensionIndex) : normalized
  const extension = extensionIndex > 0 ? normalized.slice(extensionIndex) : ''
  let candidate = normalized
  let index = 2
  while (usedNames.has(candidate)) {
    candidate = `${baseName}-${index}${extension}`
    index += 1
  }
  usedNames.add(candidate)
  return candidate
}

function readResultVideoUrl(result: unknown): string | null {
  if (!result || Array.isArray(result) || typeof result !== 'object') return null
  const value = (result as { videoUrl?: unknown }).videoUrl
  return typeof value === 'string' && value ? value : null
}

async function resolveAllowedRootDir(): Promise<string> {
  const configuredRoot = process.env.VIDEO_ENHANCE_DEFAULT_DOWNLOAD_DIR?.trim()
  if (!configuredRoot) {
    throw new ApiError('FORBIDDEN', { message: '未配置允许的本地下载根目录（VIDEO_ENHANCE_DEFAULT_DOWNLOAD_DIR）。' })
  }
  const expanded = configuredRoot === '~' || configuredRoot.startsWith('~/')
    ? path.join(os.homedir(), configuredRoot.slice(2))
    : configuredRoot
  const resolved = path.resolve(expanded)
  if (!path.isAbsolute(resolved)) {
    throw new ApiError('FORBIDDEN', { message: '本地下载根目录配置无效。' })
  }
  await mkdir(resolved, { recursive: true })
  return await realpath(resolved)
}

async function resolveExistingAncestorRealpath(targetPath: string): Promise<string> {
  let cursor = targetPath
  while (true) {
    try {
      return await realpath(cursor)
    } catch {
      const parent = path.dirname(cursor)
      if (parent === cursor) return cursor
      cursor = parent
    }
  }
}

async function normalizeDirectoryPath(value: unknown): Promise<string> {
  if (typeof value !== 'string') {
    throw new ApiError('INVALID_PARAMS', { message: '请填写下载目录路径' })
  }

  const trimmed = value.trim()
  if (!trimmed) {
    throw new ApiError('INVALID_PARAMS', { message: '请填写下载目录路径' })
  }
  if (trimmed.includes('\0')) {
    throw new ApiError('INVALID_PARAMS', { message: '下载目录路径无效' })
  }

  const allowedRoot = await resolveAllowedRootDir()
  const expanded = trimmed === '~' || trimmed.startsWith('~/')
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed
  const resolved = path.resolve(allowedRoot, expanded)

  if (!path.isAbsolute(resolved)) {
    throw new ApiError('INVALID_PARAMS', { message: '下载目录路径必须是绝对路径' })
  }
  if (resolved !== allowedRoot && !resolved.startsWith(`${allowedRoot}${path.sep}`)) {
    throw new ApiError('FORBIDDEN', { message: '下载目录超出服务器允许的保存根目录范围。' })
  }
  const ancestorReal = await resolveExistingAncestorRealpath(resolved)
  if (ancestorReal !== allowedRoot && !ancestorReal.startsWith(`${allowedRoot}${path.sep}`)) {
    throw new ApiError('FORBIDDEN', { message: '下载目录符号链接超出允许的保存根目录范围。' })
  }

  return resolved
}

function normalizeTaskIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new ApiError('INVALID_PARAMS', { message: '请选择要下载的任务' })
  }

  const taskIds = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
  const uniqueTaskIds = Array.from(new Set(taskIds))

  if (uniqueTaskIds.length === 0) {
    throw new ApiError('INVALID_PARAMS', { message: '请选择要下载的任务' })
  }
  if (uniqueTaskIds.length > MAX_BATCH_SAVE_COUNT) {
    throw new ApiError('INVALID_PARAMS', { message: `单次最多保存 ${MAX_BATCH_SAVE_COUNT} 个结果` })
  }
  if (uniqueTaskIds.some((taskId) => !/^[A-Za-z0-9._:-]+$/.test(taskId))) {
    throw new ApiError('INVALID_PARAMS', { message: '任务 ID 无效' })
  }

  return uniqueTaskIds
}

async function readResultBuffer(record: {
  resultStorageKey: string | null
  resultVideoUrl: string | null
  result: unknown
}): Promise<Buffer> {
  if (record.resultStorageKey) return await getObjectBuffer(record.resultStorageKey)

  const resultVideoUrl = record.resultVideoUrl || readResultVideoUrl(record.result)
  if (!resultVideoUrl) {
    throw new Error('增强结果文件不存在或尚未完成归档')
  }

  const targetUrl = toFetchableUrl(resultVideoUrl)
  if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
    throw new Error('增强结果文件来源无效')
  }
  const response = await safeFetch(targetUrl, { timeoutMs: 120_000 })
  if (!response.ok) {
    throw new Error(`读取增强结果失败：HTTP ${response.status}`)
  }

  return Buffer.from(await response.arrayBuffer())
}

export const POST = apiHandler(async (request: NextRequest) => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult
  if (process.env.NORI_ALLOW_LOCAL_DISK_SAVE !== 'true') {
    throw new ApiError('FORBIDDEN', { message: '在线服务不支持写入服务器本地路径，请直接使用浏览器下载。' })
  }
  const { session } = authResult
  const actor = getWorkspaceActor(session)
  if (!actor.isManagement) {
    throw new ApiError('FORBIDDEN', { message: '仅工作区管理员可使用服务器本地目录保存功能。' })
  }
  const body = await request.json().catch(() => ({})) as SaveRequestBody
  const taskIds = normalizeTaskIds(body.taskIds)
  const directoryPath = await normalizeDirectoryPath(body.directoryPath)

  const records = await prisma.videoEnhanceTask.findMany({
    where: {
      userId: session.user.id,
      mediaKitTaskId: { in: taskIds },
      status: 'completed',
    },
    select: {
      mediaKitTaskId: true,
      name: true,
      result: true,
      resultStorageKey: true,
      resultVideoUrl: true,
    },
  })
  const recordByTaskId = new Map(records.map((record) => [record.mediaKitTaskId, record]))
  if (records.length > 0) {
    await mkdir(directoryPath, { recursive: true })
  }
  const usedNames = new Set<string>()
  const saved: Array<{ taskId: string; fileName: string; filePath: string; bytes: number }> = []
  const failed: Array<{ taskId: string; name?: string; error: string }> = []

  for (const taskId of taskIds) {
    const record = recordByTaskId.get(taskId)
    if (!record) {
      failed.push({ taskId, error: '未找到已完成的增强任务' })
      continue
    }

    try {
      const buffer = await readResultBuffer(record)
      const fileName = makeUniqueFileName(resultFileName(record.name), usedNames)
      const filePath = path.join(directoryPath, fileName)
      await writeFile(filePath, buffer)
      saved.push({ taskId, fileName, filePath, bytes: buffer.length })
    } catch (error) {
      failed.push({
        taskId,
        name: record.name,
        error: error instanceof Error ? error.message : '保存失败',
      })
    }
  }

  return NextResponse.json({
    success: saved.length > 0,
    directoryPath,
    savedCount: saved.length,
    failedCount: failed.length,
    saved,
    failed,
  })
})
