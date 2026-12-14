import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PlatformServiceConfigResponse } from '@/lib/platform-services/config'
import {
  isInternalModelViewer,
  listSelectableModelsForViewer,
  resolveModelKeyForViewer,
  resolveSelectableModelKeyForViewer,
} from '@/lib/platform-services/model-selection'
import { resolveConfiguredModelAvailability } from '@/lib/platform-services/model-availability'
import {
  resetTeamModelMappingsCache,
  saveTeamSubaccountModelMapping,
} from '@/lib/platform-services/team-model-mappings-store'
import { resolveRuntimeModelKey } from '@/lib/nori-model-catalog'

function makeConfig(overrides: Partial<PlatformServiceConfigResponse> = {}): PlatformServiceConfigResponse {
  return {
    sourceFile: 'services.test.json',
    updatedAt: null,
    providers: [
      { id: 'openlux', name: 'OpenLux API', hasApiKey: true },
      { id: 'kuaizi', name: 'Kuaizi API', hasApiKey: true },
      { id: 'topenrouter', name: 'TopenRouter API', hasApiKey: true },
    ],
    models: [
      { provider: 'openlux', modelId: 'gemini-3.8-flash', type: 'llm', name: 'Gemini 3.8 Flash' },
      { provider: 'openlux', modelId: 'deepseek-v4-pro', type: 'llm', name: 'DeepSeek V4 Pro' },
      { provider: 'openlux', modelId: 'gpt-image-2.5-sunburst', type: 'image', name: 'GPT Image 2.5' },
      { provider: 'openlux', modelId: 'gpt-image-2.6-sunburst-c', type: 'image', name: 'GPT Image 2.6' },
      { provider: 'topenrouter', modelId: 'doubao-seedance-2-5-260628', type: 'video', name: 'Seedance 2.5' },
      { provider: 'kuaizi', modelId: 'doubao-seedance-2-5-260628', type: 'video', name: 'Seedance 2.5' },
      { provider: 'kuaizi', modelId: 'speech-2.8-hd', type: 'audio', name: 'Speech 2.8' },
    ],
    defaultModels: {},
    catalogRoutes: [],
    customerRouteOverrides: {},
    businessModels: [
      { key: 'nori::nori-gpt', name: 'Nori GPT', customerName: 'Nori GPT', description: '', type: 'llm', tier: 'standard' },
      { key: 'nori::nori-image', name: 'Nori Image', customerName: 'GPT Image 2.5', description: '', type: 'image', tier: 'standard' },
      { key: 'nori::norivideo2.5', name: 'Seedance 2.5', customerName: 'Seedance 2.5', description: '', type: 'video', tier: 'pro' },
      { key: 'nori::nori-audio', name: 'Nori Audio', customerName: 'Nori Audio', description: '', type: 'audio', tier: 'standard' },
    ],
    modelRouting: {
      'nori::nori-gpt': 'openlux::gemini-3.8-flash',
      'nori::nori-image': 'openlux::gpt-image-2.5-sunburst',
      'nori::norivideo2.5': 'kuaizi::doubao-seedance-2-5-260628',
      'nori::nori-audio': 'kuaizi::speech-2.8-hd',
    } as PlatformServiceConfigResponse['modelRouting'],
    modelEnabled: {
      'topenrouter::doubao-seedance-2-5-260628': true,
      'kuaizi::doubao-seedance-2-5-260628': true,
    },
    internalModelViewUserIds: ['mgr-internal'],
    customerVisibleModels: {
      'nori::nori-gpt': true,
      'nori::nori-image': true,
      'nori::norivideo2.5': true,
      'nori::nori-audio': true,
    },
    customerModelOverrides: {},
    customerModelRoutingOverrides: {},
    teamModelMappings: {},
    agentModels: {},
    canvasAgentModelCatalog: { defaultModelKey: null, models: [] },
    storage: {
      type: 'tos',
      endpoint: 'https://tos.test',
      publicEndpoint: 'https://tos.test',
      cdnDomain: '',
      cdnAuthType: 'none',
      region: 'cn-beijing',
      bucket: 'test',
      forcePathStyle: false,
      hasAccessKey: true,
      hasSecretKey: true,
      hasCdnAuthKey: false,
    },
    ...overrides,
  }
}

