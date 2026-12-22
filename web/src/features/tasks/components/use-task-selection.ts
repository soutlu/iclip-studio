import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { toast } from '@/shared/ui/toast'
import { taskActionsOf } from '../task-actions'
import {
  acceptedVideoOf,
  TASK_BATCH_MAX,
  taskBatchProblemsOf,
  useDeleteTasks,
  useWithdrawTasks,
  type Task,
} from '../tasks.api'
import { useEscape } from './use-escape'
import { useVideoDownload } from './use-video-download'

export type BatchAction = 'withdraw' | 'delete'

/**
 * 一行能不能选：`video` 有验收通过的视频，可以下载；`takeBack` 可以撤回或删除；自己提交、已经开始制作的是
 * `locked`；其余为 null，不给勾选。
 */
export type RowPick = 'video' | 'takeBack' | 'locked' | null

/** 整批被拒时处理不了的一张：`started` 是它刚开始制作，其余情况看 `message`。 */
export type RefusedTask = { task: Task; started: boolean; message: string }

/** 操作条在等确认：`tasks` 是这一批，`refused` 是其中处理不了的，去掉它们可以接着处理剩下的。 */
type Asking = { action: BatchAction; tasks: readonly Task[]; refused: readonly RefusedTask[] }
type Refusal = { task: Task; message: string }
type Ask = { action: BatchAction; tasks: readonly Task[]; refusals: readonly Refusal[] }

/** 处理完的一批；撤回的是撤回之后的草稿，下载的只有个数。 */
export type BatchDone =
  { action: BatchAction; tasks: readonly Task[] } | { action: 'download'; count: number }

type TaskSelectionOptions = {
  /** 列表当前的各行，按显示顺序。 */
  rows: readonly Task[]
  userId: string | null
  canWrite: boolean
  /** 列表下面还有没读的；批量下载全选时用 `loadMore` 一页页读完，每次得到目前读到的全部行。 */
  hasMore: boolean
  loadMore: () => Promise<{ rows: readonly Task[]; hasMore: boolean }>
  /** 确认之后、处理之前。 */
  onConfirm: (tasks: readonly Task[]) => void
  /** 一批处理成功：放完这几行离开的动画后完成，在那之前列表保持原样。 */
  onLeave: (action: BatchAction, tasks: readonly Task[]) => Promise<void>
}

const TAKE_BACK_ACTIONS: ReadonlySet<string> = new Set(['deleteDraft', 'deleteTask', 'withdraw'])

const rowPickOf = (task: Task, userId: string | null, canWrite: boolean): RowPick => {
  if (acceptedVideoOf(task) !== null) return 'video'
  if (taskActionsOf(task, userId, canWrite).secondary.some((each) => TAKE_BACK_ACTIONS.has(each))) {
    return 'takeBack'
  }
  const own = canWrite && task.creator.id === userId
  return own && ['producing', 'submitted'].includes(task.status) ? 'locked' : null
}

/**
 * 列表的勾选，以及对勾选的几行批量下载、撤回、删除。能处理的行随时可以勾，勾了什么就给什么动作；处理完一种，
 * 其余的仍勾着。撤回与删除一批最多 `TASK_BATCH_MAX` 张，整批一起成功或一起被拒，被拒时去掉处理不了的，剩下的
 * 可以接着处理。「批量下载」（`videoOnly`）时只有带视频的行能勾。Esc 依次取消确认、放弃勾选。
 */
