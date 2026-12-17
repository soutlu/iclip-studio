import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import type { z } from 'zod'
import { ApiError, apiFetch } from '@/shared/api/client'
import {
  zCatalogStyleOut,
  zDeleteTaskTasksTaskIdDeleteResponse,
  zListTasksTasksGetQuery,
  zTaskCountsOut,
  zTaskEnvelope,
  zTaskFilterOptionsOut,
  zTaskListOut,
  type zTaskCreateIn,
  type zTaskDeliverIn,
  type zTaskDraftIn,
} from '@/shared/api/generated/zod.gen'

export type Task = z.output<typeof zTaskEnvelope>['task']
export type TaskStatus = Task['status']
export type TaskUser = Task['creator']
export type TaskDelivery = Task['deliveries'][number]
export type TaskDeliverIn = z.input<typeof zTaskDeliverIn>
export type TaskPage = z.output<typeof zTaskListOut>
export type TaskCounts = z.output<typeof zTaskCountsOut>
export type TaskCreateIn = z.input<typeof zTaskCreateIn>
export type TaskDraftIn = z.input<typeof zTaskDraftIn>

const listQuery = zListTasksTasksGetQuery.shape

export type TaskScope = NonNullable<z.output<typeof zListTasksTasksGetQuery>['scope']>
export const TASK_LISTED_STATUSES = listQuery.status.unwrap().unwrap().options
export type TaskListedStatus = (typeof TASK_LISTED_STATUSES)[number]
export const TASK_SORTS = listQuery.sort.unwrap().unwrap().options
export type TaskSort = (typeof TASK_SORTS)[number]

/** 列表的一次查询：范围、筛选、搜索与排序；不按某项筛时为 null，`q` 为空串即不搜。 */
export type TaskListQuery = {
  scope: TaskScope
  brandId: number | null
  ctCode: string | null
  requester: string | null
  status: TaskListedStatus | null
  q: string
  sort: TaskSort
}

export const DEFAULT_TASK_LIST: TaskListQuery = {
  scope: 'all',
  brandId: null,
  ctCode: null,
  requester: null,
  status: null,
  q: '',
  sort: 'new',
}

const PAGE_LIMIT = 30
// 侧栏改挂对话与审计页筛选只取第一页，够一个人手上进行中的单
const OPTIONS_LIMIT = 100

export const tasksQueryKeys = {
  all: ['tasks'] as const,
  list: (query: TaskListQuery) => ['tasks', 'list', query] as const,
  counts: ['tasks', 'counts'] as const,
  filterOptions: (scope: TaskScope) => ['tasks', 'filter-options', scope] as const,
  detail: (taskId: string) => ['tasks', 'detail', taskId] as const,
  byIds: (ids: readonly string[]) => ['tasks', 'by-ids', ids] as const,
  options: ['tasks', 'options'] as const,
}

/** 没有标题的单（草稿）用编号代替，凡是要给单起个名字的地方都用它。 */
export const taskNameOf = (task: Pick<Task, 'number' | 'title'>): string =>
  task.title ?? `#${task.number}`

/** 待验收的那一版：需求单已交付时最新的一版（`deliveries` 按版本号升序），其余状态为 null。 */
export const pendingDeliveryOf = (
  task: Pick<Task, 'deliveries' | 'status'>,
): TaskDelivery | null => (task.status === 'delivered' ? (task.deliveries.at(-1) ?? null) : null)

/** 验收通过的那一版：需求单已验收时最新的一版，其余状态为 null。 */
export const acceptedDeliveryOf = (
  task: Pick<Task, 'deliveries' | 'status'>,
): TaskDelivery | null => (task.status === 'accepted' ? (task.deliveries.at(-1) ?? null) : null)

const taskSchema = zTaskEnvelope.transform((payload) => payload.task)
const taskPath = (taskId: string) => `/tasks/${encodeURIComponent(taskId)}`

