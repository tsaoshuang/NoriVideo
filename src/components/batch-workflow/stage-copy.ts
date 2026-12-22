import type { BatchRunMode } from '@/lib/batch-workflow/types'

export const SIMPLE_RUN_MODE_LABEL: Record<BatchRunMode, string> = {
  gated: '分段进行',
  auto: '一键成片',
}

export const SIMPLE_CTA_LABEL: Record<string, string> = {
  '一键全流程运行': SIMPLE_RUN_MODE_LABEL.auto,
  '全流程运行中…': '运行中…',
}

export const SOURCE_COPY = {
  heroTitle: '做一条同款视频',
  dropzone: '拖入参考视频',
  dropzoneActive: '松手上传',
  uploading: '上传中…',
  scriptPlaceholder: '粘贴剧本正文，或点击「导入剧本文件」上传 .txt / .md / .srt / .docx / .pdf',
  pick: '上传视频',
  library: '资产库',
  script: '上传剧本',
  scriptImportFile: '导入剧本文件',
  scriptImportError: '仅支持导入 .txt / .md / .srt / .docx / .pdf 剧本文件（≤ 10 MB）',
  useVideo: '改用上传视频',
  replace: '换一个',
  invalidFile: '只支持视频文件',
  uploadFailed: '上传失败，再试一次',
} as const

export const CREATE_COPY = {
  title: '创建作品',
  modeWorkflow: '视频工作流',
  modeCanvas: '无限画布',
  modeWorkflowCaption: '给一条参考视频，5 步做出同款',
  modeCanvasCaption: '自由摆放，想到哪做到哪',
  legacy: '传统剧集工作台',
  backToModern: '返回视频工作流',
  name: '名称',
  ratio: '画幅',
  more: '高级设置',
  template: '工作流类型',
  rewriteStyle: '改编风格',
  runMode: '执行方式',
  resolution: '清晰度',
  models: '模型',
  modelsAuto: '自动',
  team: '团队分工',
  cancel: '取消',
  submit: '创建',
  submitCanvas: '创建并进入画布',
  uploadingHint: '视频传完就能创建',
} as const
