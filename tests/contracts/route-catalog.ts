export type RouteCategory =
  | 'assets'
  | 'asset-hub'
  | 'novel-promotion'
  | 'projects'
  | 'tasks'
  | 'user'
  | 'auth'
  | 'infra'
  | 'system'

export type RouteContractGroup =
  | 'llm-observe-routes'
  | 'direct-submit-routes'
  | 'crud-assets-routes'
  | 'crud-asset-hub-routes'
  | 'crud-novel-promotion-routes'
  | 'task-infra-routes'
  | 'assignment-routes'
  | 'user-project-routes'
  | 'auth-routes'
  | 'infra-routes'

export type RouteCatalogEntry = {
  routeFile: string
  category: RouteCategory
  contractGroup: RouteContractGroup
}

const ROUTE_FILES = [
  'src/app/api/admin/accounts/[userId]/concurrency/route.ts',
  'src/app/api/admin/accounts/[userId]/credits/route.ts',
  'src/app/api/admin/accounts/[userId]/route.ts',
  'src/app/api/admin/accounts/bulk-credits/route.ts',
  'src/app/api/admin/accounts/concurrency/route.ts',
  'src/app/api/admin/accounts/route.ts',
  'src/app/api/admin/activity/[userId]/route.ts',
  'src/app/api/admin/activity/route.ts',
  'src/app/api/admin/compute-ledger/entries/route.ts',
  'src/app/api/admin/compute-ledger/import/rollback/route.ts',
  'src/app/api/admin/compute-ledger/import/route.ts',
  'src/app/api/admin/compute-ledger/overview/route.ts',
  'src/app/api/admin/compute-ledger/projects/[id]/route.ts',
  'src/app/api/admin/compute-ledger/projects/route.ts',
  'src/app/api/admin/compute-ledger/report/route.ts',
  'src/app/api/admin/compute-ledger/settings/route.ts',
  'src/app/api/admin/compute-ledger/sync/route.ts',
  'src/app/api/admin/compute-ledger/work-candidates/route.ts',
  'src/app/api/admin/download-logs/route.ts',
  'src/app/api/admin/mp/channels/[id]/archive/route.ts',
  'src/app/api/admin/mp/channels/[id]/url-link/route.ts',
  'src/app/api/admin/mp/channels/route.ts',
  'src/app/api/admin/mp/releases/[releaseId]/approve/route.ts',
  'src/app/api/admin/mp/releases/[releaseId]/reject/route.ts',
  'src/app/api/admin/mp/releases/[releaseId]/route.ts',
  'src/app/api/admin/mp/releases/route.ts',
  'src/app/api/admin/mp/reports/[id]/route.ts',
  'src/app/api/admin/mp/reports/route.ts',
  'src/app/api/admin/mp/slots/[id]/route.ts',
  'src/app/api/admin/mp/slots/route.ts',
  'src/app/api/admin/mp/stats/route.ts',
  'src/app/api/admin/mp/topics/[id]/route.ts',
  'src/app/api/admin/mp/topics/route.ts',
  'src/app/api/admin/mp/uploads/route.ts',
  'src/app/api/admin/mp/works/[id]/ban/route.ts',
  'src/app/api/admin/mp/works/[id]/unban/route.ts',
  'src/app/api/admin/mp/works/route.ts',
  'src/app/api/admin/redemption-codes/route.ts',
  'src/app/api/admin/services/models/route.ts',
  'src/app/api/admin/services/probe/route.ts',
  'src/app/api/admin/services/route.ts',
  'src/app/api/asset-hub/ai-design-character/route.ts',
  'src/app/api/asset-hub/ai-design-location/route.ts',
  'src/app/api/asset-hub/ai-modify-character/route.ts',
  'src/app/api/asset-hub/ai-modify-location/route.ts',
  'src/app/api/asset-hub/ai-modify-prop/route.ts',
  'src/app/api/asset-hub/appearances/route.ts',
  'src/app/api/asset-hub/character-voice/route.ts',
  'src/app/api/asset-hub/characters/[characterId]/appearances/[appearanceIndex]/route.ts',
  'src/app/api/asset-hub/characters/[characterId]/route.ts',
  'src/app/api/asset-hub/characters/route.ts',
  'src/app/api/asset-hub/folders/[folderId]/route.ts',
  'src/app/api/asset-hub/folders/route.ts',
  'src/app/api/asset-hub/generate-image/route.ts',
  'src/app/api/asset-hub/locations/[locationId]/route.ts',
  'src/app/api/asset-hub/locations/route.ts',
  'src/app/api/asset-hub/modify-image/route.ts',
  'src/app/api/asset-hub/picker/route.ts',
  'src/app/api/asset-hub/reference-to-character/route.ts',
  'src/app/api/asset-hub/select-image/route.ts',
  'src/app/api/asset-hub/undo-image/route.ts',
  'src/app/api/asset-hub/update-asset-label/route.ts',
  'src/app/api/asset-hub/upload-image/route.ts',
  'src/app/api/asset-hub/upload-temp/route.ts',
  'src/app/api/asset-hub/voice-design/route.ts',
  'src/app/api/asset-hub/voices/[id]/route.ts',
  'src/app/api/asset-hub/voices/route.ts',
  'src/app/api/asset-hub/voices/upload/route.ts',
  'src/app/api/assets/[assetId]/copy/route.ts',
  'src/app/api/assets/[assetId]/generate/route.ts',
  'src/app/api/assets/[assetId]/modify-render/route.ts',
  'src/app/api/assets/[assetId]/revert-render/route.ts',
  'src/app/api/assets/[assetId]/route.ts',
  'src/app/api/assets/[assetId]/select-render/route.ts',
  'src/app/api/assets/[assetId]/update-label/route.ts',
  'src/app/api/assets/[assetId]/variants/[variantId]/route.ts',
  'src/app/api/assets/route.ts',
  'src/app/api/auth/[...nextauth]/route.ts',
  'src/app/api/auth/change-password/route.ts',
  'src/app/api/auth/register/route.ts',
  'src/app/api/batch-workflow/extract-script-text/route.ts',
  'src/app/api/batch-workflow/runs/[runId]/items/[itemId]/pacing/route.ts',
  'src/app/api/billing/redeem-code/route.ts',
  'src/app/api/collaboration/assignments/[assignmentId]/route.ts',
  'src/app/api/collaboration/assignments/[assignmentId]/navigation/route.ts',
  'src/app/api/collaboration/assignments/[assignmentId]/storyboard-review/route.ts',
  'src/app/api/collaboration/assignments/[assignmentId]/video-review/route.ts',
  'src/app/api/collaboration/assignments/approve/route.ts',
  'src/app/api/collaboration/assignments/assign/route.ts',
  'src/app/api/collaboration/assignments/batch-approve/route.ts',
  'src/app/api/collaboration/assignments/batch-assign/route.ts',
  'src/app/api/collaboration/assignments/batch-reject/route.ts',
  'src/app/api/collaboration/assignments/candidates/route.ts',
  'src/app/api/collaboration/assignments/count/route.ts',
  'src/app/api/collaboration/assignments/counts/route.ts',
  'src/app/api/collaboration/assignments/list/route.ts',
  'src/app/api/collaboration/assignments/mark-complete/route.ts',
  'src/app/api/collaboration/assignments/my/route.ts',
  'src/app/api/collaboration/assignments/pending-review-count/route.ts',
  'src/app/api/collaboration/assignments/pending-review/route.ts',
  'src/app/api/collaboration/assignments/reject/route.ts',
  'src/app/api/collaboration/assignments/reopen/route.ts',
  'src/app/api/collaboration/assignments/submit/route.ts',
  'src/app/api/compute-ledger/entries/[id]/route.ts',
  'src/app/api/compute-ledger/entries/route.ts',
  'src/app/api/compute-ledger/me/route.ts',
  'src/app/api/compute-ledger/project-options/route.ts',
  'src/app/api/cos/image/route.ts',
  'src/app/api/creative/projects/collaboration/assignments/[action]/route.ts',
  'src/app/api/feedback/route.ts',
  'src/app/api/files/[...path]/route.ts',
  'src/app/api/frameos/character-voices/[characterId]/route.ts',
  'src/app/api/frameos/generation-config/route.ts',
  'src/app/api/frameos/generation-quote/route.ts',
  'src/app/api/frameos/materials/[materialId]/download/route.ts',
  'src/app/api/frameos/materials/[materialId]/replace-image/route.ts',
  'src/app/api/frameos/materials/[materialId]/route.ts',
  'src/app/api/frameos/materials/bulk-delete/route.ts',
  'src/app/api/frameos/materials/route.ts',
  'src/app/api/frameos/toolbox/assets/route.ts',
  'src/app/api/frameos/toolbox/generate/route.ts',
  'src/app/api/frameos/toolbox/materials/route.ts',
  'src/app/api/interactive/[workId]/assets/route.ts',
  'src/app/api/interactive/[workId]/chapters/route.ts',
  'src/app/api/interactive/[workId]/publish/channels/[id]/archive/route.ts',
  'src/app/api/interactive/[workId]/publish/channels/[id]/url-link/route.ts',
  'src/app/api/interactive/[workId]/publish/channels/route.ts',
  'src/app/api/interactive/[workId]/publish/listing/route.ts',
  'src/app/api/interactive/[workId]/publish/offline/route.ts',
  'src/app/api/interactive/[workId]/publish/online/route.ts',
  'src/app/api/interactive/[workId]/publish/releases/[releaseId]/go-live/route.ts',
  'src/app/api/interactive/[workId]/publish/releases/route.ts',
  'src/app/api/interactive/[workId]/publish/route.ts',
  'src/app/api/interactive/[workId]/publish/stats/route.ts',
  'src/app/api/interactive/[workId]/route.ts',
  'src/app/api/interactive/route.ts',
  'src/app/api/invites/students/[studentUserId]/access/route.ts',
  'src/app/api/mp/auth/login/route.ts',
  'src/app/api/mp/dy/login/route.ts',
  'src/app/api/mp/dy/play/route.ts',
  'src/app/api/mp/dy/save/route.ts',
  'src/app/api/mp/dy/shares/route.ts',
  'src/app/api/mp/dy/track/route.ts',
  'src/app/api/mp/home/route.ts',
  'src/app/api/mp/me/favorites/route.ts',
  'src/app/api/mp/me/history/route.ts',
  'src/app/api/mp/me/reservations/route.ts',
  'src/app/api/mp/me/route.ts',
  'src/app/api/mp/rankings/[kind]/route.ts',
  'src/app/api/mp/releases/[releaseId]/stats/route.ts',
  'src/app/api/mp/reports/route.ts',
  'src/app/api/mp/saves/[slug]/route.ts',
  'src/app/api/mp/search/route.ts',
  'src/app/api/mp/shares/route.ts',
  'src/app/api/mp/subscriptions/route.ts',
  'src/app/api/mp/topics/[slug]/route.ts',
  'src/app/api/mp/track/route.ts',
  'src/app/api/mp/works/route.ts',
  'src/app/api/mp/works/[slug]/favorite/route.ts',
  'src/app/api/mp/works/[slug]/play/route.ts',
  'src/app/api/mp/works/[slug]/rating/route.ts',
  'src/app/api/mp/works/[slug]/reservation/route.ts',
  'src/app/api/mp/works/[slug]/route.ts',
  'src/app/api/mp/wxacode/route.ts',
  'src/app/api/storage/sign/route.ts',
  'src/app/api/novel-promotion/[projectId]/ai-create-character/route.ts',
  'src/app/api/novel-promotion/[projectId]/ai-create-location/route.ts',
  'src/app/api/novel-promotion/[projectId]/ai-modify-appearance/route.ts',
  'src/app/api/novel-promotion/[projectId]/ai-modify-location/route.ts',
  'src/app/api/novel-promotion/[projectId]/ai-modify-prop/route.ts',
  'src/app/api/novel-promotion/[projectId]/ai-modify-shot-prompt/route.ts',
  'src/app/api/novel-promotion/[projectId]/analyze-global/route.ts',
  'src/app/api/novel-promotion/[projectId]/analyze-shot-variants/route.ts',
  'src/app/api/novel-promotion/[projectId]/analyze/route.ts',
  'src/app/api/novel-promotion/[projectId]/assets/route.ts',
  'src/app/api/novel-promotion/[projectId]/asset-extraction/route.ts',
  'src/app/api/novel-promotion/[projectId]/character-profile/batch-confirm/route.ts',
  'src/app/api/novel-promotion/[projectId]/character-profile/confirm/route.ts',
  'src/app/api/novel-promotion/[projectId]/character-audition/route.ts',
  'src/app/api/novel-promotion/[projectId]/character-voice/route.ts',
  'src/app/api/novel-promotion/[projectId]/character/appearance/route.ts',
  'src/app/api/novel-promotion/[projectId]/character/confirm-selection/route.ts',
  'src/app/api/novel-promotion/[projectId]/character/route.ts',
  'src/app/api/novel-promotion/[projectId]/cleanup-unselected-images/route.ts',
  'src/app/api/novel-promotion/[projectId]/clips/[clipId]/route.ts',
  'src/app/api/novel-promotion/[projectId]/clips/route.ts',
  'src/app/api/novel-promotion/[projectId]/copy-from-global/route.ts',
  'src/app/api/novel-promotion/[projectId]/download-images/route.ts',
  'src/app/api/novel-promotion/[projectId]/download-videos/route.ts',
  'src/app/api/novel-promotion/[projectId]/download-voices/route.ts',
  'src/app/api/novel-promotion/[projectId]/editor/route.ts',
  'src/app/api/novel-promotion/[projectId]/episodes/[episodeId]/route.ts',
  'src/app/api/novel-promotion/[projectId]/episodes/batch/route.ts',
  'src/app/api/novel-promotion/[projectId]/episodes/route.ts',
  'src/app/api/novel-promotion/[projectId]/episodes/split-by-markers/route.ts',
  'src/app/api/novel-promotion/[projectId]/episodes/split/route.ts',
  'src/app/api/novel-promotion/[projectId]/export-artifact/route.ts',
  'src/app/api/novel-promotion/[projectId]/export-history/route.ts',
  'src/app/api/novel-promotion/[projectId]/export-manifest/route.ts',
  'src/app/api/novel-promotion/[projectId]/export-preflight-review/route.ts',
  'src/app/api/novel-promotion/[projectId]/export-queue/route.ts',
  'src/app/api/novel-promotion/[projectId]/generate-character-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/generate-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/generate-video/route.ts',
  'src/app/api/novel-promotion/[projectId]/insert-panel/route.ts',
  'src/app/api/novel-promotion/[projectId]/import-asset-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/import-pipeline/route.ts',
  'src/app/api/novel-promotion/[projectId]/lip-sync/route.ts',
  'src/app/api/novel-promotion/[projectId]/location/confirm-selection/route.ts',
  'src/app/api/novel-promotion/[projectId]/location/route.ts',
  'src/app/api/novel-promotion/[projectId]/modify-asset-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/modify-storyboard-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/panel-link/route.ts',
  'src/app/api/novel-promotion/[projectId]/panel-variant/route.ts',
  'src/app/api/novel-promotion/[projectId]/panel/route.ts',
  'src/app/api/novel-promotion/[projectId]/panel/manual/route.ts',
  'src/app/api/novel-promotion/[projectId]/panels/[panelId]/materials/route.ts',
  'src/app/api/novel-promotion/[projectId]/panel/select-candidate/route.ts',
  'src/app/api/novel-promotion/[projectId]/photography-plan/route.ts',
  'src/app/api/novel-promotion/[projectId]/reference-to-character/route.ts',
  'src/app/api/novel-promotion/[projectId]/regenerate-group/route.ts',
  'src/app/api/novel-promotion/[projectId]/regenerate-panel-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/regenerate-single-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/regenerate-storyboard-text/route.ts',
  'src/app/api/novel-promotion/[projectId]/rebuild-impact/route.ts',
  'src/app/api/novel-promotion/[projectId]/route.ts',
  'src/app/api/novel-promotion/[projectId]/screenplay-conversion/route.ts',
  'src/app/api/novel-promotion/[projectId]/seedance-assets/character/route.ts',
  'src/app/api/novel-promotion/[projectId]/script-to-storyboard-stream/route.ts',
  'src/app/api/novel-promotion/[projectId]/select-character-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/select-location-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/speaker-voice/route.ts',
  'src/app/api/novel-promotion/[projectId]/story-to-script-stream/route.ts',
  'src/app/api/novel-promotion/[projectId]/storyboard-group/route.ts',
  'src/app/api/novel-promotion/[projectId]/storyboards/route.ts',
  'src/app/api/novel-promotion/[projectId]/timeline/route.ts',
  'src/app/api/novel-promotion/[projectId]/undo-regenerate/route.ts',
  'src/app/api/novel-promotion/[projectId]/update-appearance/route.ts',
  'src/app/api/novel-promotion/[projectId]/update-asset-label/route.ts',
  'src/app/api/novel-promotion/[projectId]/update-location/route.ts',
  'src/app/api/novel-promotion/[projectId]/update-prompt/route.ts',
  'src/app/api/novel-promotion/[projectId]/upload-asset-image/route.ts',
  'src/app/api/novel-promotion/[projectId]/video-proxy/route.ts',
  'src/app/api/novel-promotion/[projectId]/video-urls/route.ts',
  'src/app/api/novel-promotion/[projectId]/voice-analyze/route.ts',
  'src/app/api/novel-promotion/[projectId]/voice-design/route.ts',
  'src/app/api/novel-promotion/[projectId]/voice-generate/route.ts',
  'src/app/api/novel-promotion/[projectId]/voice-lines/route.ts',
  'src/app/api/novel-promotion/[projectId]/voice-mapping/route.ts',
  'src/app/api/novel-promotion/episodes/[episodeId]/storyboards/route.ts',
  'src/app/api/projects/[projectId]/assets/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/agent/chat/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/agent/models/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/agent/threads/[threadId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/agent/threads/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/document/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/edges/[edgeId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/edges/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/generate-text/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/generate-storyboard/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/generate/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/generation-tasks/[taskId]/retry/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/generation-tasks/[taskId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/generation-tasks/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/materials/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/nodes/[nodeId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/nodes/[nodeId]/playlist-render/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/nodes/[nodeId]/playlist-review/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/nodes/[nodeId]/studio-document/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/nodes/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/operations/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/operations/tasks/[taskId]/retry/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/operations/tasks/[taskId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/ops/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/production-sync/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/revisions/route.ts',
  'src/app/api/projects/[projectId]/canvas/[canvasId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/templates/[templateId]/route.ts',
  'src/app/api/projects/[projectId]/canvas/templates/route.ts',
  'src/app/api/projects/[projectId]/canvas/route.ts',
  'src/app/api/projects/[projectId]/costs/route.ts',
  'src/app/api/projects/[projectId]/cover/route.ts',
  'src/app/api/projects/[projectId]/data/route.ts',
  'src/app/api/projects/[projectId]/member-candidates/route.ts',
  'src/app/api/projects/[projectId]/members/route.ts',
  'src/app/api/projects/[projectId]/navigation-state/route.ts',
  'src/app/api/projects/[projectId]/route.ts',
  'src/app/api/projects/[projectId]/workflow-stage-review/route.ts',
  'src/app/api/projects/[projectId]/workflow-state/route.ts',
  'src/app/api/projects/style-reference-analysis/route.ts',
  'src/app/api/projects/recycle-bin/[projectId]/restore/route.ts',
  'src/app/api/projects/recycle-bin/route.ts',
  'src/app/api/projects/route.ts',
  'src/app/api/prompt-templates/route.ts',
  'src/app/api/runs/[runId]/cancel/route.ts',
  'src/app/api/runs/[runId]/events/route.ts',
  'src/app/api/runs/[runId]/route.ts',
  'src/app/api/runs/[runId]/steps/[stepKey]/retry/route.ts',
  'src/app/api/runs/route.ts',
  'src/app/api/service-records/route.ts',
  'src/app/api/sse/route.ts',
  'src/app/api/super-agent/chat-edit/route.ts',
  'src/app/api/super-agent/execute/route.ts',
  'src/app/api/super-agent/plan/route.ts',
  'src/app/api/super-agent/skills/route.ts',
  'src/app/api/system/boot-id/route.ts',
  'src/app/api/system/pricing/route.ts',
  'src/app/api/system/status/route.ts',
  'src/app/api/system/update-check/route.ts',
  'src/app/api/task-target-states/route.ts',
  'src/app/api/tasks/[taskId]/route.ts',
  'src/app/api/tasks/dismiss/route.ts',
  'src/app/api/tasks/route.ts',
  'src/app/api/user-preference/route.ts',
  'src/app/api/user/api-config/route.ts',
  'src/app/api/user/assistant/chat/route.ts',
  'src/app/api/user/api-config/test-connection/route.ts',
  'src/app/api/user/api-config/test-provider/route.ts',
  'src/app/api/user/balance/route.ts',
  'src/app/api/user/costs/details/route.ts',
  'src/app/api/user/costs/route.ts',
  'src/app/api/user/ai-story-expand/route.ts',
  'src/app/api/user/models/route.ts',
  'src/app/api/user/profile/route.ts',
  'src/app/api/user/seedance-assets-config/test/route.ts',
  'src/app/api/user/seedance-assets-config/route.ts',
  'src/app/api/user/storage-config/route.ts',
  'src/app/api/user/transactions/route.ts',
  'src/app/api/video-enhance/[taskId]/download/route.ts',
  'src/app/api/video-enhance/[taskId]/route.ts',
  'src/app/api/video-enhance/route.ts',
  'src/app/api/video-enhance/save-to-path/route.ts',
  'src/app/api/video-enhance/select-directory/route.ts',
  'src/app/api/video-repaint/outline/route.ts',
  'src/app/api/video-repaint/script/route.ts',
  'src/app/api/video-repaint/scripts/[scriptId]/route.ts',
  'src/app/api/video-repaint/scripts/route.ts',
  'src/app/api/video-repaint/understand/route.ts',
  'src/app/api/workflow/projects/[projectId]/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/[stage]/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/[stage]/approve/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/[stage]/cancel/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/[stage]/retry/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/[stage]/run/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/[stage]/unapprove/route.ts',
  'src/app/api/workflow/projects/[projectId]/stages/route.ts',
  'src/app/api/works/[workId]/member-candidates/route.ts',
  'src/app/api/works/[workId]/members/route.ts',
  'src/app/api/works/[workId]/route.ts',
  'src/app/api/works/member-candidates/route.ts',
  'src/app/api/works/projects/move/route.ts',
  'src/app/api/works/recycle-bin/[workId]/restore/route.ts',
  'src/app/api/works/route.ts',
  'src/app/api/workspace/team-overview/route.ts',
  'src/app/api/workspace/team-overview/seats/route.ts',
] as const