// 列表上显示的编号带「#」，照着输入也能搜到
const searchTerm = (q: string) => q.trim().replace(/^#/, '').trim()

const listParams = (query: TaskListQuery, cursor: string | null): URLSearchParams => {
  const params = new URLSearchParams({ limit: String(PAGE_LIMIT) })
  if (query.scope !== 'all') params.set('scope', query.scope)
  if (query.brandId !== null) params.set('brandId', String(query.brandId))
  if (query.ctCode !== null) params.set('ctCode', query.ctCode)
  if (query.requester !== null) params.set('requester', query.requester)
  if (query.status !== null) params.set('status', query.status)
  const q = searchTerm(query.q)
  if (q !== '') params.set('q', q)
  if (query.sort !== 'new') params.set('sort', query.sort)
  if (cursor !== null) params.set('cursor', cursor)
  return params
}

const fetchTaskPage = (query: TaskListQuery, cursor: string | null, signal: AbortSignal) =>
  apiFetch(`/tasks?${listParams(query, cursor).toString()}`, zTaskListOut, {
    cache: 'no-store',
    fallbackErrorMessage: '读取需求单列表失败',
    signal,
  })

export const useTaskList = (query: TaskListQuery) =>
  useInfiniteQuery({
    queryFn: ({ pageParam, signal }) => fetchTaskPage(query, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: TaskPage) => last.nextCursor,
    queryKey: tasksQueryKeys.list(query),
  })

/** 各范围的单数，不受筛选与搜索影响。 */
export const useTaskCounts = () =>
  useQuery({
    queryFn: ({ signal }) =>
      apiFetch('/tasks/counts', zTaskCountsOut, {
        cache: 'no-store',
        fallbackErrorMessage: '读取需求单数量失败',
        signal,
      }),
    queryKey: tasksQueryKeys.counts,
  })

/** 该范围内出现过的品牌、CT 与下单人。 */
export const useTaskFilterOptions = (scope: TaskScope, enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) =>
      apiFetch(`/tasks/filter-options?scope=${scope}`, zTaskFilterOptionsOut, {
        cache: 'no-store',
        fallbackErrorMessage: '读取筛选项失败',
        signal,
      }),
    queryKey: tasksQueryKeys.filterOptions(scope),
  })

/** 不存在或是别人的草稿时后端答 404，前端统一当「看不到」处理。 */
export const isTaskMissing = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404

/** 读一张单；`placeholder`（列表里已有的同一张）在读回来之前先顶上。 */
export const useTask = (taskId: string | null, placeholder?: Task) =>
  useQuery({
    enabled: taskId !== null,
    ...(placeholder === undefined ? {} : { placeholderData: placeholder }),
    queryFn: ({ signal }) =>
      apiFetch(taskPath(taskId ?? ''), taskSchema, {
        cache: 'no-store',
        fallbackErrorMessage: '读取需求单失败',
        signal,
      }),
    queryKey: tasksQueryKeys.detail(taskId ?? ''),
    // 看不到的单重试也还是看不到
    retry: (failures, error) => !isTaskMissing(error) && failures < 1,
  })

/** 按 id 取看得到的单，不分页；看不到的直接不在结果里。 */
export const listTasksByIds = async (
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<Task[]> => {
  const params = new URLSearchParams()
  for (const id of ids) params.append('ids', id)
  const page = await apiFetch(`/tasks?${params.toString()}`, zTaskListOut, {
    cache: 'no-store',
    fallbackErrorMessage: '读取需求单失败',
    signal: signal ?? null,
  })
  return page.items
}

/** 可以挂对话的需求单：我是制作人且进行中。 */
export const useTaskOptions = (enabled: boolean) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) =>
      apiFetch(
        `/tasks?${new URLSearchParams({ limit: String(OPTIONS_LIMIT), scope: 'claimed', status: 'producing' }).toString()}`,
        zTaskListOut,
        { cache: 'no-store', fallbackErrorMessage: '读取需求单列表失败', signal },
      ),
    queryKey: tasksQueryKeys.options,
    select: (page) => page.items.map((task) => ({ id: task.id, label: taskNameOf(task) })),
  })

/**
 * 按款号查品牌（款号由调用方去空格转大写）；`styleNo` 为 null 时不查。查不到、未配置或读取失败都只是没有品牌，
 * 不重试：本机开发环境默认未配置，每次都是 409。
 */
