export type WorkflowVisualStyleCategory =
  | 'live_action'
  | 'chinese_cg'
  | 'anime_2d'
  | 'atmosphere_global'

export interface WorkflowVisualStylePreset {
  id: string
  name: string
  description: string
  prompt: string
  thumbnailUrl: string
  category: WorkflowVisualStyleCategory
  featured?: boolean
}

export const WORKFLOW_VISUAL_STYLE_CATEGORIES: ReadonlyArray<{
  id: 'all' | WorkflowVisualStyleCategory
  label: string
}> = [
  { id: 'all', label: '全部风格' },
  { id: 'live_action', label: '真人影视' },
  { id: 'chinese_cg', label: '国风 3D / CG' },
  { id: 'anime_2d', label: '二次元与动画' },
  { id: 'atmosphere_global', label: '氛围与海外' },
]

export const WORKFLOW_VISUAL_STYLE_PRESETS: ReadonlyArray<WorkflowVisualStylePreset> = [
  {
    id: 'realistic-modern',
    name: '真人现代短剧',
    description: '真人短剧电影级质感',
    prompt: '真人短剧电影级质感，电影大画幅摄影风格，8K超高清，自然电影景深与真实光影，自然皮肤与服饰纹理，写实人物',
    thumbnailUrl: '/images/workflow-styles/realistic-modern.webp',
    category: 'live_action',
    featured: true,
  },
  {
    id: 'retro-era-drama',
    name: '年代怀旧短剧',
    description: '八九十年代年代剧',
    prompt: '八九十年代国产年代剧质感，真人实拍，写实人物，暖调自然光影（室内为暖黄灯光，室外为柔和日光），低饱和复古暖调（砖红、墨绿、藏青、米黄），轻微胶片颗粒与柔焦，场景与道具符合八九十年代时代特征，人物服饰发型带有年代特征，自然淡妆，温情怀旧的氛围，电影级摄影，8K超清',
    thumbnailUrl: '/images/workflow-styles/retro-era-drama.webp',
    category: 'live_action',
  },
  {
    id: 'chinese-3d-anime',
    name: '国风3D动漫',
    description: '国风3D CG写实画风',
    prompt: '极高精细度的3D CG写实画风，类似顶级国漫3D视觉，电影级光影渲染与写实材质质感',
    thumbnailUrl: '/images/workflow-styles/chinese-3d-anime.webp',
    category: 'chinese_cg',
    featured: true,
  },
  {
    id: 'korean-fantasy-cg',
    name: '日韩风-2.5D唯美幻想CG',
    description: '韩系网游CG级别',
    prompt: '顶级韩系网游CG级别，虚幻引擎5写实质感，极致唯美的精致五官与晶莹剔透的肤质，日式剔透光斑与逆光氛围，细腻柔和的色彩过渡，高级唯美幻想风，纯净无暇的画面表现，8K高分辨率',
    thumbnailUrl: '/images/workflow-styles/korean-fantasy-cg.webp',
    category: 'chinese_cg',
    featured: true,
  },
  {
    id: 'republican-wong-kar-wai',
    name: '民国旧影-王家卫',
    description: '民国老上海复古调色',
    prompt: '电影《花样年华》式复古调色，民国老上海风情，暖黄色钨丝灯光影，留声机时代的做旧胶片感，高对比度低调照明，浓郁的情绪氛围感摄影，超写实细节',
    thumbnailUrl: '/images/workflow-styles/republican-wong-kar-wai.webp',
    category: 'atmosphere_global',
  },
  {
    id: 'ancient-realistic',
    name: '古风真人短剧',
    description: '中式正剧考究质感',
    prompt: '中式正剧，考究质感，东方古典美学，8K画质，真实皮肤质感，超写实，电影级摄影',
    thumbnailUrl: '/images/workflow-styles/ancient-realistic.webp',
    category: 'live_action',
    featured: true,
  },
  {
    id: 'xianxia-fantasy',
    name: '玄幻修仙风格',
    description: '东方玄幻3D CG',
    prompt: '东方玄幻史诗级3D CG，类似顶级国漫3D视觉，电影级光影渲染与写实材质质感',
    thumbnailUrl: '/images/workflow-styles/xianxia-fantasy.webp',
    category: 'chinese_cg',
  },
  {
    id: 'cantonese-realistic',
    name: '粤语真人短剧',
    description: '港粤都市粤语对白',
    prompt: '粤语真人短剧，人物全程使用地道粤语口语对白（广府、香港口音），吐字清晰，禁止普通话口音，口型与粤语对白同步；当代港粤都市电影质感，港式电影调色（阴影偏青绿、高光偏暖橙，空气湿润有光晕），霓虹灯、街灯与室内暖光混合照明，密集的唐楼、骑楼、茶餐厅、天桥和窄街，人物衣着利落生活化，电影感构图与浅景深，细腻胶片颗粒，真实皮肤纹理，写实人物，8K超高清',
    thumbnailUrl: '/images/workflow-styles/cantonese-realistic.webp',
    category: 'live_action',
  },
  {
    id: 'documentary-realism',
    name: '纪录片写实',
    description: '电影机实拍的纪实质感',
    prompt: '纪录片式真人实拍质感，ARRI Alexa 电影机拍摄，50mm 定焦镜头，柯达电影胶片颗粒，自然光线为主、光源真实可溯，真实皮肤纹理（毛孔、细纹、自然瑕疵），无美颜无磨皮，色彩克制低饱和，轻微手持呼吸感，生活化真实场景，写实人物',
    thumbnailUrl: '/images/workflow-styles/documentary-realism.webp',
    category: 'live_action',
  },
  {
    id: 'chinese-classic-2d',
    name: '中国学派手绘动画',
    description: '八十年代国产经典手绘动画',
    prompt: '八十年代中国学派传统二维手绘动画风格，黑色墨线勾勒轮廓、线条有粗细变化，单线平涂、平面装饰化色块，低饱和传统矿物色（朱砂红、石青、赭石、藤黄），融合戏曲脸谱与民间年画的造型元素，人物造型夸张概括、富有舞台表演感，背景为水墨写意山水与古建筑，复古胶片颗粒，古朴奇幻的志怪氛围',
    thumbnailUrl: '/images/workflow-styles/chinese-classic-2d.webp',
    category: 'anime_2d',
  },
  {
    id: 'hk-tvb-retro',
    name: '港剧年代风',
    description: '九十年代港剧画面，粤语对白',
    prompt: '九十年代港剧，人物全程使用地道粤语口语对白（香港口音），吐字清晰，禁止普通话口音，口型与粤语对白同步；九十年代香港电视剧画面质感，真人实拍，影棚内暖黄柔光，港剧式低饱和调色，轻微柔焦与胶片颗粒，带少许老式电视画面噪点，稳定的电视剧机位，人物为九十年代港剧演员的妆发造型（自然浓眉、哑光红唇、蓬松吹发或大波浪、油亮背头），服饰带垫肩、高腰等年代剪裁，妆容真实自然、表演情绪饱满，港式旧楼家居、茶餐厅、警署等年代场景，写实人物',
    thumbnailUrl: '/images/workflow-styles/hk-tvb-retro.webp',
    category: 'live_action',
  },
  {
    id: 'kids-animation',
    name: '儿童动画风格',
    description: '童趣色彩鲜艳',
    prompt: '儿童动画，动画主角，色彩鲜艳大胆，带有童趣和探索精神。光影略带梦幻感',
    thumbnailUrl: '/images/workflow-styles/kids-animation.webp',
    category: 'anime_2d',
  },
  {
    id: 'anime',
    name: '动漫风格',
    description: '二次元动漫',
    prompt: '动漫风格，二次元，高清晰度，高对比度，色彩鲜艳，4k',
    thumbnailUrl: '/images/workflow-styles/anime.webp',
    category: 'anime_2d',
    featured: true,
  },
  {
    id: 'anime-cel-shading',
    name: '日系赛璐璐风',
    description: '日系赛璐璐2D手绘',
    prompt: '日系赛璐璐风，2D 手绘为主，线条清晰简洁，色彩对比鲜明，角色比例适度夸张，动作张力拉满，anime style, cel shading, clean linework, vibrant colors, dynamic poses',
    thumbnailUrl: '/images/workflow-styles/anime-cel-shading.webp',
    category: 'anime_2d',
  },
  {
    id: 'chinese-horror',
    name: '新中式怪谈',
    description: '中式民俗悬疑',
    prompt: '中式民俗悬疑电影风格，冷峻幽暗的色调，高反差阴影，雾气弥漫的神秘氛围，极度写实的恐怖美学，电影级布光，细节极度丰富',
    thumbnailUrl: '/images/workflow-styles/chinese-horror.webp',
    category: 'atmosphere_global',
  },
  {
    id: 'modern-vlog',
    name: '现代日常 Vlog 风',
    description: '日常生活Vlog式',
    prompt: '真人现代风格，日常生活场景，Vlog式代入感镜头，自然阳光漫反射，真实生活环境的烟火气质感，写实人物，温馨松弛的氛围，人物与日常物体动作自然流畅，极具亲和力的物理交互，纯净无字画面，8K超清',
    thumbnailUrl: '/images/workflow-styles/modern-vlog.webp',
    category: 'live_action',
  },
  {
    id: 'modern-suspense',
    name: '现代悬疑电影',
    description: '犯罪悬疑电影质感',
    prompt: '真人现代风格，犯罪悬疑电影质感，高反差冷硬光影（Low-key lighting），暗部细节丰富，真实的粗粝感与微出汗的皮肤纹理，写实人物，动作充满张力与紧张感，物体互动带有强烈的物理重量感与真实碰撞，纯净宽银幕构图',
    thumbnailUrl: '/images/workflow-styles/modern-suspense.webp',
    category: 'atmosphere_global',
  },
  {
    id: 'western-urban',
    name: '欧美都市风格',
    description: '院线电影级欧美质感',
    prompt: '院线电影级真人实拍影像，电影感光影构图，复古胶片肌理质感，高级电影氛围；欧美外籍模特面部，深邃眼窝、高挺鼻梁、立体欧美五官轮廓；完全去油腻高级质感；欧美化都市背景，欧美极简现代都市风格，细节极致清晰 8K 高清',
    thumbnailUrl: '/images/workflow-styles/western-urban.webp',
    category: 'atmosphere_global',
  },
  {
    id: 'chibi-cute',
    name: 'Q版萌系风格',
    description: '2-3头身Q版萌系',
    prompt: '角色比例极度夸张，头身比多为 2-3 头身，五官圆润可爱，动作呆萌俏皮，色彩鲜艳明快，剧情轻松搞笑，主打治愈和可爱感',
    thumbnailUrl: '/images/workflow-styles/chibi-cute.webp',
    category: 'anime_2d',
  },
  {
    id: 'hardcore-comic',
    name: '硬核美漫风',
    description: '顶级美式漫画风格',
    prompt: '顶级美式漫画（Graphic Novel）风格，硬派视觉美学，高反差大面积黑影（美漫阴影排线），美漫经典高饱和度色彩块，极具爆发力的动态透视，全程使用英文对话，禁止使用其他语言',
    thumbnailUrl: '/images/workflow-styles/hardcore-comic.webp',
    category: 'atmosphere_global',
  },
]

