'use client'

import { useMemo } from 'react'
import type {
  WorkflowSkillFewShotExample,
  WorkflowSkillModelPreferences,
  WorkflowSkillQcRules,
} from '@/lib/batch-workflow/types'
import { diffModelPreferences } from '../stages/_helpers'

export interface SkillConfigDiffItem {
  category: 'meta' | 'fewshot' | 'qc' | 'model'
  label: string
  detail: string
}

function stableStr(val: unknown): string {
  return JSON.stringify(val ?? null)
}

export function computeSkillConfigDiffs(params: {
  before: {
    name?: string | null
    description?: string | null
    fewShotExamples?: readonly WorkflowSkillFewShotExample[] | null
    qcRules?: WorkflowSkillQcRules | null
    modelPreferences?: WorkflowSkillModelPreferences | null
  }
  after: {
    name?: string | null
    description?: string | null
    fewShotExamples?: readonly WorkflowSkillFewShotExample[] | null
    qcRules?: WorkflowSkillQcRules | null
    modelPreferences?: WorkflowSkillModelPreferences | null
  }
}): SkillConfigDiffItem[] {
  const items: SkillConfigDiffItem[] = []
  const b = params.before
  const a = params.after

  if (a.name && b.name && a.name.trim() !== b.name.trim()) {
    items.push({ category: 'meta', label: '名称', detail: `${b.name} → ${a.name}` })
  }
  if ((a.description || '').trim() !== (b.description || '').trim()) {
    items.push({ category: 'meta', label: '定位说明', detail: '已更新描述' })
  }

  const bFew = Array.isArray(b.fewShotExamples) ? b.fewShotExamples : []
  const aFew = Array.isArray(a.fewShotExamples) ? a.fewShotExamples : []
  if (stableStr(bFew) !== stableStr(aFew)) {
    items.push({
      category: 'fewshot',
      label: 'Few-Shot 范例',
      detail: `${bFew.length} 条 → ${aFew.length} 条`,
    })
  }

  const bQc = b.qcRules || {}
  const aQc = a.qcRules || {}
  const qcLabels: Array<[keyof WorkflowSkillQcRules, string]> = [
    ['minShots', '最少镜头'],
    ['maxShots', '最多镜头'],
    ['maxChars', '最大字数'],
    ['maxShotDurationSec', '单镜上限(s)'],
    ['requiredKeywords', '必含关键词'],
    ['forbiddenKeywords', '禁用词'],
    ['checklist', '自查清单'],
  ]
  for (const [key, label] of qcLabels) {
    if (stableStr(bQc[key]) !== stableStr(aQc[key])) {
      const beforeVal = Array.isArray(bQc[key])
        ? `${(bQc[key] as string[]).length} 项`
        : bQc[key] != null
          ? String(bQc[key])
          : '未设'
      const afterVal = Array.isArray(aQc[key])
        ? `${(aQc[key] as string[]).length} 项`
        : aQc[key] != null
          ? String(aQc[key])
          : '清除'
      items.push({ category: 'qc', label: `质检 · ${label}`, detail: `${beforeVal} → ${afterVal}` })
    }
  }

  const modelDiffs = diffModelPreferences(
    (b.modelPreferences || null) as Record<string, unknown> | null,
    (a.modelPreferences || null) as Record<string, unknown> | null,
  )
  for (const diff of modelDiffs) {
    items.push({
      category: 'model',
      label: `模型偏好 · ${diff.key}`,
      detail: `${diff.before === undefined ? '默认' : String(diff.before)} → ${diff.after === undefined ? '默认' : String(diff.after)}`,
    })
  }

  return items
}

export function SkillConfigDiffSummary({
  before,
  after,
}: {
  before: Parameters<typeof computeSkillConfigDiffs>[0]['before']
  after: Parameters<typeof computeSkillConfigDiffs>[0]['after']
}) {
  const diffs = useMemo(() => computeSkillConfigDiffs({ before, after }), [before, after])
  if (diffs.length === 0) return null

  return (
    <div className="wf-skill-config-diffs" aria-label="结构化配置改动摘要">
      {diffs.map((item, idx) => (
        <span key={`${item.category}-${item.label}-${idx}`} className={`wf-skill-diff-pill is-${item.category}`}>
          <strong>{item.label}</strong>
          <span>{item.detail}</span>
        </span>
      ))}
    </div>
  )
}
