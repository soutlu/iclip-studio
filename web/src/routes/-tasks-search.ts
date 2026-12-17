import { z } from 'zod'
import {
  DEFAULT_TASK_LIST,
  TASK_LISTED_STATUSES,
  TASK_SORTS,
  type TaskDetailState,
  type TaskDetailTab,
  type TaskListQuery,
} from '@/features/tasks'

/**
 * 需求单页的地址参数：`scope` 是四个页签（全部不写），`view` 是草稿箱与我的交付物，`task` 是打开的那张单，
 * `tab` 是详情的页签（处理进度不写）。默认值一律不写进地址；认不出的参数当没给。
 */
// 手输的 `?q=10086` 会被路由当成数字解析，搜索词和 CT 代码都按文字收
const text = (max: number) =>
  z
    .union([z.string(), z.number()])
    .transform(String)
    .pipe(z.string().min(1).max(max))
    .optional()
    .catch(undefined)

export const tasksSearchSchema = z.object({
  scope: z.enum(['mine', 'claimed', 'queue']).optional().catch(undefined),
  view: z.enum(['drafts', 'deliveries']).optional().catch(undefined),
  brand: z.int().positive().optional().catch(undefined),
  ct: text(64),
  requester: z.uuid().optional().catch(undefined),
  status: z.enum(TASK_LISTED_STATUSES).optional().catch(undefined),
  sort: z.enum(TASK_SORTS).optional().catch(undefined),
  q: text(100),
  task: z.uuid().optional().catch(undefined),
  tab: z
    .enum(['info', 'conversations'] as const satisfies readonly TaskDetailTab[])
    .optional()
    .catch(undefined),
})

export type TasksSearch = z.output<typeof tasksSearchSchema>

export function detailFromSearch(search: TasksSearch): TaskDetailState | null {
  return search.task === undefined ? null : { taskId: search.task, tab: search.tab ?? 'progress' }
}

export function searchFromDetail(
  detail: TaskDetailState | null,
): Pick<TasksSearch, 'task' | 'tab'> {
  return {
    task: detail?.taskId,
    tab: detail === null || detail.tab === 'progress' ? undefined : detail.tab,
  }
}

export function listFromSearch(search: TasksSearch): TaskListQuery {
  const scope = search.view ?? search.scope ?? DEFAULT_TASK_LIST.scope
  // 草稿箱和我的交付物不分品牌、CT、下单人和状态
  const filterable = search.view === undefined
  return {
    scope,
    brandId: filterable ? (search.brand ?? null) : null,
    ctCode: filterable ? (search.ct ?? null) : null,
    requester: filterable ? (search.requester ?? null) : null,
    status: filterable ? (search.status ?? null) : null,
    q: search.q ?? '',
    sort: search.sort ?? DEFAULT_TASK_LIST.sort,
  }
}

export function searchFromList(list: TaskListQuery): TasksSearch {
  const { scope } = list
  return {
    ...(scope === 'drafts' || scope === 'deliveries' ? { view: scope } : {}),
    ...(scope === 'mine' || scope === 'claimed' || scope === 'queue' ? { scope } : {}),
    brand: list.brandId ?? undefined,
    ct: list.ctCode ?? undefined,
    requester: list.requester ?? undefined,
    status: list.status ?? undefined,
    sort: list.sort === DEFAULT_TASK_LIST.sort ? undefined : list.sort,
    q: list.q.trim() === '' ? undefined : list.q.trim(),
  }
}
