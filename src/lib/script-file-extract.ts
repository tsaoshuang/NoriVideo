import { inflateSync } from 'node:zlib'
import mammoth from 'mammoth'
import { ApiError } from '@/lib/api-errors'

export const DEFAULT_SCRIPT_FILE_MAX_BYTES = 10 * 1024 * 1024
export const DEFAULT_SCRIPT_TEXT_MAX_LENGTH = 200_000

function decodePdfLiteral(value: string): string {
  return value
    .replace(/\\([nrtbf()\\])/g, (_, ch: string) => {
      if (ch === 'n') return '\n'
      if (ch === 'r') return '\r'
      if (ch === 't') return '\t'
      if (ch === 'b') return '\b'
      if (ch === 'f') return '\f'
      return ch
    })
    .replace(/\\([0-7]{1,3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))
}

function extractPdfTextFromSource(source: string): string {
  const chunks: string[] = []
  for (const match of source.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj/g)) {
    chunks.push(decodePdfLiteral(match[0].replace(/\)\s*Tj$/, '').slice(1)))
  }
  for (const match of source.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
    const segment = match[1]
    for (const part of segment.matchAll(/\((?:\\.|[^\\)])*\)/g)) {
      chunks.push(decodePdfLiteral(part[0].slice(1, -1)))
    }
  }
  return chunks.join('\n')
}

function extractPdfStreams(buffer: Buffer): string[] {
  const source = buffer.toString('latin1')
  const streams: string[] = [source]
  const streamPattern = /(<<[\s\S]{0,2000}?>>)\s*stream\r?\n([\s\S]*?)\r?\nendstream/g
  for (const match of source.matchAll(streamPattern)) {
    const dictionary = match[1]
    const raw = Buffer.from(match[2], 'latin1')
    if (!dictionary.includes('/FlateDecode')) {
      streams.push(raw.toString('latin1'))
      continue
    }
    try {
      streams.push(inflateSync(raw).toString('latin1'))
    } catch {
      // Ignore streams we cannot inflate; other streams may still contain text.
    }
  }
  return streams
}

export function normalizeExtractedScriptText(text: string): string {
  return text
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function extractPdfText(buffer: Buffer): string {
  const text = normalizeExtractedScriptText(extractPdfStreams(buffer).map(extractPdfTextFromSource).join('\n'))
  if (!text) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_UNREADABLE',
      field: 'scriptFile',
      message: '无法从该 PDF 提取文本；请上传文本型 PDF，或先转换为 txt/docx。',
    })
  }
  return text
}

/**
 * Extracts normalized plain text from uploaded `.txt`, `.md`, `.srt`, `.text`, `.docx`, or text-based `.pdf` files.
 */
export async function extractScriptTextFromFile(
  file: File,
  options?: {
    maxBytes?: number
    maxLength?: number
    field?: string
  },
): Promise<string> {
  const maxBytes = options?.maxBytes ?? DEFAULT_SCRIPT_FILE_MAX_BYTES
  const maxLength = options?.maxLength ?? DEFAULT_SCRIPT_TEXT_MAX_LENGTH
  const field = options?.field ?? 'scriptFile'

  if (file.size > maxBytes) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_TOO_LARGE',
      field,
      limit: maxBytes,
      message: 'Script file is too large',
    })
  }

  const name = file.name.toLowerCase()
  const buffer = Buffer.from(await file.arrayBuffer())
  let text = ''
  if (
    name.endsWith('.txt')
    || name.endsWith('.md')
    || name.endsWith('.srt')
    || name.endsWith('.text')
    || file.type.startsWith('text/')
  ) {
    text = buffer.toString('utf8')
  } else if (
    name.endsWith('.docx')
    || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer })
    text = result.value
  } else if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    text = extractPdfText(buffer)
  } else {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_TYPE_UNSUPPORTED',
      field,
      message: '仅支持导入 .txt / .md / .srt / .docx / .pdf 剧本文件',
    })
  }

  const normalized = normalizeExtractedScriptText(text)
  if (!normalized) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_EMPTY',
      field,
      message: '所选剧本文件内容为空',
    })
  }
  if (normalized.length > maxLength) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'FIELD_TOO_LONG',
      field,
      limit: maxLength,
      message: `${field} is too long`,
    })
  }
  return normalized
}