function resolveCategory(routeFile: string): RouteCategory {
  if (routeFile.startsWith('src/app/api/assets/')) return 'assets'
  if (routeFile.startsWith('src/app/api/asset-hub/')) return 'asset-hub'
  if (routeFile.startsWith('src/app/api/novel-promotion/')) return 'novel-promotion'
  if (routeFile.startsWith('src/app/api/projects/')) return 'projects'
  if (routeFile.startsWith('src/app/api/workflow/projects/')) return 'projects'
  if (routeFile.startsWith('src/app/api/works/')) return 'projects'
  if (routeFile.startsWith('src/app/api/interactive/')) return 'projects'
  if (routeFile.startsWith('src/app/api/collaboration/assignments/')) return 'projects'
  if (routeFile.startsWith('src/app/api/creative/projects/collaboration/')) return 'projects'
  if (
    routeFile.startsWith('src/app/api/tasks/')
    || routeFile.startsWith('src/app/api/runs/')
    || routeFile === 'src/app/api/task-target-states/route.ts'
  ) {
    return 'tasks'
  }
  if (routeFile.startsWith('src/app/api/user/') || routeFile === 'src/app/api/user-preference/route.ts') return 'user'
  if (routeFile.startsWith('src/app/api/auth/')) return 'auth'
  if (routeFile.startsWith('src/app/api/system/')) return 'system'
  return 'infra'
}

