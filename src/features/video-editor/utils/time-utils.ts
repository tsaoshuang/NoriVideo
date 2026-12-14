import { VideoClip, ComputedClip, VideoEditorProject } from '../types/editor.types'

function getTransitionOverlapFrames(clip: VideoClip, nextClip: VideoClip | undefined): number {
    if (!nextClip || !clip.transition || clip.transition.type === 'none') return 0
    const transitionDuration = Math.max(0, clip.transition.durationInFrames || 0)
    if (transitionDuration <= 0) return 0
    return Math.max(0, Math.min(clip.durationInFrames - 1, nextClip.durationInFrames - 1, transitionDuration))
}

/**
 * 计算时间轴总时长 (帧数)
 * 考虑转场重叠
 */
export function calculateTimelineDuration(clips: VideoClip[]): number {
    if (clips.length === 0) return 0

    return clips.reduce((total, clip, index) => {
        let duration = Math.max(0, clip.durationInFrames)

        // 最后一个片段不减去转场时间
        if (index < clips.length - 1) {
            // 转场会让总时长减少（重叠部分）
            duration -= getTransitionOverlapFrames(clip, clips[index + 1])
        }

        return total + duration
    }, 0)
}

/**
 * 计算每个片段的起始帧位置
 * 用于渲染和 UI 显示
 */
export function computeClipPositions(clips: VideoClip[]): ComputedClip[] {
    let currentFrame = 0

    return clips.map((clip, index) => {
        const startFrame = currentFrame
        const endFrame = startFrame + Math.max(0, clip.durationInFrames)

        // 计算下一个片段的起始位置（考虑转场重叠）
        if (index < clips.length - 1) {
            currentFrame = endFrame - getTransitionOverlapFrames(clip, clips[index + 1])
        } else {
            currentFrame = endFrame
        }

        return {
            ...clip,
            startFrame,
            endFrame
        }
    })
}

/**
 * 帧数转时间字符串
 */
export function framesToTime(frames: number, fps: number): string {
    const totalSeconds = frames / fps
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = Math.floor(totalSeconds % 60)
    const milliseconds = Math.floor((totalSeconds % 1) * 100)

    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${milliseconds.toString().padStart(2, '0')}`
}

/**
 * 时间字符串转帧数
 */
export function timeToFrames(time: string, fps: number): number {
    const [minSec, ms] = time.split('.')
    const [minutes, seconds] = minSec.split(':').map(Number)
    const totalSeconds = minutes * 60 + seconds + (parseInt(ms || '0') / 100)
    return Math.round(totalSeconds * fps)
}

/**
 * 生成唯一 ID
 */
export function generateClipId(): string {
    return `clip_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

/**
 * 创建默认编辑器项目
 */
export function createDefaultProject(episodeId: string): VideoEditorProject {
    return {
        id: `editor_${Date.now()}`,
        episodeId,
        schemaVersion: '1.0',
        config: {
            fps: 30,
            width: 1920,
            height: 1080
        },
        timeline: [],
        bgmTrack: []
    }
}