describe('Team sub-account secondary model mapping', () => {
  let tempDir = ''
  const prevEnv = process.env.NORI_TEAM_MODEL_MAPPINGS_PATH

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-team-map-'))
    process.env.NORI_TEAM_MODEL_MAPPINGS_PATH = path.join(tempDir, 'team-model-mappings.json')
    resetTeamModelMappingsCache()
  })

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.NORI_TEAM_MODEL_MAPPINGS_PATH
    else process.env.NORI_TEAM_MODEL_MAPPINGS_PATH = prevEnv
    resetTeamModelMappingsCache()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('isolates sub-accounts of an internal-view manager into custom white-label aliases while keeping manager full view', () => {
    const config = makeConfig({
      teamModelMappings: {
        'mgr-internal': {
          enabled: true,
          entries: [
            {
              aliasId: 'm_vid_main',
              type: 'video',
              displayName: '蓝喵旗舰视频',
              targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
              enabled: true,
              sortOrder: 0,
            },
            {
              aliasId: 'm_img_main',
              type: 'image',
              displayName: '蓝喵高清出图',
              targetModelKey: 'openlux::gpt-image-2.5-sunburst',
              enabled: true,
              sortOrder: 1,
            },
            {
              aliasId: 'm_llm_main',
              type: 'llm',
              displayName: '蓝喵编剧引擎',
              targetModelKey: 'openlux::gemini-3.8-flash',
              enabled: true,
              sortOrder: 2,
            },
          ],
          subaccountOverrides: {},
          updatedAt: null,
          updatedBy: 'mgr-internal',
        },
      },
    })

    const managerViewer = { userId: 'mgr-internal', actorId: 'mgr-internal', workspaceOwnerId: 'mgr-internal' }
    const subViewer = { userId: 'mgr-internal', actorId: 'sub-1', workspaceOwnerId: 'mgr-internal' }

    // Manager keeps full internal view
    expect(isInternalModelViewer(config, managerViewer)).toBe(true)
    expect(listSelectableModelsForViewer(config, 'video', managerViewer).map((m) => m.modelKey)).toEqual([
      'topenrouter::doubao-seedance-2-5-260628',
      'kuaizi::doubao-seedance-2-5-260628',
    ])

    // Sub-account switches out of internal view into white-label team aliases
    expect(isInternalModelViewer(config, subViewer)).toBe(false)
    const subVideos = listSelectableModelsForViewer(config, 'video', subViewer)
    expect(subVideos).toEqual([
      {
        modelKey: 'team::m_vid_main',
        modelId: 'm_vid_main',
        name: '蓝喵旗舰视频',
        type: 'video',
        runtimeModelKey: 'topenrouter::doubao-seedance-2-5-260628',
        mappedTargetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
      },
    ])
    expect(listSelectableModelsForViewer(config, 'image', subViewer)[0]).toMatchObject({
      modelKey: 'team::m_img_main',
      name: '蓝喵高清出图',
      runtimeModelKey: 'openlux::gpt-image-2.5-sunburst',
    })
    expect(listSelectableModelsForViewer(config, 'llm', subViewer)[0]).toMatchObject({
      modelKey: 'team::m_llm_main',
      name: '蓝喵编剧引擎',
      runtimeModelKey: 'openlux::gemini-3.8-flash',
    })
    // Audio stays standard white-label (not overridden by 3-modality mapping)
    expect(listSelectableModelsForViewer(config, 'audio', subViewer).map((m) => m.modelKey)).toEqual(['nori::nori-audio'])

    // Sub-account cannot call unmapped provider models directly
    expect(resolveModelKeyForViewer(config, 'kuaizi::doubao-seedance-2-5-260628', 'video', subViewer).allowed).toBe(false)
    expect(resolveModelKeyForViewer(config, 'team::m_vid_main', 'video', subViewer)).toEqual({
      allowed: true,
      modelKey: 'team::m_vid_main',
      runtimeModelKey: 'topenrouter::doubao-seedance-2-5-260628',
    })
    // Manager opening a canvas created by sub-account can still resolve team::m_vid_main
    expect(resolveModelKeyForViewer(config, 'team::m_vid_main', 'video', managerViewer)).toEqual({
      allowed: true,
      modelKey: 'topenrouter::doubao-seedance-2-5-260628',
      runtimeModelKey: 'topenrouter::doubao-seedance-2-5-260628',
    })
  })

  it('supports per-subaccount visibility, displayName, and target service overrides for secondary clients', () => {
    const config = makeConfig({
      teamModelMappings: {
        'mgr-internal': {
          enabled: true,
          entries: [
            {
              aliasId: 'm_vid_a',
              type: 'video',
              displayName: '团队默认视频',
              targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
              enabled: true,
              sortOrder: 0,
            },
            {
              aliasId: 'm_vid_vip',
              type: 'video',
              displayName: 'VIP 专属视频',
              targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
              enabled: false,
              sortOrder: 1,
            },
          ],
          subaccountOverrides: {
            'sub-client-b': {
              m_vid_a: {
                displayName: '客户B专属通道',
                targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
              },
              m_vid_vip: {
                enabled: true,
                displayName: '客户B尊享版',
                targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
              },
            },
            'sub-client-c': {
              m_vid_a: { enabled: false },
            },
          },
          updatedAt: null,
          updatedBy: 'mgr-internal',
        },
      },
    })

    const subA = { userId: 'mgr-internal', actorId: 'sub-client-a', workspaceOwnerId: 'mgr-internal' }
    const subB = { userId: 'mgr-internal', actorId: 'sub-client-b', workspaceOwnerId: 'mgr-internal' }
    const subC = { userId: 'mgr-internal', actorId: 'sub-client-c', workspaceOwnerId: 'mgr-internal' }

    expect(listSelectableModelsForViewer(config, 'video', subA)).toHaveLength(1)
    expect(listSelectableModelsForViewer(config, 'video', subA)[0]).toMatchObject({
      modelKey: 'team::m_vid_a',
      name: '团队默认视频',
      runtimeModelKey: 'topenrouter::doubao-seedance-2-5-260628',
    })

    const bList = listSelectableModelsForViewer(config, 'video', subB)
    expect(bList).toHaveLength(2)
    expect(bList[0]).toMatchObject({
      modelKey: 'team::m_vid_a',
      name: '客户B专属通道',
      runtimeModelKey: 'kuaizi::doubao-seedance-2-5-260628',
    })
    expect(bList[1]).toMatchObject({
      modelKey: 'team::m_vid_vip',
      name: '客户B尊享版',
      runtimeModelKey: 'topenrouter::doubao-seedance-2-5-260628',
    })

    expect(listSelectableModelsForViewer(config, 'video', subC)).toEqual([])
    expect(resolveModelKeyForViewer(config, 'team::m_vid_a', 'video', subC).allowed).toBe(false)
  })

  it('enforces manager permission ceiling and blocks privilege escalation when manager loses access', () => {
    const config = makeConfig({
      modelEnabled: {
        'topenrouter::doubao-seedance-2-5-260628': false,
        'kuaizi::doubao-seedance-2-5-260628': true,
      },
      teamModelMappings: {
        'mgr-internal': {
          enabled: true,
          entries: [
            {
              aliasId: 'm_disabled_target',
              type: 'video',
              displayName: '已被关闭的模型',
              targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
              enabled: true,
              sortOrder: 0,
            },
          ],
          subaccountOverrides: {},
          updatedAt: null,
          updatedBy: 'mgr-internal',
        },
      },
    })
    const subViewer = { userId: 'mgr-internal', actorId: 'sub-1', workspaceOwnerId: 'mgr-internal' }
    expect(listSelectableModelsForViewer(config, 'video', subViewer)).toEqual([])
    expect(resolveModelKeyForViewer(config, 'team::m_disabled_target', 'video', subViewer).allowed).toBe(false)

    // External customer manager cannot map a nori:: model hidden from themselves
    const customerConfig = makeConfig({
      customerModelOverrides: { 'mgr-ext': { 'nori::norivideo2.5': false } },
      teamModelMappings: {
        'mgr-ext': {
          enabled: true,
          entries: [
            {
              aliasId: 'm_ext_vid',
              type: 'video',
              displayName: '越权视频',
              targetModelKey: 'nori::norivideo2.5',
              enabled: true,
              sortOrder: 0,
            },
          ],
          subaccountOverrides: {},
          updatedAt: null,
          updatedBy: 'mgr-ext',
        },
      },
    })
    const extSubViewer = { userId: 'mgr-ext', actorId: 'sub-ext-1', workspaceOwnerId: 'mgr-ext' }
    expect(listSelectableModelsForViewer(customerConfig, 'video', extSubViewer)).toEqual([])
  })

  it('persists mappings cleanly, resolves runtime keys per sub-account, and redacts availability info', () => {
    const saved = saveTeamSubaccountModelMapping('mgr-internal', {
      enabled: true,
      entries: [
        {
          aliasId: 'm_vid_live',
          type: 'video',
          displayName: '线上定制视频',
          targetModelKey: 'topenrouter::doubao-seedance-2-5-260628',
          enabled: true,
          sortOrder: 0,
        },
      ],
      subaccountOverrides: {
        'sub-override': {
          m_vid_live: {
            displayName: '覆盖版视频',
            targetModelKey: 'kuaizi::doubao-seedance-2-5-260628',
          },
        },
      },
      updatedAt: null,
      updatedBy: 'mgr-internal',
    })

    expect(
      resolveRuntimeModelKey('team::m_vid_live', {
        userId: 'mgr-internal',
        actorId: 'sub-default',
        workspaceOwnerId: 'mgr-internal',
      }),
    ).toBe('topenrouter::doubao-seedance-2-5-260628')

    expect(
      resolveRuntimeModelKey('team::m_vid_live', {
        userId: 'mgr-internal',
        actorId: 'sub-override',
        workspaceOwnerId: 'mgr-internal',
      }),
    ).toBe('kuaizi::doubao-seedance-2-5-260628')

    const config = makeConfig({
      teamModelMappings: { 'mgr-internal': saved },
    })
    const subViewer = { userId: 'mgr-internal', actorId: 'sub-default', workspaceOwnerId: 'mgr-internal' }
    expect(resolveSelectableModelKeyForViewer(config, 'topenrouter::doubao-seedance-2-5-260628', 'video', subViewer)).toBe('team::m_vid_live')

    const availability = resolveConfiguredModelAvailability({
      modelKey: 'team::m_vid_live',
      type: 'video',
      config,
      health: [],
      redactProviderNames: true,
      viewer: subViewer,
    })
    expect(availability.configured).toBe(true)
    expect(availability.available).toBe(true)
    expect(availability.runtimeModelKey).toBe('topenrouter::doubao-seedance-2-5-260628')
  })
})
