import type { PickedTask } from '@/features/tasks/task-selection-text'
import type { TaskRow } from '../shared/views'

/** 操作条要用的几项。 */
export const pickedOf = (row: TaskRow): PickedTask => ({
  claimedBy: row.stage === 'claimed' ? row.producer : null,
  coverUrl: row.cover_url,
  id: String(row.number),
  number: row.number,
  styleNo: row.style_nos[0] ?? '',
})
