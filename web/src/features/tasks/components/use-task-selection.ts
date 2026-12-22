import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { toast } from '@/shared/ui/toast'
import { taskActionsOf } from '../task-actions'
import {
  TASK_BATCH_MAX,
  taskBatchProblemsOf,
  useDeleteTasks,
  useWithdrawTasks,
  type Task,
} from '../tasks.api'
import { useEscape } from './use-escape'

export type BatchAction = 'withdraw' | 'delete'

/** 一行能不能选：能撤回或删除的是 `free`；自己提交、已经开始制作的是 `locked`；其余为 null，不给勾选。 */
export type RowPick = 'free' | 'locked' | null

/** 整批被拒时处理不了的一张：`started` 是它刚开始制作，其余情况看 `message`。 */
export type RefusedTask = { task: Task; started: boolean; message: string }

/** 操作条在等确认：`tasks` 是这一批，`refused` 是其中处理不了的，去掉它们可以接着处理剩下的。 */
type Asking = { action: BatchAction; tasks: readonly Task[]; refused: readonly RefusedTask[] }
type Refusal = { task: Task; message: string }
type Ask = { action: BatchAction; tasks: readonly Task[]; refusals: readonly Refusal[] }

/** 处理完的一批；撤回的是撤回之后的草稿。 */
export type BatchDone = { action: BatchAction; tasks: readonly Task[] }

type TaskSelectionOptions = {
  /** 列表当前的各行，按显示顺序。 */
  rows: readonly Task[]
  userId: string | null
  canWrite: boolean
  /** 进入多选时。 */
  onStart: () => void
  /** 一批处理成功：放完这几行离开的动画后完成，在那之前列表保持原样。 */
  onLeave: (action: BatchAction, tasks: readonly Task[]) => Promise<void>
}

const TAKE_BACK_ACTIONS: ReadonlySet<string> = new Set(['deleteDraft', 'deleteTask', 'withdraw'])

const rowPickOf = (task: Task, userId: string | null, canWrite: boolean): RowPick => {
  if (taskActionsOf(task, userId, canWrite).secondary.some((each) => TAKE_BACK_ACTIONS.has(each))) {
    return 'free'
  }
  const own = canWrite && task.creator.id === userId
  return own && ['producing', 'submitted'].includes(task.status) ? 'locked' : null
}

/**
 * 列表的多选与批量撤回、删除。选中的始终是列表里能选的几行，最多 `TASK_BATCH_MAX` 张；整批一起成功或一起被拒，
 * 被拒时去掉处理不了的，剩下的可以接着处理。Esc 依次取消确认、退出多选。
 */
export function useTaskSelection({
  canWrite,
  onLeave,
  onStart,
  rows: listed,
  userId,
}: TaskSelectionOptions) {
  const [selecting, setSelecting] = useState(false)
  const [chosen, setChosen] = useState<readonly string[]>([])
  const [ask, setAsk] = useState<Ask | null>(null)
  const [done, setDone] = useState<BatchDone | null>(null)
  // 处理期间列表停在当时的样子：成功后先放完离开的动画，再换成读回来的
  const [frozen, setFrozen] = useState<readonly Task[] | null>(null)
  const lastRef = useRef<string | null>(null)
  // 用「选择」按钮进来的，取消到一条不剩时仍留在多选里
  const heldRef = useRef(false)
  const withdraw = useWithdrawTasks()
  const remove = useDeleteTasks()
  const pending = withdraw.isPending || remove.isPending

  const rows = frozen ?? listed
  const picks = new Map(rows.map((task) => [task.id, rowPickOf(task, userId, canWrite)]))
  const free = rows.filter((task) => picks.get(task.id) === 'free')
  const picked = chosen.filter((taskId) => picks.get(taskId) === 'free')

  const reset = () => {
    setSelecting(false)
    setChosen([])
    setAsk(null)
    lastRef.current = null
    heldRef.current = false
  }
  const start = () => {
    onStart()
    setSelecting(true)
    setDone(null)
    setAsk(null)
  }
  const pick = (taskId: string, range: boolean) => {
    if (picks.get(taskId) !== 'free' || pending) return
    const ids = free.map((task) => task.id)
    const from = lastRef.current === null ? -1 : ids.indexOf(lastRef.current)
    const at = ids.indexOf(taskId)
    lastRef.current = taskId
    if (picked.includes(taskId)) {
      if (picked.length === 1 && !heldRef.current) reset()
      else setChosen(picked.filter((each) => each !== taskId))
      return
    }
    start()
    const added =
      range && from >= 0 ? ids.slice(Math.min(from, at), Math.max(from, at) + 1) : [taskId]
    setChosen([...new Set([...picked, ...added])].slice(0, TASK_BATCH_MAX))
  }

  const asking: Asking | null =
    ask === null
      ? null
      : {
          action: ask.action,
          refused: ask.refusals.map(({ message, task }) => ({
            message,
            started: (rows.find((each) => each.id === task.id) ?? task).startedAt !== null,
            task,
          })),
          tasks: ask.tasks,
        }
  const left =
    ask === null
      ? []
      : ask.tasks.filter((task) => !ask.refusals.some((each) => each.task.id === task.id))

  const confirm = async () => {
    if (ask === null || left.length === 0 || pending) return
    const ids = left.map((task) => task.id)
    setFrozen(rows)
    try {
      const tasks =
        ask.action === 'withdraw'
          ? (await withdraw.mutateAsync(ids)).tasks
          : (await remove.mutateAsync(ids), left)
      const leaving = onLeave(ask.action, left)
      reset()
      setDone({ action: ask.action, tasks })
      await leaving
    } catch (error) {
      const problems = taskBatchProblemsOf(error, ids)
      if (problems === null) {
        toast.error(errorMessageOf(error, ask.action === 'withdraw' ? '撤回失败' : '删除失败'))
        return
      }
      const refusals = problems.flatMap(({ id, message }) => {
        const task = left.find((each) => each.id === id)
        return task === undefined ? [] : [{ message, task }]
      })
      setAsk({ ...ask, refusals: [...ask.refusals, ...refusals] })
      setChosen(ids.filter((id) => !refusals.some(({ task }) => task.id === id)))
    } finally {
      setFrozen(null)
    }
  }
  const cancel = () => {
    setAsk(null)
    if (picked.length === 0) reset()
  }

  useEscape(selecting && !pending, asking === null ? reset : cancel)

  return {
    /** 在多选：行上显示勾选圆点，点行就是勾选。 */
    selecting,
    rows,
    pickOf: (taskId: string): RowPick => picks.get(taskId) ?? null,
    picked,
    pickedTasks: picked.flatMap((taskId) => free.find((task) => task.id === taskId) ?? []),
    /** 能选的张数，最多 `TASK_BATCH_MAX`。 */
    available: Math.min(free.length, TASK_BATCH_MAX),
    pending,
    asking,
    /** 确认后真正处理的几张。 */
    left,
    done,
    /** 「选择」按钮：进入多选。 */
    enter: () => {
      heldRef.current = true
      start()
    },
    pick,
    pickAll: () => {
      start()
      setChosen(free.slice(0, TASK_BATCH_MAX).map((task) => task.id))
    },
    clearPicked: () => setChosen([]),
    ask: (action: BatchAction) =>
      setAsk({
        action,
        refusals: [],
        tasks: picked.flatMap((taskId) => free.find((task) => task.id === taskId) ?? []),
      }),
    confirm,
    cancel,
    reset,
    dismissDone: () => setDone(null),
  }
}

export type TaskSelection = ReturnType<typeof useTaskSelection>
