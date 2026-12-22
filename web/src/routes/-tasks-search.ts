import { z } from 'zod'
import {
  DEFAULT_TASK_LIST,
  TASK_ACCEPTED_DAYS,
  TASK_BUSINESS_LINES,
  TASK_SORTS,
  withScopeFilters,
  type TaskListQuery,
} from '@/features/tasks'

/**
 * 需求单页的地址参数：`scope` 是七个页签（全部不写），`view` 是草稿箱与收到的交付，`line`、`brand`、`ct`、
 * `user` 是多选筛选（不选不写），`accepted` 是按验收日筛，`task` 是在列表里展开的那张单。
 * 默认值一律不写进地址；认不出的参数当没给，本范围没有的筛选类别也当没给。
 */
// 手输的 `?q=10086` 会被路由当成数字解析，搜索词和 CT 代码都按文字收
const text = (max: number) =>
  z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1).max(max))

const accepted = z.union([
  z.object({ days: z.literal(TASK_ACCEPTED_DAYS) }),
  z.object({ from: z.iso.date(), to: z.iso.date() }).refine(({ from, to }) => from <= to),
])

const list = <T extends z.ZodType>(item: T) => z.array(item).min(1).optional().catch(undefined)

export const tasksSearchSchema = z.object({
  scope: z
    .enum(['todo', 'mine', 'claimed', 'queue', 'accepted', 'published'])
    .optional()
    .catch(undefined),
  view: z.enum(['drafts', 'deliveries']).optional().catch(undefined),
  line: list(z.enum(TASK_BUSINESS_LINES)),
  brand: list(z.int().positive()),
  ct: list(text(64)),
  user: list(z.uuid()),
  accepted: accepted.optional().catch(undefined),
  sort: z.enum(TASK_SORTS).optional().catch(undefined),
  q: text(100).optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
})

export type TasksSearch = z.output<typeof tasksSearchSchema>

export function listFromSearch(search: TasksSearch): TaskListQuery {
  return withScopeFilters({
    scope: search.view ?? search.scope ?? DEFAULT_TASK_LIST.scope,
    businessLines: search.line ?? [],
    brandIds: search.brand ?? [],
    ctCodes: search.ct ?? [],
    userIds: search.user ?? [],
    accepted: search.accepted ?? null,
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
    line: nonEmpty(list.businessLines),
    brand: nonEmpty(list.brandIds),
    ct: nonEmpty(list.ctCodes),
    user: nonEmpty(list.userIds),
    accepted: list.accepted ?? undefined,
    sort: list.sort === DEFAULT_TASK_LIST.sort ? undefined : list.sort,
    q: list.q.trim() === '' ? undefined : list.q.trim(),
  }
}
