import { maxOf } from '@/shared/api/contract-limits'
import { zImageGenerationIn } from '@/shared/api/generated/zod.gen'

/** 一次图片编辑提交的图片数，含底图。 */
export const MAX_EDIT_REFERENCES = maxOf(zImageGenerationIn.shape.referenceImageUrls)

export const MAX_ANNOTATIONS = 50
