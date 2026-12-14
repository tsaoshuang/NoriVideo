import { createHash } from 'node:crypto'
import { getProviderConfig, getProviderKey, resolveModelSelection } from '@/lib/api-config'
import { getProjectModelConfig } from '@/lib/config-service'
import { BYTESTREAM_ASSETS_PATH, BytestreamAssetsClient } from '@/lib/providers/bytestream/assets'
import { buildBytestreamUrl } from '@/lib/providers/bytestream/client'
import { KuaiziAssetsClient } from '@/lib/providers/kuaizi/assets'
import { KUAIZI_SEEDANCE_25_INTL_MODEL_ID } from '@/lib/providers/kuaizi/catalog'
import { buildKuaiziUrl } from '@/lib/providers/kuaizi/client'
import { TOPENROUTER_ASSETS_PATH, TopenrouterAssetsClient } from '@/lib/providers/topenrouter/assets'
import { buildTopenrouterUrl } from '@/lib/providers/topenrouter/client'

/** Stored in the existing project/character ownership field, never sent as ProjectName to upstream. */
export async function getSeedanceAssetsProvider(input: { userId: string; projectId: string; modelKey?: string }) {
  const modelKey = input.modelKey || (await getProjectModelConfig(input.projectId, input.userId)).videoModel
  if (!modelKey) throw new Error('SEEDANCE_ASSETS_VIDEO_MODEL_REQUIRED')
  const selection = await resolveModelSelection(input.userId, modelKey, 'video')
  const provider = getProviderKey(selection.provider).toLowerCase()
  if ((provider !== 'kuaizi' && provider !== 'topenrouter' && provider !== 'bytestream') || !/doubao-seedance/i.test(selection.modelId)) {
    throw new Error('SEEDANCE_ASSETS_PROVIDER_UNSUPPORTED')
  }
  const config = await getProviderConfig(input.userId, selection.provider)
  if (provider === 'bytestream') {
    const endpoint = buildBytestreamUrl(config.baseUrl, BYTESTREAM_ASSETS_PATH)
    const digest = createHash('sha256').update(JSON.stringify([selection.provider, endpoint, config.apiKey])).digest('hex')
    return {
      client: new BytestreamAssetsClient({ apiKey: config.apiKey, baseUrl: config.baseUrl }),
      projectName: '',
      scope: `bytestream:${digest}`,
    }
  }
  if (provider === 'topenrouter') {
    const endpoint = buildTopenrouterUrl(config.baseUrl, TOPENROUTER_ASSETS_PATH)
    const digest = createHash('sha256').update(JSON.stringify([selection.provider, endpoint, config.apiKey])).digest('hex')
    return {
      client: new TopenrouterAssetsClient({ apiKey: config.apiKey, baseUrl: config.baseUrl }),
      projectName: '',
      scope: `topenrouter:${digest}`,
    }
  }
  const isIntlModel = selection.modelId === KUAIZI_SEEDANCE_25_INTL_MODEL_ID
  const kzep = isIntlModel ? (config.seedance25IntlKzep?.trim() || '') : ''
  if (isIntlModel && !/^kzep_[A-Za-z0-9_-]+$/.test(kzep)) {
    throw new Error('KUAIZI_SEEDANCE_INTL_KZEP_MISSING')
  }
  const endpoint = buildKuaiziUrl(config.baseUrl, '/ai-open-platform-api/api/support/v1/asset')
  const scopeKey = kzep
    ? [selection.provider, endpoint, config.apiKey, kzep]
    : [selection.provider, endpoint, config.apiKey]
  const digest = createHash('sha256').update(JSON.stringify(scopeKey)).digest('hex')
  return {
    client: new KuaiziAssetsClient({ ...config, ...(kzep ? { kzep } : {}) }),
    projectName: '',
    scope: `kuaizi:${digest}`,
  }
}