export const useCatalogStyle = (styleNo: string | null) =>
  useQuery({
    queryFn:
      styleNo === null
        ? skipToken
        : ({ signal }) =>
            apiFetch(`/catalog-styles?${new URLSearchParams({ styleNo })}`, zCatalogStyleOut, {
              fallbackErrorMessage: '读取款号资料失败',
              signal,
            }),
    queryKey: ['catalog-styles', styleNo],
    retry: false,
    staleTime: Infinity,
  })

const post = (path: string, fallbackErrorMessage: string, body?: unknown) =>
  apiFetch(path, taskSchema, { body, fallbackErrorMessage, method: 'POST' })

// 动作改的是单本身，也会改各范围的单数和筛选项；一律刷新 tasks 下的全部缓存
const refreshTasks = (queryClient: QueryClient) =>
  void queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all })

const useTaskMutation = <TVariables>(mutationFn: (variables: TVariables) => Promise<Task>) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    // 失败多半是单已被别人改过（先被认领、已撤回……），同样刷新，界面跟上后端
    onError: () => refreshTasks(queryClient),
    onSuccess: (task) => {
      queryClient.setQueryData(tasksQueryKeys.detail(task.id), task)
      refreshTasks(queryClient)
    },
  })
}

/** 建单。`id` 由调用方生成；同一 id 重发拿回已有的单，不会多建，也不会补提交。 */
export const useCreateTask = () =>
  useTaskMutation((body: TaskCreateIn) => post('/tasks', '新建需求单失败', body))

/** 下单人整体替换草稿内容。 */
export const useSaveTaskDraft = () =>
  useTaskMutation(({ taskId, body }: { taskId: string; body: TaskDraftIn }) =>
    apiFetch(taskPath(taskId), taskSchema, {
      body,
      fallbackErrorMessage: '保存草稿失败',
      method: 'PUT',
    }),
  )

export const useDeleteTaskDraft = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (taskId: string) =>
      apiFetch(taskPath(taskId), zDeleteTaskTasksTaskIdDeleteResponse, {
        fallbackErrorMessage: '删除草稿失败',
        method: 'DELETE',
      }),
    onSuccess: (_, taskId) => {
      queryClient.removeQueries({ queryKey: tasksQueryKeys.detail(taskId) })
      refreshTasks(queryClient)
    },
  })
}

/** 草稿 → 待认领；内容不齐全时报错，后端的那句话说明缺什么。 */
export const useSubmitTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/submit`, '提交需求单失败'))

export const useClaimTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/claim`, '认领失败'))

/** 进行中 → 已交付，记为新的一版：一个视频（已直传并确认的上传）与交付链接至少一项。 */
export const useDeliverTask = () =>
  useTaskMutation(({ taskId, body }: { taskId: string; body: TaskDeliverIn }) =>
    post(`${taskPath(taskId)}/deliver`, '交付失败', body),
  )

/** 下单人验收待验收的那一版：已交付 → 已验收（终态）。 */
export const useAcceptTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/accept`, '验收失败'))

/** 下单人对待验收的那一版提修改意见：已交付 → 进行中，制作人再交付即下一版。 */
export const useRequestTaskChanges = () =>
  useTaskMutation(({ taskId, feedback }: { taskId: string; feedback: string }) =>
    post(`${taskPath(taskId)}/request-changes`, '提交修改意见失败', { feedback }),
  )

/** 下单人撤回待认领的单。 */
export const useWithdrawTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/withdraw`, '撤回需求单失败'))

/** 制作人撤回交付：已交付 → 进行中，待验收的那一版标为已撤回。 */
export const useWithdrawTaskDelivery = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/withdraw-delivery`, '撤回交付失败'))

/** 制作人放弃认领：进行中 → 待认领，制作人清空，已挂的对话保留。 */
export const useUnclaimTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/unclaim`, '放弃认领失败'))

/** 制作人在进行中整组替换第 `position` 款（从 0 数）的产品图，可以清空。 */
export const useReplaceTaskProductImages = () =>
  useTaskMutation(
    ({ taskId, position, imageUrls }: { taskId: string; position: number; imageUrls: string[] }) =>
      apiFetch(`${taskPath(taskId)}/products/${position}/images`, taskSchema, {
        body: { imageUrls },
        fallbackErrorMessage: '保存产品图失败',
        method: 'PUT',
      }),
  )
