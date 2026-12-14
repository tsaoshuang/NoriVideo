const MAX_NAME = 40
const MAX_SCRIPT_NAME = 16

export interface AutoWorkNameInput {
  typed?: string | null
  videoTitle?: string | null
  script?: string | null
  now?: Date
}

export function resolveAutoWorkName(input: AutoWorkNameInput): string {
  const typed = input.typed?.trim()
  if (typed) return typed.slice(0, MAX_NAME)

  const video = input.videoTitle?.replace(/\.[a-z0-9]{2,5}$/i, '').trim()
  if (video) return video.slice(0, MAX_NAME)

  const firstLine = input.script
    ?.split(/\r?\n/)
    .map((line) => line.replace(/^[\s#【\[（(]+|[\s】\]）)：:]+$/g, '').trim())
    .find(Boolean)
  if (firstLine) return firstLine.slice(0, MAX_SCRIPT_NAME)

  const date = input.now ?? new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `新视频 ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