const PRESET_MAP = new Map<string, WorkflowVisualStylePreset>(
  WORKFLOW_VISUAL_STYLE_PRESETS.map((preset) => [preset.id, preset]),
)

export const CUSTOM_VISUAL_STYLE_ID = 'custom'

export function findWorkflowVisualStyle(styleId: string | null | undefined): WorkflowVisualStylePreset | null {
  if (!styleId) return null
  return PRESET_MAP.get(styleId.trim()) ?? null
}

export function getFeaturedWorkflowVisualStyles(): WorkflowVisualStylePreset[] {
  return WORKFLOW_VISUAL_STYLE_PRESETS.filter((preset) => preset.featured)
}

export interface EffectiveWorkflowVisualStyle {
  id: string | null
  name: string | null
  prompt: string | null
  thumbnailUrl: string | null
  isCustom: boolean
}

export function resolveEffectiveWorkflowVisualStyle(config?: {
  visualStyleId?: string | null
  visualStyleName?: string | null
  visualStylePrompt?: string | null
} | null): EffectiveWorkflowVisualStyle {
  if (!config) {
    return { id: null, name: null, prompt: null, thumbnailUrl: null, isCustom: false }
  }
  const rawId = typeof config.visualStyleId === 'string' ? config.visualStyleId.trim() : ''
  const rawName = typeof config.visualStyleName === 'string' ? config.visualStyleName.trim() : ''
  const rawPrompt = typeof config.visualStylePrompt === 'string' ? config.visualStylePrompt.trim() : ''

  if (rawId && rawId !== CUSTOM_VISUAL_STYLE_ID) {
    const preset = findWorkflowVisualStyle(rawId)
    if (preset) {
      return {
        id: preset.id,
        name: rawName || preset.name,
        prompt: rawPrompt || preset.prompt,
        thumbnailUrl: preset.thumbnailUrl,
        isCustom: false,
      }
    }
  }

  if (rawPrompt) {
    return {
      id: rawId || CUSTOM_VISUAL_STYLE_ID,
      name: rawName || '自定义画面风格',
      prompt: rawPrompt,
      thumbnailUrl: null,
      isCustom: true,
    }
  }

  return { id: null, name: null, prompt: null, thumbnailUrl: null, isCustom: false }
}

/**
 * Maps a 20-preset visual style ID to the closest legacy projectStyle bucket
 * so project cards and downstream legacy views stay visually consistent.
 */
export function mapVisualStyleToProjectStyle(
  styleId: string | null | undefined,
): 'live-action' | 'anime-3d' | 'anime-2.5d' | 'anime-2d' {
  if (!styleId) return 'live-action'
  if (styleId === 'chinese-3d-anime' || styleId === 'xianxia-fantasy') return 'anime-3d'
  if (styleId === 'korean-fantasy-cg') return 'anime-2.5d'
  if (
    styleId === 'chinese-classic-2d'
    || styleId === 'kids-animation'
    || styleId === 'anime'
    || styleId === 'anime-cel-shading'
    || styleId === 'chibi-cute'
    || styleId === 'hardcore-comic'
  ) {
    return 'anime-2d'
  }
  return 'live-action'
}
