import { useState } from 'react'
import { z } from 'zod'
import type { PickedTask, RefusedPick } from '@/features/tasks/task-selection-text'
import { useCardRuntime } from './card-runtime-context'
import { taskDeletedLine, taskWithdrawnLine } from './model-context'
import { callCardTool } from './tool-calls'

export type TakeBackAction = 'withdraw' | 'delete'

const withdrawnSchema = z.object({ drafts: z.array(z.object({ number: z.int() })) })
const deletedSchema = z.object({ deleted: z.literal(true), numbers: z.array(z.int()) })

/** 撤回或删除一批单，整批一起成功或一起被拒；成功的同步给模型。 */
export function useTakeBackCall() {
  const { app, recordResult } = useCardRuntime()
  return async (action: TakeBackAction, numbers: readonly number[]) => {
    const withdrawing = action === 'withdraw'
    const result = await callCardTool<unknown>(
      app,
      withdrawing ? 'withdraw_video_tasks' : 'delete_video_tasks',
      { numbers },
      withdrawing ? withdrawnSchema : deletedSchema,
    )
    if (result.ok) {
      const line = withdrawing ? taskWithdrawnLine : taskDeletedLine
      for (const number of numbers) recordResult(number, line(number))
    }
    return result
  }
}

/** 等确认的一批：`refused` 是其中处理不了的，去掉它们可以接着处理剩下的。 */
type Asking = {
  action: TakeBackAction
  tasks: readonly PickedTask[]
  refused: readonly RefusedPick[]
}

type BatchTakeBackOptions = {
  onDone: (action: TakeBackAction, tasks: readonly PickedTask[]) => Promise<void>
  /** 整批被拒之后重新读取，返回其中已经开始制作的编号。 */
  onRefused: () => Promise<ReadonlySet<number>>
  /** 调用本身出错、有没有生效不明时。 */
  onUnsure: (message: string) => Promise<void>
}

/** 操作条上的批量撤回、删除：先 `ask` 再 `confirm`，整批被拒时留在确认里，剩下的可以接着处理。 */
export function useBatchTakeBack({ onDone, onRefused, onUnsure }: BatchTakeBackOptions) {
  const call = useTakeBackCall()
  const [asking, setAsking] = useState<Asking | null>(null)
  const [pending, setPending] = useState(false)
  const left =
    asking?.tasks.filter((task) => !asking.refused.some((each) => each.task.id === task.id)) ?? []

  const confirm = async () => {
    if (asking === null || pending || left.length === 0) return
    const { action } = asking
    setPending(true)
    const result = await call(
      action,
      left.map(({ number }) => number),
    )
    if (result.ok) {
      await onDone(action, left)
      setAsking(null)
    } else if (result.refused) {
      const started = await onRefused()
      const { message, problems } = result
      setAsking({
        action,
        refused: left.flatMap((task) => {
          const problem = problems?.find((each) => each.number === task.number)
          return problems !== null && problem === undefined
            ? []
            : [{ message: problem?.message ?? message, started: started.has(task.number), task }]
        }),
        tasks: left,
      })
    } else {
      setAsking(null)
      await onUnsure(result.message)
    }
    setPending(false)
  }

  return {
    ask: (action: TakeBackAction, tasks: readonly PickedTask[]) =>
      setAsking({ action, refused: [], tasks }),
    asking,
    cancel: () => setAsking(null),
    confirm,
    left,
    pending,
  }
}

export type BatchTakeBack = ReturnType<typeof useBatchTakeBack>
