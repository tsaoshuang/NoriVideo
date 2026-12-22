// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_SKILL_PACKAGE_FILES } from '@/lib/batch-workflow/builtin-skill-packages.generated'
import { normalizeStage1OriginalScript } from '@/lib/batch-workflow/executor'
import { offsetSegmentBeats } from '@/lib/batch-workflow/long-video-understanding'
import { fillMissingBeatLocations, inferLocationFromSceneHeading } from '@/lib/batch-workflow/s1-script-common'
import {
  analyzeSourceTimecodes,
  buildS1TextScriptSystemPrompt,
  extractSourceDialogueSnippets,
  extractSourceNarrativeSnippets,
  splitScriptTextIntoChunks,
  standardizePastedScriptWithLlm,
  tryFastMapExemptScript,
} from '@/lib/batch-workflow/s1-text-script'
import { buildOriginalScriptFromPastedText, type BatchItemDTO, type WorkflowSkillDTO } from '@/lib/batch-workflow/types'
import {
  getStaleBannerModel,
  getUpdatedStageSkillInfo,
  resolveStageSkillUpdateInfo,
} from '@/components/batch-workflow/workflow-client-utils'
import { Stage1ScriptAnalysisView } from '@/components/batch-workflow/stages/Stage1ScriptAnalysisView'