function resolveContractGroup(routeFile: string): RouteContractGroup {
  if (
    routeFile.startsWith('src/app/api/collaboration/assignments/')
    || routeFile.startsWith('src/app/api/creative/projects/collaboration/assignments/')
  ) {
    return 'assignment-routes'
  }
  if (
    routeFile.includes('/ai-')
    || routeFile.includes('/analyze')
    || routeFile.includes('/story-to-script-stream/')
    || routeFile.includes('/script-to-storyboard-stream/')
    || routeFile.includes('/screenplay-conversion/')
    || routeFile.endsWith('/video-repaint/outline/route.ts')
    || routeFile.includes('/reference-to-character/')
    || routeFile.includes('/character-profile/')
    || routeFile.endsWith('/clips/route.ts')
    || routeFile.endsWith('/voice-analyze/route.ts')
  ) {
    return 'llm-observe-routes'
  }
  if (
    routeFile.endsWith('/generate-image/route.ts')
    || routeFile.endsWith('/generate-video/route.ts')
    || routeFile.endsWith('/generate/route.ts')
    || routeFile.endsWith('/modify-image/route.ts')
    || routeFile.endsWith('/modify-render/route.ts')
    || routeFile.endsWith('/voice-design/route.ts')
    || routeFile.endsWith('/episodes/split/route.ts')
    || routeFile.endsWith('/insert-panel/route.ts')
    || routeFile.endsWith('/character-audition/route.ts')
    || routeFile.endsWith('/lip-sync/route.ts')
    || routeFile.endsWith('/modify-asset-image/route.ts')
    || routeFile.endsWith('/modify-storyboard-image/route.ts')
    || routeFile.endsWith('/panel-variant/route.ts')
    || routeFile.endsWith('/regenerate-group/route.ts')
    || routeFile.endsWith('/regenerate-panel-image/route.ts')
    || routeFile.endsWith('/regenerate-single-image/route.ts')
    || routeFile.endsWith('/regenerate-storyboard-text/route.ts')
    || routeFile.endsWith('/voice-generate/route.ts')
  ) {
    return 'direct-submit-routes'
  }
  if (routeFile.startsWith('src/app/api/assets/')) return 'crud-assets-routes'
  if (routeFile.startsWith('src/app/api/asset-hub/')) return 'crud-asset-hub-routes'
  if (routeFile.startsWith('src/app/api/novel-promotion/')) return 'crud-novel-promotion-routes'
  if (
    routeFile.startsWith('src/app/api/tasks/')
    || routeFile.startsWith('src/app/api/runs/')
    || routeFile === 'src/app/api/task-target-states/route.ts'
    || routeFile === 'src/app/api/sse/route.ts'
  ) {
    return 'task-infra-routes'
  }
  if (
    routeFile.startsWith('src/app/api/projects/')
    || routeFile.startsWith('src/app/api/workflow/projects/')
    || routeFile.startsWith('src/app/api/works/')
    || routeFile.startsWith('src/app/api/interactive/')
    || routeFile.startsWith('src/app/api/collaboration/assignments/')
    || routeFile.startsWith('src/app/api/creative/projects/collaboration/')
    || routeFile.startsWith('src/app/api/user/')
  ) {
    return 'user-project-routes'
  }
  if (routeFile.startsWith('src/app/api/auth/')) return 'auth-routes'
  return 'infra-routes'
}

export const ROUTE_CATALOG: ReadonlyArray<RouteCatalogEntry> = ROUTE_FILES.map((routeFile) => ({
  routeFile,
  category: resolveCategory(routeFile),
  contractGroup: resolveContractGroup(routeFile),
}))

export const ROUTE_COUNT = ROUTE_CATALOG.length
