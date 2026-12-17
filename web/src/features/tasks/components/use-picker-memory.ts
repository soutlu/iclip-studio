import { useState } from 'react'
import type { CatalogImage, StyleImagePanelMemory } from '@/shared/style-images'
import { sameColor } from '../task-form'

/** 这一款的默认封面：所选颜色的第一张商品图，没有就第一张。 */
export const defaultCoverOf = (images: readonly CatalogImage[], color: string): string | null =>
  (images.find((image) => sameColor(image.colorName, color)) ?? images[0])?.url ?? null

/**
 * 选图弹层要记住的东西。弹层每次打开都回到当前款：款号带入并立即查询，颜色先选与这一款所选颜色对得上的一项
 * （面板按大小写不敏感去对）；量到的图片比例一直留着。
 */
export function usePickerMemory() {
  const [memory, setMemory] = useState<StyleImagePanelMemory>(() => ({
    color: null,
    draft: '',
    ratios: new Map(),
    styleNo: null,
  }))
  const reset = (styleNo: string, color: string) =>
    setMemory((prev) => ({
      color: color.trim() === '' ? null : color,
      draft: styleNo,
      ratios: prev.ratios,
      styleNo: styleNo === '' ? null : styleNo,
    }))
  return { memory, reset, setMemory }
}
