import { NextRequest } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { workflowJson } from '@/lib/batch-workflow/workflow-response'
import { extractScriptTextFromFile } from '@/lib/script-file-extract'

export const POST = apiHandler(async (request: NextRequest) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth

  const formData = await request.formData()
  const file = formData.get('file') ?? formData.get('scriptFile')
  if (!(file instanceof File)) {
    throw new ApiError('INVALID_PARAMS', {
      code: 'SCRIPT_FILE_REQUIRED',
      field: 'file',
      message: '请上传需要解析的剧本文件（.txt / .md / .srt / .docx / .pdf）。',
    })
  }

  const text = await extractScriptTextFromFile(file, { field: 'file' })
  return workflowJson(auth.session, {
    text,
    fileName: file.name,
    length: text.length,
  })
})
