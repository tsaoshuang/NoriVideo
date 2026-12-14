import { frameosCharacterBindingFromMetadata } from './material-category'
import { isUserManagedMaterial } from './material-inherit'

// Canvas file replacement is narrower than editing an asset's name/category.
// Keep toolbox provenance and independent library deletion rules intact.
export function canvasReplacementBlock(item: {source:string;metadata?:unknown;status:string;type:string;canEdit?:boolean}) {
  if (item.canEdit !== true) return '无权覆盖共享原件，可通过“编辑”另存个人副本'
  if (item.status !== 'ready') return '素材尚未就绪'
  if (frameosCharacterBindingFromMetadata(item.metadata)) return '已绑定作品角色，请在作品资产中替换'
  if (item.type !== 'image' && item.type !== 'audio') return '仅支持图片和音频'
  if (item.source !== 'toolbox' && !isUserManagedMaterial(item)) return '请在原作品资产中更新此文件'
  return ''
}