export function useTaskSelection({
  canWrite,
  hasMore,
  loadMore,
  onConfirm,
  onLeave,
  rows: listed,
  userId,
}: TaskSelectionOptions) {
  const [videoOnly, setVideoOnly] = useState(false)
  const [chosen, setChosen] = useState<readonly string[]>([])
  const [gathering, setGathering] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [done, setDone] = useState<BatchDone | null>(null)
  // 处理期间列表停在当时的样子：成功后先放完离开的动画，再换成读回来的
  const [frozen, setFrozen] = useState<readonly Task[] | null>(null)
  const lastRef = useRef<string | null>(null)
  // 每次清空勾选加一；全选还在读后面几页时换了条件，读回来的就不算了
  const roundRef = useRef(0)
  const withdraw = useWithdrawTasks()
  const remove = useDeleteTasks()
  const pending = withdraw.isPending || remove.isPending

  const drop = (taskIds: readonly string[]) =>
    setChosen((current) => current.filter((each) => !taskIds.includes(each)))
  const download = useVideoDownload({
    onDone: (count) => {
      setVideoOnly(false)
      setDone({ action: 'download', count })
    },
    onSaved: (taskId) => drop([taskId]),
  })
  const busy = pending || download.running !== null

  const rows = frozen ?? listed
  const picks = new Map(
    rows.map((task) => {
      const pick = rowPickOf(task, userId, canWrite)
      return [task.id, videoOnly && pick !== 'video' ? null : pick] as const
    }),
  )
  const isFree = (taskId: string) => ['takeBack', 'video'].includes(picks.get(taskId) ?? '')
  const free = rows.filter((task) => isFree(task.id))
  const picked = chosen.filter(isFree)
  const pickedTasks = picked.flatMap((taskId) => free.find((task) => task.id === taskId) ?? [])
  const videos = pickedTasks.flatMap((task) => {
    const video = acceptedVideoOf(task)
    return video === null ? [] : [{ task, video }]
  })
  const takeBack = pickedTasks.filter((task) => picks.get(task.id) === 'takeBack')

  // 撤回与删除一批有上限，超出的几张不勾；下载不限
  const withinBatch = (taskIds: readonly string[]) => {
    const over = taskIds.filter((each) => picks.get(each) === 'takeBack').slice(TASK_BATCH_MAX)
    return taskIds.filter((each) => !over.includes(each))
  }
  const freeIds = free.map((task) => task.id)
  const available = withinBatch(freeIds).length

  const settle = () => {
    setAsk(null)
    setDone(null)
    download.dismissFailed()
  }
  const clearPicked = () => {
    roundRef.current += 1
    lastRef.current = null
    setGathering(false)
    setChosen([])
    setAsk(null)
    download.dismissFailed()
  }
  const reset = () => {
    setVideoOnly(false)
    clearPicked()
  }
  const pick = (taskId: string, range: boolean) => {
    if (!isFree(taskId) || busy || gathering) return
    settle()
    const from = lastRef.current === null ? -1 : freeIds.indexOf(lastRef.current)
    const at = freeIds.indexOf(taskId)
    lastRef.current = taskId
    if (picked.includes(taskId)) {
      drop([taskId])
      return
    }
    const added =
      range && from >= 0 ? freeIds.slice(Math.min(from, at), Math.max(from, at) + 1) : [taskId]
    setChosen(withinBatch([...new Set([...picked, ...added])]))
  }
  const pickAll = async () => {
    if (busy || gathering) return
    settle()
    setChosen(withinBatch(freeIds))
    if (!videoOnly || !hasMore) return
    const round = roundRef.current
    setGathering(true)
    let page: Awaited<ReturnType<typeof loadMore>> = { hasMore, rows }
    while (page.hasMore) {
      page = await loadMore()
      if (round !== roundRef.current) return
    }
    setGathering(false)
    setChosen(page.rows.filter((task) => acceptedVideoOf(task) !== null).map((task) => task.id))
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
    onConfirm(left)
    setFrozen(rows)
    try {
      const tasks =
        ask.action === 'withdraw'
          ? (await withdraw.mutateAsync(ids)).tasks
          : (await remove.mutateAsync(ids), left)
      const leaving = onLeave(ask.action, left)
      drop(ids)
      setAsk(null)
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
      drop(refusals.map(({ task }) => task.id))
    } finally {
      setFrozen(null)
    }
  }
  const cancel = () => setAsk(null)

  const active = videoOnly || picked.length > 0 || asking !== null || download.failed !== null
  useEscape(active && !busy, asking === null ? reset : cancel)

  return {
    /** 有勾选、在批量下载，或有等着确认和重试的。 */
    active,
    videoOnly,
    rows,
    pickOf: (taskId: string): RowPick => picks.get(taskId) ?? null,
    picked,
    pickedTasks,
    /** 勾选里可以下载的，和可以撤回或删除的。 */
    videos,
    takeBack,
    /** 能勾的行数，撤回与删除的最多算 `TASK_BATCH_MAX` 张。 */
    available,
    /** 列表里有可以下载的视频。 */
    hasVideos: rows.some((task) => acceptedVideoOf(task) !== null),
    /** 能勾的都勾上了。 */
    complete: picked.length >= available && !(videoOnly && hasMore),
    /** 批量下载的全选正在读列表后面几页。 */
    gathering,
    pending,
    asking,
    /** 确认后真正处理的几张。 */
    left,
    done,
    download,
    /** 「批量下载」按钮：进入时已经勾上的视频留着，再点一次退出。 */
    toggleVideoOnly: () => {
      if (busy) return
      if (videoOnly) {
        reset()
        return
      }
      settle()
      setVideoOnly(true)
    },
    pick,
    pickAll,
    clearPicked,
    ask: (action: BatchAction) => setAsk({ action, refusals: [], tasks: takeBack }),
    confirm,
    cancel,
    reset,
    dismissDone: () => setDone(null),
  }
}

export type TaskSelection = ReturnType<typeof useTaskSelection>
