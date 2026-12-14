import { TASK_EVENT_TYPE, TASK_TYPE } from './types'

const TASK_TYPE_LABELS: Record<string, string> = {
  [TASK_TYPE.IMAGE_PANEL]: 'progress.taskType.imagePanel',
  [TASK_TYPE.IMAGE_CHARACTER]: 'progress.taskType.imageCharacter',
  [TASK_TYPE.IMAGE_LOCATION]: 'progress.taskType.imageLocation',
  [TASK_TYPE.VIDEO_PANEL]: 'progress.taskType.videoPanel',
  [TASK_TYPE.LIP_SYNC]: 'progress.taskType.lipSync',
  [TASK_TYPE.VOICE_LINE]: 'progress.taskType.voiceLine',
  [TASK_TYPE.VOICE_DESIGN]: 'progress.taskType.voiceDesign',
  [TASK_TYPE.ASSET_HUB_VOICE_DESIGN]: 'progress.taskType.assetHubVoiceDesign',
  [TASK_TYPE.REGENERATE_STORYBOARD_TEXT]: 'progress.taskType.regenerateStoryboardText',
  [TASK_TYPE.INSERT_PANEL]: 'progress.taskType.insertPanel',
  [TASK_TYPE.PANEL_VARIANT]: 'progress.taskType.panelVariant',
  [TASK_TYPE.MODIFY_ASSET_IMAGE]: 'progress.taskType.modifyAssetImage',
  [TASK_TYPE.REGENERATE_GROUP]: 'progress.taskType.regenerateGroup',
  [TASK_TYPE.ASSET_HUB_IMAGE]: 'progress.taskType.assetHubImage',
  [TASK_TYPE.ASSET_HUB_MODIFY]: 'progress.taskType.assetHubModify',
  [TASK_TYPE.TOOLBOX_IMAGE]: 'progress.taskType.toolboxImage',
  [TASK_TYPE.TOOLBOX_VIDEO]: 'progress.taskType.toolboxVideo',
  [TASK_TYPE.TOOLBOX_AUDIO]: 'progress.taskType.toolboxAudio',
  [TASK_TYPE.TOOLBOX_MODEL_3D]: 'progress.taskType.toolboxModel3D',
  [TASK_TYPE.CANVAS_IMAGE_OPERATION]: 'progress.taskType.canvasImageOperation',
  [TASK_TYPE.CANVAS_VIDEO_OPERATION]: 'progress.taskType.canvasVideoOperation',
  [TASK_TYPE.CANVAS_TEXT_GENERATION]: 'progress.taskType.canvasTextGeneration',
  [TASK_TYPE.CANVAS_STORYBOARD_PLAN]: 'progress.taskType.canvasStoryboardPlan',
  [TASK_TYPE.ANALYZE_NOVEL]: 'progress.taskType.analyzeNovel',
  [TASK_TYPE.ASSET_EXTRACTION_RUN]: 'progress.taskType.assetExtractionRun',
  [TASK_TYPE.STORY_TO_SCRIPT_RUN]: 'progress.taskType.storyToScriptRun',
  [TASK_TYPE.SCRIPT_TO_STORYBOARD_RUN]: 'progress.taskType.scriptToStoryboardRun',
  [TASK_TYPE.CLIPS_BUILD]: 'progress.taskType.clipsBuild',
  [TASK_TYPE.SCREENPLAY_CONVERT]: 'progress.taskType.screenplayConvert',
  [TASK_TYPE.VOICE_ANALYZE]: 'progress.taskType.voiceAnalyze',
  [TASK_TYPE.ANALYZE_GLOBAL]: 'progress.taskType.analyzeGlobal',
  [TASK_TYPE.AI_STORY_EXPAND]: 'progress.taskType.aiStoryExpand',
  [TASK_TYPE.AI_MODIFY_APPEARANCE]: 'progress.taskType.aiModifyAppearance',
  [TASK_TYPE.AI_MODIFY_LOCATION]: 'progress.taskType.aiModifyLocation',
  [TASK_TYPE.AI_MODIFY_PROP]: 'progress.taskType.aiModifyProp',
  [TASK_TYPE.AI_MODIFY_SHOT_PROMPT]: 'progress.taskType.aiModifyShotPrompt',
  [TASK_TYPE.ANALYZE_SHOT_VARIANTS]: 'progress.taskType.analyzeShotVariants',
  [TASK_TYPE.AI_CREATE_CHARACTER]: 'progress.taskType.aiCreateCharacter',
  [TASK_TYPE.AI_CREATE_LOCATION]: 'progress.taskType.aiCreateLocation',
  [TASK_TYPE.REFERENCE_TO_CHARACTER]: 'progress.taskType.referenceToCharacter',
  [TASK_TYPE.CHARACTER_PROFILE_CONFIRM]: 'progress.taskType.characterProfileConfirm',
  [TASK_TYPE.CHARACTER_PROFILE_BATCH_CONFIRM]: 'progress.taskType.characterProfileBatchConfirm',
  [TASK_TYPE.EPISODE_SPLIT_LLM]: 'progress.taskType.episodeSplitLlm',
  [TASK_TYPE.ASSET_HUB_AI_DESIGN_CHARACTER]: 'progress.taskType.assetHubAiDesignCharacter',
  [TASK_TYPE.ASSET_HUB_AI_DESIGN_LOCATION]: 'progress.taskType.assetHubAiDesignLocation',
  [TASK_TYPE.ASSET_HUB_AI_MODIFY_CHARACTER]: 'progress.taskType.assetHubAiModifyCharacter',
  [TASK_TYPE.ASSET_HUB_AI_MODIFY_LOCATION]: 'progress.taskType.assetHubAiModifyLocation',
  [TASK_TYPE.ASSET_HUB_AI_MODIFY_PROP]: 'progress.taskType.assetHubAiModifyProp',
  [TASK_TYPE.ASSET_HUB_REFERENCE_TO_CHARACTER]: 'progress.taskType.assetHubReferenceToCharacter',
  [TASK_TYPE.SUPER_AGENT_EXECUTE]: 'progress.taskType.superAgentExecute',
  [TASK_TYPE.EXPORT_DELIVERY]: 'progress.taskType.exportDelivery',
  [TASK_TYPE.WORKFLOW_EXPORT]: 'progress.taskType.exportDelivery',
}

