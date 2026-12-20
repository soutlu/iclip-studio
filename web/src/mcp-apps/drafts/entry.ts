import { z } from 'zod'
import { numbersIn } from '../shared/tool-args'
import type { ToolArgs } from '../shared/use-card'

/** 出卡的入口：新建一批、按编号核对、列出全部草稿（可翻页）。 */
export type Entry = 'create' | 'check' | 'list'

export const ENTRY_TITLES = {
  create: '待提交需求',
  check: '需求核对',
  list: '我的草稿',
} as const satisfies Record<Entry, string>

const listInput = z.object({ cursor: z.string().nullable().optional() })

/**
 * 入口只看出卡那次调用的入参，不看结果：带 `drafts` 是新建（`create_video_task_drafts`），带 `numbers` 是按编号
 * 核对，其余是列出全部草稿（`get_video_task_drafts` 不带编号，可带游标）。
 */
export const entryOf = (input: ToolArgs | undefined): Entry => {
  if (input === undefined) return 'list'
  if (Array.isArray(input['drafts'])) return 'create'
  return numbersIn(input) === undefined ? 'list' : 'check'
}

/** 列表入口出卡调用带的游标；没有时为 null（第一页）。 */
export const cursorOf = (input: ToolArgs | undefined): string | null => {
  const parsed = listInput.safeParse(input ?? {})
  return parsed.success ? (parsed.data.cursor ?? null) : null
}
