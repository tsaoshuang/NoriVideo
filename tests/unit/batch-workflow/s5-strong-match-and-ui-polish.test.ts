import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  run: null as any,
  items: [] as any[],
  materials: [] as any[],
}))

const prismaMock = vi.hoisted(() => ({
  batchRun: {
    findFirst: vi.fn(async () => db.run),
    findUnique: vi.fn(async () => db.run),
    update: vi.fn(async ({ data }: any) => ({ ...db.run, ...data })),
  },
  batchItem: {
    findFirst: vi.fn(async () => db.items[0] || null),
    findUnique: vi.fn(async () => db.items[0] || null),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const target = db.items.find((item) => item.id === where.id)
      if (!target || target.revision !== where.revision) return { count: 0 }
      const { revision: _ignored, ...patch } = data
      Object.assign(target, patch, { revision: target.revision + 1 })
      return { count: 1 }
    }),
  },
  user: {
    findMany: vi.fn(async () => [{ id: 'ws-1' }]),
  },
  frameosMaterial: {
    findMany: vi.fn(async ({ where }: any) => {
      const ids = Array.isArray(where?.id?.in) ? new Set(where.id.in) : null
      const types = Array.isArray(where?.type?.in)
        ? new Set(where.type.in)
        : (typeof where?.type === 'string' ? new Set([where.type]) : null)
      return db.materials.filter((mat) => (
        (!ids || ids.has(mat.id))
        && (!types || types.has(mat.type))
      ))
    }),
  },
}))

const serviceMock = vi.hoisted(() => ({
  resolveWorkflowSkill: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/task/submitter', () => ({ submitTask: vi.fn() }))
vi.mock('@/lib/batch-workflow/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/batch-workflow/service')>()),
  resolveWorkflowSkill: serviceMock.resolveWorkflowSkill,
}))
vi.mock('@/lib/platform-services/config', () => ({
  getPlatformServiceConfigResponse: () => ({ models: [], defaults: {} }),
}))
vi.mock('@/lib/platform-services/model-selection', () => ({
  resolveModelKeyForViewer: vi.fn((_cfg: unknown, key: string) => ({
    allowed: true,
    modelKey: key,
    runtimeModelKey: key,
  })),
  listSelectableModelsForViewer: vi.fn(() => []),
}))
vi.mock('@/lib/api-config', () => ({
  getProviderConfig: vi.fn(async () => ({ apiKey: 'tr-test-key', baseUrl: 'https://tp.example.invalid' })),
  resolveModelSelection: vi.fn(async (_u: string, key: string) => ({ modelKey: key })),
}))
vi.mock('@/lib/media/outbound-image', () => ({
  normalizeToPublicImageUrlForGeneration: vi.fn(async (url: string) => `https://cdn.example.invalid/${url}`),
  normalizeReferenceImagesForGeneration: vi.fn(async (urls: string[]) => urls.map((url) => `https://cdn.example.invalid/${url}`)),
  normalizeToOriginalMediaUrl: vi.fn(async (url: string) => `https://cdn.example.invalid/${url}`),
}))
vi.mock('@/lib/storage', () => ({
  extractStorageKey: (input: string | null | undefined) => {
    if (!input) return null
    if (input.startsWith('/api/files/')) return decodeURIComponent(input.slice('/api/files/'.length))
    if (!input.startsWith('http') && !input.startsWith('/')) return input
    try {
      return new URL(input).pathname.replace(/^\/+/, '') || null
    } catch {
      return null
    }
  },
  getObjectBuffer: vi.fn(async () => null),
}))