describe('S1 Skill alignment, video/text isomorphism, and fidelity guardrails', () => {
  it('compiles selected custom S1 Skill (SKILL.md, references, qcRules, fewShot, outputSchema) and options into text prompt', () => {
    const customSkill: Partial<WorkflowSkillDTO> = {
      id: 'custom-s1',
      slug: 'custom-s1-novel',
      name: '自定义小说拆解 S1',
      stage: 'script_analysis',
      version: 3,
      systemPrompt: '你是定制小说拆解专家。',
      fewShotExamples: [
        {
          title: '古风示例',
          input: '客栈内，李白举杯。',
          output: '{"beats":[{"beatIndex":1,"location":"长安客栈"}]}',
        },
      ],
      qcRules: {
        checklist: ['必须保留古风称谓', '不得遗漏动作细节'],
      },
      outputSchema: {
        type: 'object',
        required: ['title', 'beats'],
      },
      skillPackage: {
        dirName: 'custom-s1-novel',
        frontmatter: {
          name: '自定义小说拆解 S1',
          description: '定制小说拆解',
          slug: 'custom-s1-novel',
          stage: 'script_analysis',
          version: 3,
        },
        instructions: '你是定制小说拆解专家。1. 明确同步说话口型和真实声源。',
        skillMd: '---\nname: 自定义小说拆解 S1\nslug: custom-s1-novel\nstage: script_analysis\n---\n你是定制小说拆解专家。',
        files: {
          'SKILL.md': '---\nname: 自定义小说拆解 S1\nslug: custom-s1-novel\nstage: script_analysis\n---\n你是定制小说拆解专家。',
          'references/novel-rules.md': '# 小说体拆解补充规范\n保留心理活动与环境描写。',
        },
      },
    }

    const prompt = buildS1TextScriptSystemPrompt(customSkill, {
      customInstruction: '重点标注人物微表情',
      productName: '古风折扇',
      extraNotes: '第一集试播',
    })

    expect(prompt).toContain('你是定制小说拆解专家')
    expect(prompt).toContain('小说体拆解补充规范')
    expect(prompt).toContain('必须保留古风称谓')
    expect(prompt).toContain('古风示例')
    expect(prompt).toContain('重点标注人物微表情')
    expect(prompt).toContain('古风折扇')
    expect(prompt).toContain('第一集试播')
    expect(prompt).toContain('文本剧本模式适配说明')
    expect(prompt).toContain('location')
    expect(prompt).not.toContain('明确同步说话口型和真实声源')
  })

  it('requires beats[].location in sa-commerce-viral-deconstruct builtin skill and backfills video/long-video beats', () => {
    const pkg = BUILTIN_SKILL_PACKAGE_FILES['sa-commerce-viral-deconstruct']
    expect(pkg['assets/output-schema.json']).toContain('"location"')
    expect(pkg['SKILL.md']).toContain('location')
    expect(pkg['references/visual-extraction-rules.md']).toContain('location')

    expect(inferLocationFromSceneHeading('第一场｜夜晚·出租屋')).toBe('出租屋')
    expect(inferLocationFromSceneHeading('场景 1')).toBe('')

    const singleVideoArtifact = normalizeStage1OriginalScript({
      raw: {
        title: '单段视频测试',
        beats: [
          { beatIndex: 1, sceneHeading: '第一场｜咖啡馆', visualAction: '女主推门', dialogue: '' },
          { beatIndex: 2, sceneHeading: '场景 2', visualAction: '女主坐下', dialogue: '来杯美式。' },
        ],
      },
      rawText: '',
      item: { id: 'item-1', title: '单段视频测试', inputPayload: {} } as unknown as BatchItemDTO,
    })

    expect(singleVideoArtifact.beats[0].location).toBe('咖啡馆')
    expect(singleVideoArtifact.beats[1].location).toBe('咖啡馆')
    expect(singleVideoArtifact.beats[1].sceneHeading).toBe('咖啡馆')

    const segBeats = offsetSegmentBeats(
      [
        { beatIndex: 1, startSec: 0, endSec: 5, sceneHeading: 'EXT. 天台 - NIGHT', visualAction: '吹风' },
        { beatIndex: 2, startSec: 5, endSec: 10, sceneHeading: '段落 2', visualAction: '转身' },
      ],
      { segmentIndex: 1, startSec: 60, endSec: 120, durationSec: 60 },
      180,
    )
    const filledSeg = fillMissingBeatLocations({
      sourceMode: 'video_analysis',
      title: '长视频',
      summary: '测试',
      estimatedDurationSec: 180,
      characters: [],
      locations: [],
      props: [],
      beats: segBeats,
      fullScriptText: '',
    })
    expect(filledSeg.beats[0].location).toBe('天台')
    expect(filledSeg.beats[1].location).toBe('天台')
  })

  it('extracts Word-wrapped lines, unquoted novel dialogue, and narrative snippets for fidelity checks', () => {
    const novelText = [
      '第一场｜雨夜·老巷口',
      '陈默撑着黑伞走进积水的',
      '青石板小巷。',
      '陈默冷笑道：你以为躲在这里我就找不到你了吗',
      '——我从来没打算躲。',
    ].join('\n')

    const dialogues = extractSourceDialogueSnippets(novelText)
    expect(dialogues.some((d) => d.includes('你以为躲在这里我就找不到你了吗'))).toBe(true)
    expect(dialogues.some((d) => d.includes('我从来没打算躲'))).toBe(true)

    const narratives = extractSourceNarrativeSnippets(novelText)
    expect(narratives.some((n) => n.includes('陈默撑着黑伞走进积水的青石板小巷'))).toBe(true)
  })

  it('runs per-chunk fidelity retry on >4000 char scripts, propagates chunk context, and handles partial timecodes', async () => {
    const chunk1Body = `第一场｜办公室\n林知夏：第一段重要台词绝对不能漏掉！\n${'林知夏在办公桌前翻看合同。\n'.repeat(180)}`
    const chunk2Body = `第二场｜天台\n陆沉：第二段关键台词也必须完整保留！\n${'陆沉站在天台边缘看着城市夜景。\n'.repeat(180)}`
    const longScript = `${chunk1Body}\n\n${chunk2Body}`
    expect(longScript.length).toBeGreaterThan(4000)

    const chunks = splitScriptTextIntoChunks(longScript)
    expect(chunks.length).toBeGreaterThanOrEqual(2)

    let chunk2Calls = 0
    const callLlmJson = vi.fn(async ({ action, userPrompt }) => {
      if (action.includes('chunk_2') && !action.includes('fidelity_retry')) {
        chunk2Calls += 1
        // Verify previous chunk context is injected into chunk 2 prompt
        expect(userPrompt).toContain('前文连续性上下文')
        expect(userPrompt).toContain('办公室')
        expect(userPrompt).toContain('林知夏')
        return {
          modelKey: 'mock::flash',
          json: {
            title: '长剧本测试',
            beats: [
              {
                beatIndex: 1,
                location: '天台',
                sceneHeading: '第二场｜天台',
                visualAction: '陆沉站在天台边缘。',
                dialogueLines: [], // Missing dialogue triggers chunk 2 fidelity retry
              },
            ],
          },
        }
      }
      if (action.includes('chunk_2_fidelity_retry')) {
        return {
          modelKey: 'mock::flash',
          json: {
            title: '长剧本测试',
            beats: [
              {
                beatIndex: 1,
                location: '天台',
                sceneHeading: '第二场｜天台',
                visualAction: '陆沉站在天台边缘看着城市夜景。',
                dialogueLines: [
                  { speaker: '陆沉', text: '第二段关键台词也必须完整保留！', delivery: 'dialogue', span: 'single' },
                ],
              },
            ],
          },
        }
      }
      return {
        modelKey: 'mock::flash',
        json: {
          title: '长剧本测试',
          beats: [
            {
              beatIndex: 1,
              location: '办公室',
              sceneHeading: '第一场｜办公室',
              visualAction: '林知夏在办公桌前翻看合同。',
              dialogueLines: [
                { speaker: '林知夏', text: '第一段重要台词绝对不能漏掉！', delivery: 'dialogue', span: 'single' },
              ],
            },
          ],
        },
      }
    })

    const artifact = await standardizePastedScriptWithLlm({ pastedScript: longScript, callLlmJson })
    expect(chunk2Calls).toBe(1)
    expect(callLlmJson).toHaveBeenCalledWith(
      expect.objectContaining({ action: expect.stringContaining('fidelity_retry') }),
    )
    expect(artifact.beats.some((b) => b.dialogue.includes('第二段关键台词也必须完整保留'))).toBe(true)

    // Partial timecodes analysis
    const partialScript = [
      '第一场｜咖啡厅（00:00-00:08）',
      '甲：你好。',
      '',
      '第二场｜街道',
      '乙：再见。',
    ].join('\n')
    expect(analyzeSourceTimecodes(partialScript).mode).toBe('partial')
    expect(analyzeSourceTimecodes('第一场｜咖啡厅\n甲：你好。').mode).toBe('none')

    // Headingless fallback degradation marker
    const degraded = buildOriginalScriptFromPastedText({
      pastedScript: '他推开门走了进来。\n她没有说话，只是看着窗外。',
    })
    expect(degraded.hookAnalysis).toContain('降级为本地规则分段')
  })

  it('tightens tryFastMapExemptScript so incomplete JSON or groupedScript without props/location goes to S1 Skill', () => {
    const incompleteJson = JSON.stringify({
      title: '缺省JSON',
      beats: [{ beatIndex: 1, sceneHeading: '段落 1', visualAction: '走路' }],
    })
    expect(tryFastMapExemptScript({ pastedScript: incompleteJson })).toBeNull()

    const groupedWithoutProps = [
      '【大镜头 01｜前奏】',
      '总时间：00:00—00:05｜总时长：5秒',
      '【小镜号 01-A】00:00—00:05',
      '画面：推门进入',
      '台词：小林：“你好”',
    ].join('\n')
    expect(tryFastMapExemptScript({ pastedScript: groupedWithoutProps })).toBeNull()
  })

  it('detects S1 Skill updates for LLM-standardized pasted scripts and renders clear Stage1 UI controls', () => {
    const skillV2 = { id: 's1-v2', slug: 'sa-commerce-viral-deconstruct', version: 2, name: 'S1 拆解' } as WorkflowSkillDTO
    const standardizedItem = {
      id: 'item-std',
      inputPayload: { sourceType: 'pasted_script', skipVideoAnalysis: true, pastedScript: '第一场｜咖啡厅\n甲：你好' },
      stageStates: { script_analysis: { status: 'completed', skillId: 's1-v1', slug: 'sa-commerce-viral-deconstruct', skillSlug: 'sa-commerce-viral-deconstruct', skillVersion: 1 } },
      stageOutputs: {
        script_analysis: {
          sourceMode: 'pasted_script',
          arkModel: 'deepseek-v4.1-flash',
          fullScriptText: '第一场｜咖啡厅\n甲：你好',
          beats: [{ beatIndex: 1, location: '咖啡厅', sceneHeading: '第一场｜咖啡厅', visualAction: '对话', dialogue: '甲：你好' }],
          characters: [{ name: '甲', role: '主角', traits: '' }],
          locations: [{ name: '咖啡厅', description: '' }],
          props: [],
          summary: '测试',
          estimatedDurationSec: 15,
        },
      },
    } as unknown as BatchItemDTO

    expect(resolveStageSkillUpdateInfo('script_analysis', standardizedItem, skillV2)).not.toBeNull()
    const banner = getStaleBannerModel({
      activeStage: 'script_analysis',
      item: standardizedItem,
      activeStageSkill: skillV2,
      storyboardSkill: skillV2,
      dismissedKeys: new Set(),
    })
    expect(banner?.headline).toContain('S1 Skill 已更新')

    // Exempt placeholder (no arkModel) remains ignored
    const exemptItem = {
      ...standardizedItem,
      stageOutputs: {
        script_analysis: { ...standardizedItem.stageOutputs.script_analysis!, arkModel: null },
      },
    } as unknown as BatchItemDTO
    expect(getUpdatedStageSkillInfo('script_analysis', exemptItem, skillV2)).toBeNull()

    // Stage1ScriptAnalysisView UI renders standardized badge & action button without "已跳过视频解析"
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        <Stage1ScriptAnalysisView
          projectId="proj-1"
          item={standardizedItem}
          artifact={standardizedItem.stageOutputs.script_analysis!}
          stageState={standardizedItem.stageStates.script_analysis!}
          running={false}
          saving={false}
          isTrialView={false}
          canManageSkills={true}
          onRunStage={vi.fn(async () => {})}
          onSaveDraft={vi.fn(async () => {})}
          onApproveAndNext={vi.fn(async () => {})}
          onNotify={vi.fn()}
        />,
      )
    })
    expect(host.textContent).toContain('经 S1 Skill 解析标准化')
    expect(host.textContent).toContain('按当前 S1 Skill 重新解析并格式化')
    expect(host.textContent).not.toContain('已跳过视频解析')
    act(() => root.unmount())
    host.remove()
  })
})
