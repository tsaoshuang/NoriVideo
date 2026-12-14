import { describe, expect, it } from 'vitest'
import { requiredPermissionsForApiPath } from '@/lib/account/permissions'
import { findQuotedDialogueRanges, isInsideQuotedDialogue } from '@/lib/prompt-mentions'
import { compileSeedanceMentionPrompt } from '@/lib/novel-promotion/seedance-prompt-assets'
import { selectStoryboardCharacterAppearance } from '@/lib/novel-promotion/storyboard-character-appearance'
import { getDownstreamStages } from '@/lib/workflow/stage-machine'
import { buildTimelineSummary } from '@/lib/novel-promotion/timeline-summary'
import { extractStorageKeyFromLegacyValue } from '@/lib/media/service'
import { calculateUsageCost } from '@/lib/platform-services/usage-cost'

describe('Wave 5B regression guards', () => {
  it('allows subaccounts with read permission to call POST /api/user/assistant/chat', () => {
    expect(requiredPermissionsForApiPath('/api/user/assistant/chat', 'POST')).toEqual(['read'])
  })

  it('extracts storage keys from /api/storage/sign and /api/files URLs regardless of storage provider', () => {
    expect(extractStorageKeyFromLegacyValue('/api/storage/sign?key=images%2Fchar-1.png&expires=3600')).toBe('images/char-1.png')
    expect(extractStorageKeyFromLegacyValue('/api/files/images%2Fchar-2.png')).toBe('images/char-2.png')
    expect(extractStorageKeyFromLegacyValue('/m/abc12345')).toBeNull()
  })

  it('ignores English apostrophes and contractions in findQuotedDialogueRanges', () => {
    const prompt = "Alice's blade strikes @Bob's shield while It's raining and Lin's cloak flows"
    const ranges = findQuotedDialogueRanges(prompt)
    expect(ranges).toEqual([])
    expect(isInsideQuotedDialogue(ranges, prompt.indexOf('@Bob'))).toBe(false)

    const quoted = "He whispered 'don't move' to @Bob"
    const quotedRanges = findQuotedDialogueRanges(quoted)
    expect(quotedRanges).toHaveLength(1)
    expect(quoted.slice(quotedRanges[0].start, quotedRanges[0].end)).toBe("'don't move'")
    expect(isInsideQuotedDialogue(quotedRanges, quoted.indexOf('@Bob'))).toBe(false)
  })

  it('does not double-nest Seedance bindings when an asset name contains full-width parentheses', () => {
    const compiled = compileSeedanceMentionPrompt(
      '@林晚（雨夜版） 站在雨中回头看镜头，随后林晚（雨夜版）转身离开',
      [
        { type: 'image', index: 1, names: ['林晚（雨夜版）'], kind: 'character' },
      ],
      { mediaReferences: true },
    )
    expect(compiled.prompt).toContain('图1（林晚（雨夜版））')
    expect(compiled.prompt).not.toContain('图1（图1（')
  })

  it('matches scene numbers on token boundaries and ignores empty coverageScenes entries', () => {
    const options = [
      { id: 'primary', label: '常服', isPrimary: true },
      { id: 'empty-scene', label: '空场景变体', coverageScenes: ['', '---'] },
      { id: 'scene-10', label: '晚宴礼服', coverageScenes: ['S10'] },
      { id: 'scene-1', label: '居家服', coverageScenes: ['S01'] },
    ]
    const s1 = selectStoryboardCharacterAppearance(options, { episodeNumber: 1, sceneId: 'S1' })
    expect(s1?.id).toBe('scene-1')

    const s10 = selectStoryboardCharacterAppearance(options, { episodeNumber: 1, sceneId: 'S10' })
    expect(s10?.id).toBe('scene-10')

    const s2 = selectStoryboardCharacterAppearance(options, { episodeNumber: 1, sceneId: 'S2' })
    expect(s2?.id).toBe('primary')
  })

  it('computes downstream workflow stages from STAGE_PREREQUISITES without staling independent voice stage', () => {
    expect(getDownstreamStages('config')).toEqual(['script', 'storyboard', 'videos', 'voice', 'editor'])
    expect(getDownstreamStages('script')).toEqual(['storyboard', 'videos', 'editor'])
    expect(getDownstreamStages('storyboard')).toEqual(['videos', 'editor'])
    expect(getDownstreamStages('videos')).toEqual(['editor'])
    expect(getDownstreamStages('voice')).toEqual([])
  })

  it('treats serialized empty JSON arrays/objects in panel refs as missing refs in timeline summary', () => {
    const summary = buildTimelineSummary({
      projectId: 'proj-1',
      scope: 'episode',
      episodes: [{
        id: 'ep-1',
        episodeNumber: 1,
        name: '第1集',
        storyboards: [{
          id: 'sb-1',
          panels: [{
            id: 'p-empty-json',
            storyboardId: 'sb-1',
            panelIndex: 0,
            characters: '[]',
            location: '   ',
            props: '{}',
            duration: 3,
            imageUrl: '/img.png',
            videoUrl: '/vid.mp4',
          }],
        }],
      }],
    })
    expect(summary.totals.missingRefs).toBe(1)
    expect(summary.episodes[0]?.queues.refs).toEqual(['p-empty-json'])
    expect(summary.episodes[0]?.timeline[0]?.status).toBe('needs_refs')
  })

  it('forwards image record metadata to calcImage for capability-priced models', () => {
    const cost = calculateUsageCost({
      modelKey: 'huimengi::seedream-5.0-pro',
      serviceType: 'image',
      operation: 'image_panel',
      status: 'success',
      inputTokens: 0,
      outputTokens: 0,
      units: 1,
      metadata: { resolution: '2K' },
    })
    expect(cost).toBeGreaterThan(0)
  })
})
