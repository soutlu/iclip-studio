import type { PickedTask } from '@/features/tasks/task-selection-text'
import type { DraftView } from '../shared/views'

/** 草稿的封面：第一张有的产品图。 */
export const coverOf = (draft: DraftView): string | null =>
  draft.products.flatMap((product) => product.image_urls)[0] ?? null

/** 操作条要用的几项。 */
export const pickedOf = (draft: DraftView): PickedTask => ({
  claimedBy: null,
  coverUrl: coverOf(draft),
  id: String(draft.number),
  number: draft.number,
  styleNo: draft.products[0]?.style_no ?? '',
})
