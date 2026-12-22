export const SCRIPT_FILE_ACCEPT =
  '.txt,.md,.srt,.text,.docx,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const PLAIN_TEXT_EXTS = new Set(['txt', 'md', 'srt', 'text'])
const SERVER_EXTRACT_EXTS = new Set(['docx', 'pdf'])

export const SCRIPT_FILE_CLIENT_MAX_BYTES = 10 * 1024 * 1024

/**
 * Reads a script file in the browser: plain text files are read directly,
 * while `.docx` and text-based `.pdf` files are extracted via the server endpoint.
 */
export async function readScriptFileInBrowser(file: File): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  const isPlain = PLAIN_TEXT_EXTS.has(ext) || file.type.startsWith('text/')
  const isServerExtract =
    SERVER_EXTRACT_EXTS.has(ext) ||
    file.type === 'application/pdf' ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

  if (!isPlain && !isServerExtract) {
    throw new Error('仅支持导入 .txt / .md / .srt / .docx / .pdf 剧本文件')
  }
  if (file.size > SCRIPT_FILE_CLIENT_MAX_BYTES) {
    throw new Error('剧本文件过大（最大支持 10 MB）')
  }

  if (isPlain) {
    const content = (await file.text()).trim()
    if (!content) {
      throw new Error('所选剧本文件内容为空')
    }
    return content
  }

  const formData = new FormData()
  formData.append('file', file)
  const response = await fetch('/api/batch-workflow/extract-script-text', {
    method: 'POST',
    body: formData,
  })
  const payload = (await response.json().catch(() => null)) as
    | { text?: string; error?: string | { message?: string }; message?: string }
    | null

  if (!response.ok) {
    const msg =
      (typeof payload?.error === 'string' ? payload.error : payload?.error?.message) ||
      payload?.message ||
      '读取剧本文件失败，请直接粘贴文本或重试'
    throw new Error(msg)
  }

  const content = (payload?.text || '').trim()
  if (!content) {
    throw new Error('所选剧本文件内容为空')
  }
  return content
}
