import { z } from 'zod'
import {
  DEFAULT_TASK_LIST,
  TASK_FILTER_STAGES,
  TASK_SORTS,
  withScopeFilters,
  type TaskDetailState,
  type TaskDetailTab,
  type TaskListQuery,
} from '@/features/tasks'

/**
 * 需求单页的地址参数：`scope` 是六个页签（全部不写），`view` 是草稿箱与收到的交付，`stage`、`brand`、`ct`、
 * `requester` 是四类多选筛选（不选不写），`task` 是打开的那张单，`tab` 是详情的页签（处理进度不写）。
 * 默认值一律不写进地址；认不出的参数当没给，本范围没有的筛选类别也当没给。
 */
// 手输的 `?q=10086` 会被路由当成数字解析，搜索词和 CT 代码都按文字收
const text = (max: number) =>
  z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1).max(max))

const list = <T extends z.ZodType>(item: T) => z.array(item).min(1).optional().catch(undefined)

export const tasksSearchSchema = z.object({
  scope: z.enum(['todo', 'mine', 'claimed', 'queue', 'published']).optional().catch(undefined),
  view: z.enum(['drafts', 'deliveries']).optional().catch(undefined),
  stage: list(z.enum(TASK_FILTER_STAGES)),
  brand: list(z.int().positive()),
  ct: list(text(64)),
  requester: list(z.uuid()),
  sort: z.enum(TASK_SORTS).optional().catch(undefined),
  q: text(100).optional().catch(undefined),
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
  return withScopeFilters({
    scope: search.view ?? search.scope ?? DEFAULT_TASK_LIST.scope,
    stages: search.stage ?? [],
    brandIds: search.brand ?? [],
    ctCodes: search.ct ?? [],
    requesters: search.requester ?? [],
    q: search.q ?? '',
    sort: search.sort ?? DEFAULT_TASK_LIST.sort,
  })
}

const nonEmpty = <T>(values: readonly T[]): T[] | undefined =>
  values.length === 0 ? undefined : [...values]

export function searchFromList(list: TaskListQuery): TasksSearch {
  const { scope } = list
  return {
    ...(scope === 'drafts' || scope === 'deliveries' ? { view: scope } : {}),
    ...(scope === 'all' || scope === 'drafts' || scope === 'deliveries' ? {} : { scope }),
    stage: nonEmpty(list.stages),
    brand: nonEmpty(list.brandIds),
    ct: nonEmpty(list.ctCodes),
    requester: nonEmpty(list.requesters),
    sort: list.sort === DEFAULT_TASK_LIST.sort ? undefined : list.sort,
    q: list.q.trim() === '' ? undefined : list.q.trim(),
  }
}