import {
  buildStage5ShotSubmissionPlan,
  prepareStage5ShotStrongMatchReferences,
  resolveVideoCapabilitiesSummary,
  reviewBatchItemStage,
  runStageSkillTrial,
} from '@/lib/batch-workflow/executor'
import { buildTopenrouterVideoRequest } from '@/lib/providers/topenrouter/video'
import { compileSeedanceMentionPrompt, type SeedanceMentionReference } from '@/lib/novel-promotion/seedance-prompt-assets'
import { compactControlModelLabel } from '@/components/batch-workflow/workflow-client-utils'
import { WORKFLOW_STAGES, type StoryboardShotItem, type WorkflowAssetItem, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'

function makeAsset(overrides: Partial<WorkflowAssetItem> & Pick<WorkflowAssetItem, 'id' | 'kind' | 'name'>): WorkflowAssetItem {
  return {
    aliases: [],
    roleOrUsage: '',
    description: '',
    imagePrompt: '',
    aspectRatio: '3:4',
    status: 'ready',
    versions: [],
    selectedVersionIndex: 0,
    ...overrides,
  }
}

describe('S5 video prompt strong-matching alignment with Canvas (compileSeedanceMentionPrompt)', () => {
  it('aligns image appearance order, exact kinds (角色/场景/道具), voice audio separation, bare names, dialogue protection, and unbound @ cleanup', () => {
    const s3Items: WorkflowAssetItem[] = [
      makeAsset({
        id: 'char_xiaoyu',
        kind: 'character',
        name: '小宇-名牌便装',
        aliases: ['小宇', '少爷'],
        materialId: 'mat_xiaoyu',
        voiceMaterialId: 'mat_voice_xiaoyu',
      }),
      makeAsset({
        id: 'prop_car',
        kind: 'prop',
        name: '黑色豪车',
        aliases: [],
        materialId: 'mat_car',
      }),
      makeAsset({
        id: 'loc_wash',
        kind: 'location',
        name: '洗车店门前',
        aliases: [],
        materialId: 'mat_wash',
      }),
      makeAsset({
        id: 'char_customer',
        kind: 'character',
        name: '洗车顾客',
        aliases: ['少爷'], // Deliberately ambiguous shared alias with 小宇
        materialId: 'mat_customer',
      }),
      makeAsset({
        id: 'prop_bucket_unready',
        kind: 'prop',
        name: '水桶',
        aliases: [],
        status: 'pending', // No materialId yet -> unbound!
      }),
      makeAsset({
        id: 'char_dad',
        kind: 'character',
        name: '父亲',
        aliases: [],
        materialId: 'mat_dad',
      }),
    ]

    const matById = new Map([
      ['mat_xiaoyu', { id: 'mat_xiaoyu', type: 'image', title: '小宇定妆图', metadata: null, storageKey: 'img/xiaoyu.png', resultUrl: null }],
      ['mat_voice_xiaoyu', { id: 'mat_voice_xiaoyu', type: 'audio', title: '小宇-名牌便装', metadata: null, storageKey: 'audio/xiaoyu.wav', resultUrl: null }],
      ['mat_car', { id: 'mat_car', type: 'image', title: '黑色豪车', metadata: null, storageKey: 'img/car.png', resultUrl: null }],
      ['mat_wash', { id: 'mat_wash', type: 'image', title: '洗车店门前', metadata: null, storageKey: 'img/wash.png', resultUrl: null }],
      ['mat_customer', { id: 'mat_customer', type: 'image', title: '洗车顾客', metadata: null, storageKey: 'img/customer.png', resultUrl: null }],
      ['mat_dad', { id: 'mat_dad', type: 'image', title: '父亲', metadata: null, storageKey: 'img/dad.png', resultUrl: null }],
    ])

    const rawPrompt = [
      '｜镜头1｜ 0–3秒｜中景｜',
      '机位与运镜：摄影机在 @洗车店门前 侧前方，平视拍 @小宇-名牌便装，固定镜头。',
      '主体动作/表情：@黑色豪车 猛地发动驶远，@小宇-名牌便装 踢翻 @水桶，旁边的洗车顾客探出身子看热闹。',
      '【 @小宇-名牌便装 台词】（盯着驶远的车，又急又气）：“@父亲 你疯了？你把我扔洗车店！”',
      '【音效】：汽车发动声、水桶倒地声。',
    ].join('\n')

    // Notice shotReferencedAssetIds is deliberately scrambled and omits bare-mentioned 洗车顾客
    const prepared = prepareStage5ShotStrongMatchReferences({
      rawPrompt,
      shotReferencedAssetIds: ['prop_car', 'char_xiaoyu', 'prop_bucket_unready'],
      s3Items,
      matById,
      maxImages: 9,
      maxAudios: 3,
      maxVideos: 3,
      generateAudio: true,
      visualStylePrompt: '真人短剧电影级实拍质感',
    })

    // 1. Appearance order matches prompt: 洗车店门前 (1) -> 小宇-名牌便装 (2) -> 黑色豪车 (3) -> 洗车顾客 (bare, 4)
    expect(prepared.refImageEntries.map((e) => e.asset.id)).toEqual([
      'loc_wash',
      'char_xiaoyu',
      'prop_car',
      'char_customer',
    ])
    // Dialogue-only @父亲 must NEVER be bound as a visual ref
    expect(prepared.refImageEntries.some((e) => e.asset.id === 'char_dad')).toBe(false)

    // 2. Exact kinds preserved even when FrameosMaterial.metadata is null
    expect(prepared.refImageEntries.map((e) => e.kind)).toEqual(['location', 'character', 'prop', 'character'])

    // 3. Ambiguous shared alias "少爷" is NOT promoted into mentionNames (only unique alias "小宇" is)
    const xiaoyuEntry = prepared.refImageEntries.find((e) => e.asset.id === 'char_xiaoyu')!
    expect(xiaoyuEntry.mentionNames).toEqual(['小宇-名牌便装', '小宇'])
    expect(xiaoyuEntry.mentionNames).not.toContain('少爷')

    // 4. Character voice audio does NOT claim character name in mentionNames, only fallbackName
    expect(prepared.refAudioEntries).toHaveLength(1)
    expect(prepared.refAudioEntries[0].mentionNames).toEqual([])
    expect(prepared.refAudioEntries[0].fallbackName).toBe('小宇-名牌便装')

    // 5. Unbound @水桶 stripped cleanly to 水桶; visualStyle joined on a new line
    expect(prepared.prompt).not.toContain('@水桶')
    expect(prepared.prompt).toContain('踢翻 水桶')
    expect(prepared.prompt).toContain('\n画面风格：真人短剧电影级实拍质感')

    // 6. Feed exact S5 payload into Canvas's compileSeedanceMentionPrompt (same as toolbox-video-task-handler)
    const mentionReferences: SeedanceMentionReference[] = [
      ...prepared.refImageEntries.map((entry, idx) => ({
        type: 'image' as const,
        index: idx + 1,
        names: entry.mentionNames,
        fallbackNames: [entry.fallbackName],
        aliases: entry.aliases,
        kind: entry.kind,
      })),
      ...prepared.refAudioEntries.map((entry, idx) => ({
        type: 'audio' as const,
        index: idx + 1,
        names: entry.mentionNames,
        fallbackNames: [entry.fallbackName],
      })),
    ]
    const compiled = compileSeedanceMentionPrompt(prepared.prompt, mentionReferences, { mediaReferences: true })

    expect(compiled.unresolved).toEqual([])
    expect(compiled.prompt).toContain('图1（@图片1）是场景洗车店门前，后文出现 图1（洗车店门前） 时必须始终指代该资产')
    expect(compiled.prompt).toContain('图2（@图片2）是角色小宇-名牌便装，后文出现 图2（小宇-名牌便装） 时必须始终指代该资产')
    expect(compiled.prompt).toContain('图3（@图片3）是道具黑色豪车，后文出现 图3（黑色豪车） 时必须始终指代该资产')
    expect(compiled.prompt).toContain('图4（@图片4）是角色洗车顾客，后文出现 图4（洗车顾客） 时必须始终指代该资产')
    expect(compiled.prompt).toContain('音频1是小宇-名牌便装的声音')
    expect(compiled.prompt).toContain('平视拍 图2（小宇-名牌便装），固定镜头。')
    expect(compiled.prompt).toContain('旁边的图4（洗车顾客）探出身子看热闹。')
    expect(compiled.prompt).toContain('【 图2（小宇-名牌便装） 台词】（盯着驶远的车，又急又气）：“父亲 你疯了？你把我扔洗车店！”')
  })
})

describe('Control strip label compaction & strict single-row UI alignment', () => {
  it('compacts verbose provider prefixes and technical model slugs cleanly', () => {
    expect(compactControlModelLabel('OpenLux · gpt-image-2.5-sunburst')).toBe('GPT Image 2.5')
    expect(compactControlModelLabel('TopenRouter · doubao-seedance-2-5-260628')).toBe('Seedance 2.5')
    expect(compactControlModelLabel('TopenRouter · wan3.0-video')).toBe('Wan 3.0')
    expect(compactControlModelLabel('Nori · Wan 3.0')).toBe('Wan 3.0')
    expect(compactControlModelLabel('OpenLux · deepseek-v4.1-flash')).toBe('DeepSeek v4.1')
  })

  it('enforces single-row nowrap alignment and uniform 30px control geometry in batch-workflow.css', () => {
    const css = readFileSync(
      path.join(process.cwd(), 'src/components/batch-workflow/batch-workflow.css'),
      'utf8',
    )
    const stripBlock = css.slice(css.indexOf('.wf-control-strip {'), css.indexOf('.wf-ctrl-chip {'))
    expect(stripBlock).toContain('flex-wrap: nowrap;')
    expect(stripBlock).toContain('height: 44px;')

    const chipBlock = css.slice(css.indexOf('.wf-ctrl-chip {'), css.indexOf('.wf-ctrl-chip:hover {'))
    expect(chipBlock).toContain('height: 30px;')
    expect(chipBlock).toContain('white-space: nowrap;')

    const splitBlock = css.slice(css.indexOf('.wf-split-btn {'), css.indexOf('.wf-split-btn:hover,'))
    expect(splitBlock).toContain('height: 30px;')
  })
})

describe('Unified workflow video compilation (Wan 3.0, Seedance 2.5, Kling) & S3/S4 review save fidelity', () => {
  const now = '2026-12-05T12:00:00.000Z'

  beforeEach(() => {
    vi.clearAllMocks()
    db.run = null
    db.items = []
    db.materials = []
    serviceMock.resolveWorkflowSkill.mockResolvedValue({
      id: 'skill-vg',
      userId: null,
      isBuiltin: true,
      slug: 'vg-default',
      name: '默认生视频',
      track: 'short_drama_commerce',
      stage: 'video_gen',
      version: 1,
      parentSkillId: null,
      changeNote: null,
      isDefault: true,
      description: null,
      systemPrompt: '',
      fewShotExamples: [],
      outputSchema: null,
      modelPreferences: { generateAudio: true },
      qcRules: null,
      createdAt: now,
      updatedAt: now,
    } as WorkflowSkillDTO)
  })

  it('forwards negativeConstraints after 画面风格 and item-level image/audio/video refs without evicting S3 assets', async () => {
    const s3Items: WorkflowAssetItem[] = [
      makeAsset({ id: 'char_1', kind: 'character', name: '小宇', materialId: 'mat_xiaoyu' }),
      makeAsset({ id: 'loc_1', kind: 'location', name: '老院子', materialId: 'mat_yard' }),
    ]
    const matById = new Map([
      ['mat_xiaoyu', { id: 'mat_xiaoyu', type: 'image', title: '小宇', metadata: null, storageKey: 'images/xiaoyu.png', resultUrl: null }],
      ['mat_yard', { id: 'mat_yard', type: 'image', title: '老院子', metadata: null, storageKey: 'images/yard.png', resultUrl: null }],
      ['mat_style_ref', { id: 'mat_style_ref', type: 'image', title: '电影胶片参考', metadata: { assetCategory: 'other' }, storageKey: 'images/film.png', resultUrl: null }],
      ['mat_extra_img', { id: 'mat_extra_img', type: 'image', title: '溢出图片', metadata: null, storageKey: 'images/extra.png', resultUrl: null }],
      ['mat_ref_vid', { id: 'mat_ref_vid', type: 'video', title: '运镜参考', metadata: null, storageKey: 'video/cam.mp4', resultUrl: null }],
      ['mat_ref_aud', { id: 'mat_ref_aud', type: 'audio', title: '雨夜雷声', metadata: null, storageKey: 'voice/thunder.mp3', resultUrl: null }],
    ])

    const prepared = prepareStage5ShotStrongMatchReferences({
      rawPrompt: '镜头在 @老院子 内平视拍 @小宇。',
      shotReferencedAssetIds: ['loc_1', 'char_1'],
      s3Items,
      matById,
      maxImages: 3, // 2 S3 images + 1 item-level image fits; 4th image is capped without evicting S3!
      maxAudios: 2,
      maxVideos: 1,
      generateAudio: false,
      itemReferenceMaterialIds: ['mat_style_ref', 'mat_extra_img', 'mat_ref_vid', 'mat_ref_aud'],
      visualStylePrompt: '电影级实拍质感',
      negativeConstraints: '禁止生成字幕、禁止添加水印',
    })

    expect(prepared.refImageEntries.map((e) => e.material.id)).toEqual(['mat_yard', 'mat_xiaoyu', 'mat_style_ref'])
    expect(prepared.refVideoEntries.map((e) => e.material.id)).toEqual(['mat_ref_vid'])
    expect(prepared.refAudioEntries.map((e) => e.material.id)).toEqual(['mat_ref_aud'])
    expect(prepared.prompt).toBe(
      '镜头在 @老院子 内平视拍 @小宇。；画面风格：电影级实拍质感\n【负向约束】：禁止生成字幕、禁止添加水印',
    )

    // Identical prompt & ordered media compilation across Wan 3.0, Seedance 2.5, and Kling
    const shot: StoryboardShotItem = {
      shotId: 'shot_1',
      shotIndex: 1,
      sceneIndex: 1,
      title: '院中对话',
      durationSec: 8,
      shotType: '中景',
      cameraMovement: '推镜',
      visualDescription: '小宇在老院子',
      videoPrompt: '镜头在 @老院子 内平视拍 @小宇（音色参考：少年感清亮男声），模仿 @运镜参考 并叠加 @雨夜雷声。',
      referencedAssetIds: ['loc_1', 'char_1'],
      referencedAssetNames: ['老院子', '小宇'],
      inputMode: 'text',
      negativeConstraints: '禁止生成字幕、禁止添加水印',
    }

    for (const modelKey of ['topenrouter::wan3.0-video', 'topenrouter::doubao-seedance-2-5-260628', 'kuaizi::kling-v3-omni']) {
      const videoCaps = resolveVideoCapabilitiesSummary(modelKey)
      const plan = buildStage5ShotSubmissionPlan({
        shot,
        s3Items,
        matById,
        videoCaps,
        defaultInputMode: 'text',
        generateAudio: false,
        itemReferenceMaterialIds: ['mat_style_ref', 'mat_ref_vid', 'mat_ref_aud'],
        visualStylePrompt: '电影级实拍质感',
        videoModelKey: modelKey,
      })
      if (modelKey === 'topenrouter::wan3.0-video') {
        expect(plan.compiledPrompt).toBe(
          '镜头在 老院子 内平视拍 小宇，模仿 运镜参考 并叠加 雨夜雷声。；画面风格：电影级实拍质感\n【负向约束】：禁止生成字幕、禁止添加水印',
        )
        expect(plan.compiledPrompt).not.toContain('图1')
        expect(plan.compiledPrompt).not.toContain('图2')
        expect(plan.compiledPrompt).not.toContain('图3')
        expect(plan.compiledPrompt).not.toContain('视频1')
        expect(plan.compiledPrompt).not.toContain('音频1')
        expect(plan.compiledPrompt).not.toContain('@')
        expect(plan.compiledPrompt).not.toContain('音色参考')
        expect(plan.unresolvedMentions).toEqual([])
      } else {
        expect(plan.compiledPrompt).toContain(
          '图1（@图片1）是场景老院子，后文出现 图1（老院子） 时必须始终指代该资产，图2（@图片2）是角色小宇，后文出现 图2（小宇） 时必须始终指代该资产，图3（@图片3）是资产电影胶片参考，后文出现 图3（电影胶片参考） 时必须始终指代该资产，视频1是参考视频运镜参考，音频1是雨夜雷声的声音',
        )
      }
      expect(plan.compiledPrompt).toContain('画面风格：电影级实拍质感\n【负向约束】：禁止生成字幕、禁止添加水印')
      if (modelKey === 'topenrouter::wan3.0-video') {
        const wanReq = await buildTopenrouterVideoRequest({
          userId: 'ws-1',
          imageUrl: '',
          prompt: plan.compiledPrompt,
          options: {
            provider: 'topenrouter',
            modelId: 'wan3.0-video',
            modelKey: 'topenrouter::wan3.0-video',
            referenceImages: plan.prepared.refImageEntries.map((e) => e.material.storageKey!),
            videos: plan.finalVideoEntries.map((e) => e.material.storageKey!),
            audios: plan.finalAudioEntries.map((e) => e.material.storageKey!),
            resolution: '720p',
            aspectRatio: '9:16',
            duration: plan.shotDuration,
            generateAudio: plan.shotGenerateAudio,
            promptExtend: false,
          },
        })
        expect(wanReq.body).toEqual({
          model: 'wan3.0-video',
          input: {
            prompt: plan.compiledPrompt,
            media: [
              { type: 'reference_image', url: 'https://cdn.example.invalid/images/yard.png' },
              { type: 'reference_image', url: 'https://cdn.example.invalid/images/xiaoyu.png' },
              { type: 'reference_image', url: 'https://cdn.example.invalid/images/film.png' },
              { type: 'reference_video', url: 'https://cdn.example.invalid/video/cam.mp4' },
              { type: 'reference_audio', url: 'https://cdn.example.invalid/voice/thunder.mp3' },
            ],
          },
          parameters: {
            resolution: '720P',
            ratio: '9:16',
            duration: 8,
            audio: true,
            prompt_extend: false,
          },
        })
      }
    }

    // Frame modes strip @mentions & declarations cleanly
    const flfPlan = buildStage5ShotSubmissionPlan({
      shot: { ...shot, inputMode: 'firstlastframe' },
      s3Items,
      matById,
      videoCaps: resolveVideoCapabilitiesSummary('topenrouter::wan3.0-video'),
      defaultInputMode: 'firstlastframe',
      generateAudio: false,
    })
    expect(flfPlan.effectiveInputMode).toBe('firstlastframe')
    expect(flfPlan.compiledPrompt).not.toContain('图1（@图片1）')
    expect(flfPlan.compiledPrompt).not.toContain('@')
  })

  it('compiles full Wan 3.0 reference declarations & audio-to-image links in runStageSkillTrial dryRun preview', async () => {
    db.materials = [
      { id: 'mat_song', userId: 'ws-1', type: 'image', status: 'ready', deletedAt: null, title: '宋守灯定妆图', metadata: null, storageKey: 'images/song.png', resultUrl: null },
      { id: 'mat_song_voice', userId: 'ws-1', type: 'audio', status: 'ready', deletedAt: null, title: '宋守灯音色', metadata: null, storageKey: 'voice/song.mp3', resultUrl: null },
      { id: 'mat_style_bg', userId: 'ws-1', type: 'image', status: 'ready', deletedAt: null, title: '暖调参考', metadata: { assetCategory: 'location' }, storageKey: 'images/bg.png', resultUrl: null },
    ]
    db.run = {
      id: 'run-wan',
      userId: 'ws-1',
      createdById: 'ws-1',
      workId: null,
      projectId: 'proj-1',
      templateId: 'tpl-1',
      title: 'Wan 试跑',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'running',
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      createdAt: new Date(now),
      updatedAt: new Date(now),
      templateSnapshot: {
        id: 'tpl-1',
        modelConfig: {
          videoModelKey: 'topenrouter::wan3.0-video',
          videoAspectRatio: '9:16',
          videoResolution: '720p',
          videoGenerateAudio: true,
          visualStylePrompt: '写实短剧质感',
        },
        stageParams: {},
        stages: WORKFLOW_STAGES.map((stage) => ({ stage, label: stage, skillSlug: 'vg-default', gateMode: 'manual_review', enabled: true })),
      },
      items: [],
    }
    db.items = [{
      id: 'item-wan',
      batchRunId: 'run-wan',
      revision: 1,
      executionKey: null,
      index: 0,
      title: '第1条',
      inputPayload: { referenceMaterialIds: ['mat_style_bg'] },
      currentStage: 'video_gen',
      status: 'queued',
      stageStates: Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'pending', skillSlug: 'vg-default' }])),
      stageOutputs: {
        asset_extraction: {
          styleBible: '写实',
          colorPalette: '自然',
          lightingDirection: '侧光',
          readyCount: 1,
          totalCount: 1,
          pendingCount: 0,
          failedCount: 0,
          items: [
            makeAsset({
              id: 'char_song',
              kind: 'character',
              name: '宋守灯',
              materialId: 'mat_song',
              voiceMaterialId: 'mat_song_voice',
            }),
          ],
        },
        storyboard: {
          aspectRatio: '9:16',
          totalDurationSec: 6,
          pacingStyle: '紧凑',
          videoModelKey: 'topenrouter::wan3.0-video',
          supportsFirstLastFrame: true,
          allowedDurationRange: { min: 2, max: 30 },
          shots: [{
            shotId: 'shot_wan_1',
            shotIndex: 1,
            sceneIndex: 1,
            title: '守灯开口',
            durationSec: 6,
            shotType: '近景',
            cameraMovement: '固定',
            visualDescription: '宋守灯说话',
            videoPrompt: '@宋守灯 推门走进来。',
            referencedAssetIds: ['char_song'],
            referencedAssetNames: ['宋守灯'],
            inputMode: 'text',
            negativeConstraints: '禁止字幕和水印',
          }],
        },
      },
      errorMessage: null,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    }]
    db.run.items = db.items

    const trial = await runStageSkillTrial({
      workspaceOwnerId: 'ws-1',
      actorId: 'ws-1',
      batchRunId: 'run-wan',
      itemId: 'item-wan',
      stage: 'video_gen',
    })

    const preview = trial.trialOutput as any
    expect(preview.dryRun).toBe(true)
    expect(preview.modelKey).toBe('topenrouter::wan3.0-video')
    expect(preview.promptExtend).toBe(false)
    expect(preview.shots).toHaveLength(1)
    expect(preview.shots[0].prompt).toBe('宋守灯 推门走进来。；画面风格：写实短剧质感\n【负向约束】：禁止字幕和水印')
    expect(preview.shots[0].prompt).not.toContain('图1')
    expect(preview.shots[0].prompt).not.toContain('图2')
    expect(preview.shots[0].prompt).not.toContain('音频1')
    expect(preview.shots[0].prompt).not.toContain('@')
    expect(preview.shots[0].referenceMedia.images.map((img: any) => [img.index, img.materialId])).toEqual([
      [1, 'mat_song'],
      [2, 'mat_style_bg'],
    ])
    expect(preview.shots[0].referenceMedia.audios.map((aud: any) => [aud.index, aud.materialId])).toEqual([
      [1, 'mat_song_voice'],
    ])
  })

  it('preserves kind, aliases, validated sourceAssetId & awaitingSourceAsset on S3 review and syncs S4 add/insert/delete to existing video_gen', async () => {
    db.run = {
      id: 'run-review',
      userId: 'ws-1',
      createdById: 'ws-1',
      workId: null,
      projectId: 'proj-1',
      templateId: 'tpl-1',
      title: '审核同步',
      track: 'short_drama_commerce',
      runMode: 'gated',
      status: 'waiting_review',
      totalItems: 1,
      completedItems: 0,
      failedItems: 0,
      createdAt: new Date(now),
      updatedAt: new Date(now),
      templateSnapshot: {
        id: 'tpl-1',
        modelConfig: {
          videoModelKey: 'topenrouter::wan3.0-video',
          videoAspectRatio: '9:16',
        },
        stageParams: {},
        stages: WORKFLOW_STAGES.map((stage) => ({ stage, label: stage, skillSlug: 's', gateMode: 'manual_review', enabled: true })),
      },
      items: [],
    }

    const takeReady = {
      takeIndex: 1,
      taskId: 't-ready',
      assetId: 'a-ready',
      materialId: 'm-ready',
      videoUrl: 'video/shot1.mp4',
      storageKey: 'video/shot1.mp4',
      posterUrl: null,
      prompt: 'shot 1 compiled prompt',
      modelKey: 'topenrouter::wan3.0-video',
      inputMode: 'text',
      aspectRatio: '9:16',
      resolution: '720p',
      durationSec: 5,
      generateAudio: true,
      status: 'ready',
      errorMessage: null,
      submittedAt: now,
      completedAt: now,
    }

    db.items = [{
      id: 'item-review',
      batchRunId: 'run-review',
      revision: 3,
      executionKey: null,
      index: 0,
      title: '条目1',
      inputPayload: {},
      currentStage: 'asset_extraction',
      status: 'waiting_review',
      stageStates: Object.fromEntries(WORKFLOW_STAGES.map((s) => [s, { status: 'completed', skillSlug: 's' }])),
      stageOutputs: {
        asset_extraction: {
          styleBible: '写实',
          colorPalette: '自然',
          lightingDirection: '柔光',
          readyCount: 1,
          totalCount: 3,
          pendingCount: 2,
          failedCount: 0,
          items: [
            makeAsset({ id: 'char_base', kind: 'character', name: '林月', status: 'queued', materialId: null }),
            makeAsset({
              id: 'char_var',
              kind: 'character',
              name: '林月受伤后',
              sourceAssetId: 'char_base',
              awaitingSourceAsset: true,
              voiceMaterialId: 'voice_lin',
              status: 'pending',
            }),
            makeAsset({ id: 'prop_ring', kind: 'prop', name: '玉佩', status: 'pending' }),
          ],
        },
        storyboard: {
          aspectRatio: '9:16',
          totalDurationSec: 15,
          pacingStyle: '紧凑',
          videoModelKey: 'topenrouter::wan3.0-video',
          supportsFirstLastFrame: true,
          allowedDurationRange: { min: 2, max: 30 },
          shots: [
            { shotId: 's1', shotIndex: 1, sceneIndex: 1, title: '镜1原题', durationSec: 5, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '@林月 走路', referencedAssetIds: ['char_base'], referencedAssetNames: ['林月'], inputMode: 'text', negativeConstraints: '' },
            { shotId: 's2', shotIndex: 2, sceneIndex: 2, title: '镜2将删', durationSec: 5, shotType: '中景', cameraMovement: '固定', visualDescription: '2', videoPrompt: '@玉佩 掉落', referencedAssetIds: ['prop_ring'], referencedAssetNames: ['玉佩'], inputMode: 'text', negativeConstraints: '' },
            { shotId: 's3', shotIndex: 3, sceneIndex: 3, title: '镜3未生成', durationSec: 5, shotType: '近景', cameraMovement: '推', visualDescription: '3', videoPrompt: '@林月 回头', referencedAssetIds: ['char_base'], referencedAssetNames: ['林月'], inputMode: 'text', negativeConstraints: '' },
          ],
        },
        video_gen: {
          modelKey: 'topenrouter::wan3.0-video',
          aspectRatio: '9:16',
          resolution: '720p',
          generateAudio: true,
          inputMode: 'text',
          readyCount: 1,
          totalCount: 3,
          pendingCount: 2,
          failedCount: 0,
          shots: [
            { shotId: 's1', shotIndex: 1, title: '镜1原题', durationSec: 5, prompt: 'shot 1 compiled prompt', referencedAssetIds: ['char_base'], takes: [takeReady], selectedTakeIndex: 0 },
            { shotId: 's2', shotIndex: 2, title: '镜2将删', durationSec: 5, prompt: '@玉佩 掉落', referencedAssetIds: ['prop_ring'], takes: [takeReady], selectedTakeIndex: 0 },
            { shotId: 's3', shotIndex: 3, title: '镜3未生成', durationSec: 5, prompt: '@林月 回头', referencedAssetIds: ['char_base'], takes: [], selectedTakeIndex: -1 },
          ],
        },
      },
      errorMessage: null,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    }]
    db.run.items = db.items

    // 1. S3 review: update kind/aliases/sourceAssetId, clear sourceAssetId & awaitingSourceAsset, add variant with sourceAssetId, reject cycle
    const s3Saved = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-review',
      itemId: 'item-review',
      stage: 'asset_extraction',
      action: 'save_draft',
      expectedRevision: 3,
      editedOutput: {
        items: [
          { id: 'char_base', kind: 'character', name: '林月', aliases: ['月月'], sourceAssetId: 'char_bad_cycle' },
          { id: 'char_var', kind: 'prop', name: '林月受伤道具', sourceAssetId: null, aliases: ['道具A'] },
          { id: 'prop_ring', kind: 'prop', name: '玉佩', sourceAssetId: 'prop_ring' }, // self-cycle rejected!
          { id: 'manual_char_var', kind: 'character', name: '林月晚礼服', sourceAssetId: 'char_base', aliases: ['礼服'] },
        ],
      },
    })
    const savedS3Items = s3Saved.item.stageOutputs.asset_extraction!.items
    expect(savedS3Items.find((a) => a.id === 'char_base')).toMatchObject({
      aliases: ['月月'],
      sourceAssetId: null,
    })
    expect(savedS3Items.find((a) => a.id === 'char_var')).toMatchObject({
      kind: 'prop',
      aliases: ['道具A'],
      sourceAssetId: null,
      awaitingSourceAsset: false,
      voiceMaterialId: null,
    })
    expect(savedS3Items.find((a) => a.id === 'prop_ring')).toMatchObject({
      sourceAssetId: null,
      awaitingSourceAsset: false,
    })
    expect(savedS3Items.find((a) => a.id === 'manual_char_var')).toMatchObject({
      kind: 'character',
      sourceAssetId: 'char_base',
      awaitingSourceAsset: false,
      aliases: ['礼服'],
    })

    // 2. S4 review: keep s1 (untouched ready takes!), insert s_inserted, delete s2, edit un-generated s3
    const s4Saved = await reviewBatchItemStage({
      workspaceOwnerId: 'ws-1',
      batchRunId: 'run-review',
      itemId: 'item-review',
      stage: 'storyboard',
      action: 'save_draft',
      expectedRevision: s3Saved.item.revision,
      editedOutput: {
        shots: [
          { shotId: 's1', sceneIndex: 1, title: '镜1原题', durationSec: 5, shotType: '中景', cameraMovement: '固定', visualDescription: '1', videoPrompt: '@林月 走路', referencedAssetIds: ['char_base'], inputMode: 'text', negativeConstraints: '' },
          { shotId: 's_inserted', sceneIndex: 1, title: '插入新镜', durationSec: 8, shotType: '特写', cameraMovement: '推', visualDescription: '新镜', videoPrompt: '@月月 特写微笑', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
          { shotId: 's3', sceneIndex: 3, title: '镜3改标题', durationSec: 10, shotType: '远景', cameraMovement: '拉', visualDescription: '3改', videoPrompt: '@林月 转身离开', referencedAssetIds: [], inputMode: 'text', negativeConstraints: '' },
        ],
      },
    })

    const syncedS5 = s4Saved.item.stageOutputs.video_gen!
    expect(syncedS5.shots.map((s) => [s.shotId, s.shotIndex])).toEqual([
      ['s1', 1],
      ['s_inserted', 2],
      ['s3', 3],
    ])
    // Untouched generated shot s1 preserves takes[], selectedTakeIndex, and original compiled take prompt
    expect(syncedS5.shots[0].takes).toEqual([takeReady])
    expect(syncedS5.shots[0].selectedTakeIndex).toBe(0)
    expect(syncedS5.shots[0].prompt).toBe('shot 1 compiled prompt')
    // Newly inserted shot gets clean empty placeholder
    expect(syncedS5.shots[1]).toEqual({
      shotId: 's_inserted',
      shotIndex: 2,
      title: '插入新镜',
      durationSec: 8,
      prompt: '@月月 特写微笑',
      referencedAssetIds: ['char_base'],
      takes: [],
      selectedTakeIndex: -1,
    })
    // Un-generated shot s3 updates title, durationSec, prompt, referencedAssetIds
    expect(syncedS5.shots[2]).toMatchObject({
      shotId: 's3',
      shotIndex: 3,
      title: '镜3改标题',
      durationSec: 10,
      prompt: '@林月 转身离开',
      referencedAssetIds: ['char_base'],
      takes: [],
      selectedTakeIndex: -1,
    })
    expect(syncedS5.totalCount).toBe(3)
    expect(syncedS5.readyCount).toBe(1)
    expect(syncedS5.pendingCount).toBe(2)
  })
})
