import { z } from 'zod'

const withNumber = z.object({ number: z.int() })
const withNumbers = z.object({ numbers: z.array(z.int()).min(1) })
const withDrafts = z.object({ drafts: z.array(z.object({ number: z.int() })).min(1) })

/** 出卡结果或调用参数里的单个编号（`get_video_task`）。 */
export const numberIn = (value: unknown): number | undefined => {
  const parsed = withNumber.safeParse(value)
  return parsed.success ? parsed.data.number : undefined
}

/** 出卡结果里各张草稿的编号，或调用参数里的 `numbers`（`create_video_task_drafts` / `get_video_task_drafts`）。 */
export const numbersIn = (value: unknown): number[] | undefined => {
  const drafts = withDrafts.safeParse(value)
  if (drafts.success) return drafts.data.drafts.map((draft) => draft.number)
  const numbers = withNumbers.safeParse(value)
  return numbers.success ? numbers.data.numbers : undefined
}