const STAGE_LABELS: Record<string, string> = {
  received: 'progress.stage.received',
  generate_character_image: 'progress.stage.generateCharacterImage',
  generate_location_image: 'progress.stage.generateLocationImage',
  generate_panel_candidate: 'progress.stage.generatePanelCandidate',
  generate_panel_video: 'progress.stage.generatePanelVideo',
  generate_voice_submit: 'progress.stage.generateVoiceSubmit',
  generate_voice_persist: 'progress.stage.generateVoicePersist',
  generate_toolbox_audio: 'progress.stage.generateToolboxAudio',
  persist_toolbox_audio: 'progress.stage.persistToolboxAudio',
  voice_design_submit: 'progress.stage.voiceDesignSubmit',
  voice_design_done: 'progress.stage.voiceDesignDone',
  submit_lip_sync: 'progress.stage.submitLipSync',
  persist_lip_sync: 'progress.stage.persistLipSync',
  storyboard_clip: 'progress.stage.storyboardClip',
  regenerate_storyboard_prepare: 'progress.stage.regenerateStoryboardPrepare',
  regenerate_storyboard_persist: 'progress.stage.regenerateStoryboardPersist',
  asset_extraction_prepare: 'progress.stage.assetExtractionPrepare',
  asset_extraction_analyze: 'progress.stage.assetExtractionAnalyze',
  asset_extraction_merge: 'progress.stage.assetExtractionMerge',
  asset_extraction_refine: 'progress.stage.assetExtractionRefine',
  asset_extraction_persist: 'progress.stage.assetExtractionPersist',
  asset_extraction_done: 'progress.stage.assetExtractionDone',
  story_to_script_prepare: 'progress.stage.storyToScriptPrepare',
  story_to_script_step: 'progress.stage.storyToScriptStep',
  story_to_script_persist: 'progress.stage.storyToScriptPersist',
  story_to_script_persist_done: 'progress.stage.storyToScriptPersistDone',
  script_to_storyboard_prepare: 'progress.stage.scriptToStoryboardPrepare',
  script_to_storyboard_step: 'progress.stage.scriptToStoryboardStep',
  script_to_storyboard_persist: 'progress.stage.scriptToStoryboardPersist',
  script_to_storyboard_persist_done: 'progress.stage.scriptToStoryboardPersistDone',
  ai_story_expand_prepare: 'progress.stage.aiStoryExpandPrepare',
  ai_story_expand_done: 'progress.stage.aiStoryExpandDone',
  insert_panel_generate_text: 'progress.stage.insertPanelGenerateText',
  insert_panel_persist: 'progress.stage.insertPanelPersist',
  polling_external: 'progress.stage.pollingExternal',
  enqueue_failed: 'progress.stage.enqueueFailed',
  llm_proxy_submit: 'progress.stage.llmProxySubmit',
  llm_proxy_execute: 'progress.stage.llmProxyExecute',
  llm_proxy_persist: 'progress.stage.llmProxyPersist',
  super_agent_execute: 'progress.stage.superAgentExecute',
  export_collecting: 'progress.stage.exportCollecting',
  export_manifest_ready: 'progress.stage.exportManifestReady',
  export_recorded: 'progress.stage.exportRecorded',
  canvas_operation_download: 'progress.stage.canvasOperationDownload',
  canvas_operation_process: 'progress.stage.canvasOperationProcess',
  canvas_operation_upload: 'progress.stage.canvasOperationUpload',
  canvas_operation_persist: 'progress.stage.canvasOperationPersist',
  canvas_text_prepare: 'progress.stage.canvasTextPrepare',
  canvas_text_generate: 'progress.stage.canvasTextGenerate',
  canvas_text_done: 'progress.stage.canvasTextDone',
  canvas_storyboard_prepare: 'progress.stage.canvasStoryboardPrepare',
  canvas_storyboard_plan: 'progress.stage.canvasStoryboardPlan',
  canvas_storyboard_done: 'progress.stage.canvasStoryboardDone',
  model3d_prepare: 'progress.stage.model3dPrepare',
  model3d_submit: 'progress.stage.model3dSubmit',
  model3d_generate: 'progress.stage.model3dGenerate',
  model3d_download: 'progress.stage.model3dDownload',
  model3d_persist: 'progress.stage.model3dPersist',
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function getTaskTypeLabel(taskType?: string | null) {
  if (!taskType) return 'progress.taskType.generic'
  return TASK_TYPE_LABELS[taskType] || 'progress.taskType.generic'
}

export function getTaskStageLabel(stage?: string | null) {
  if (!stage) return null
  return STAGE_LABELS[stage] || stage
}

export function buildTaskProgressMessage(params: {
  eventType?: string | null
  taskType?: string | null
  progress?: number | null
  payload?: Record<string, unknown> | null
}) {
  const payloadMessage = asString(params.payload?.message)
  if (payloadMessage) return payloadMessage

  const stage = asString(params.payload?.stage)
  const stageLabel = getTaskStageLabel(stage)

  if (params.eventType === TASK_EVENT_TYPE.CREATED) {
    return 'progress.runtime.taskCreated'
  }
  if (params.eventType === TASK_EVENT_TYPE.PROCESSING) {
    return stageLabel || 'progress.runtime.taskStarted'
  }
  if (params.eventType === TASK_EVENT_TYPE.COMPLETED) {
    return 'progress.runtime.taskCompleted'
  }
  if (params.eventType === TASK_EVENT_TYPE.FAILED) {
    return 'progress.runtime.taskFailed'
  }

  return stageLabel || 'progress.runtime.taskProcessing'
}
