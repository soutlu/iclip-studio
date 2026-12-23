import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import type { z } from 'zod'
import { ApiError, apiFetch } from '@/shared/api/client'
import {
  zCatalogStyleOut,
  zDeleteTasksTasksDeletePostResponse,
  zListTasksTasksGetQuery,
  zTaskBatchRefusedOut,
  zTaskCountsOut,
  zTaskEnvelope,
  zTaskFilterOptionsOut,
  zTaskListOut,
  zWithdrawTasksTasksWithdrawPostResponse,
  type zTaskCreateIn,
  type zTaskDeliverIn,
  type zTaskSaveIn,
} from '@/shared/api/generated/zod.gen'
import { businessToday } from '@/shared/lib/date-time'
import { refreshPublications, type Publication } from '@/shared/publications'
import { addDays } from './task-dates'

export type Task = z.output<typeof zTaskEnvelope>['task']
export type TaskStage = Task['stage']
export type TaskDelivery = Task['deliveries'][number]
export type TaskDeliverIn = z.input<typeof zTaskDeliverIn>
export type TaskPage = z.output<typeof zTaskListOut>
export type TaskCounts = z.output<typeof zTaskCountsOut>
export type TaskFilterOptions = z.output<typeof zTaskFilterOptionsOut>
export type TaskCreateIn = z.input<typeof zTaskCreateIn>
/** 需求单的全部内容，建单与整体保存草稿共用。 */
export type TaskDraftIn = Omit<z.input<typeof zTaskSaveIn>, 'expectedUpdatedAt'>

const listQuery = zListTasksTasksGetQuery.shape

export const TASK_BUSINESS_LINES = listQuery.businessLine.unwrap().unwrap().element.options
export type TaskBusinessLine = (typeof TASK_BUSINESS_LINES)[number]

export type TaskScope = NonNullable<z.output<typeof zListTasksTasksGetQuery>['scope']>
export const TASK_SORTS = listQuery.sort.unwrap().unwrap().options
export type TaskSort = (typeof TASK_SORTS)[number]

/** 按验收日筛时可选的「近几天」，都含今天。 */
export const TASK_ACCEPTED_DAYS = [3, 7, 14, 30] as const
/** 按验收日（UTC+8）筛：近几天，或从 `from` 到 `to`，两天都含。 */
export type TaskAccepted =
  { days: (typeof TASK_ACCEPTED_DAYS)[number] } | { from: string; to: string }

/** 验收日筛选落到哪两天；近几天算到 `today`。 */
export const acceptedDatesOf = (
  accepted: TaskAccepted,
  today: string,
): { from: string; to: string } =>
  'days' in accepted ? { from: addDays(today, 1 - accepted.days), to: today } : accepted

/**
 * 列表的一次查询：范围、筛选、搜索与排序。各类筛选都可多选，同类取并集、跨类取交集，空数组即不按这一类筛；
 * `userIds` 是下单、制作或交付过的人，`accepted` 为 null 即不按验收日筛，`q` 为空串即不搜。
 */
export type TaskListQuery = {
  scope: TaskScope
  businessLines: readonly TaskBusinessLine[]
  brandIds: readonly number[]
  ctCodes: readonly string[]
  userIds: readonly string[]
  accepted: TaskAccepted | null
  q: string
  sort: TaskSort
}

export const DEFAULT_TASK_LIST: TaskListQuery = {
  scope: 'all',
  businessLines: [],
  brandIds: [],
  ctCodes: [],
  userIds: [],
  accepted: null,
  q: '',
  sort: 'new',
}

/** 草稿箱里全是自己的草稿，不按用户筛。 */
export const filtersByUser = (scope: TaskScope): boolean => scope !== 'drafts'

const SCOPES_WITHOUT_ACCEPTED: ReadonlySet<TaskScope> = new Set([
  'todo',
  'queue',
  'drafts',
  'deliveries',
])

/** 这个范围里会不会有验收过的单；没有的不按验收日筛，也没有可以批量下载的视频。 */
export const mayHoldAccepted = (scope: TaskScope): boolean => !SCOPES_WITHOUT_ACCEPTED.has(scope)

/** 去掉本范围没有的筛选类别；地址里写了也当没写，免得筛着看不见的条件。 */
export const withScopeFilters = (query: TaskListQuery): TaskListQuery => ({
  ...query,
  accepted: mayHoldAccepted(query.scope) ? query.accepted : null,
  userIds: filtersByUser(query.scope) ? query.userIds : [],
})

/** 有没有在筛选或搜索。 */
export const isTaskListFiltered = (query: TaskListQuery): boolean =>
  query.q.trim() !== '' ||
  query.accepted !== null ||
  [query.businessLines, query.brandIds, query.ctCodes, query.userIds].some(
    (selected) => selected.length > 0,
  )

const PAGE_LIMIT = 30
// 侧栏改挂对话与审计页筛选只取第一页，够一个人手上进行中的单
const OPTIONS_LIMIT = 100

export const tasksQueryKeys = {
  all: ['tasks'] as const,
  list: (query: TaskListQuery) => ['tasks', 'list', query] as const,
  counts: ['tasks', 'counts'] as const,
  filterOptions: (query: Omit<TaskListQuery, 'sort'>) =>
    ['tasks', 'filter-options', query] as const,
  detail: (taskId: string) => ['tasks', 'detail', taskId] as const,
  byIds: (ids: readonly string[]) => ['tasks', 'by-ids', ids] as const,
  options: ['tasks', 'options'] as const,
}

/** 没有标题的单（草稿）用编号代替，凡是要给单起个名字的地方都用它。 */
export const taskNameOf = (task: Pick<Task, 'number' | 'title'>): string =>
  task.title ?? `#${task.number}`

/** 各款的 CT 去重，保持出现的先后；都没有时是空串。 */
export const taskCtTextOf = (task: Pick<Task, 'products'>): string =>
  [...new Set(task.products.flatMap(({ ct }) => (ct === null ? [] : [ct.code])))].join('、')

/** 下一次交付是第几版。 */
export const nextVersionOf = (task: Pick<Task, 'deliveries'>): number =>
  (task.deliveries.at(-1)?.version ?? 0) + 1

/** 待验收的那一版：需求单待验收时最新的一版（`deliveries` 按版本号升序），其余状态为 null。 */
export const pendingDeliveryOf = (
  task: Pick<Task, 'deliveries' | 'status'>,
): TaskDelivery | null => (task.status === 'delivered' ? (task.deliveries.at(-1) ?? null) : null)

/** 验收通过的那一版：需求单已验收时最新的一版，其余状态为 null。 */
export const acceptedDeliveryOf = (
  task: Pick<Task, 'deliveries' | 'status'>,
): TaskDelivery | null => (task.status === 'accepted' ? (task.deliveries.at(-1) ?? null) : null)

/** 验收通过的视频；还没验收或那一版只有链接时为 null。 */
export const acceptedVideoOf = (task: Pick<Task, 'deliveries' | 'status'>): TaskDelivery['video'] =>
  acceptedDeliveryOf(task)?.video ?? null

const taskSchema = zTaskEnvelope.transform((payload) => payload.task)
const taskPath = (taskId: string) => `/tasks/${encodeURIComponent(taskId)}`

// 列表上显示的编号带「#」，照着输入也能搜到
const searchTerm = (q: string) => q.trim().replace(/^#/, '').trim()

/** 范围、搜索与筛选写成查询参数；列表与筛选项共用，多选的一类重复写同一个参数。 */
const conditionParams = (query: Omit<TaskListQuery, 'sort'>): URLSearchParams => {
  const params = new URLSearchParams()
  if (query.scope !== 'all') params.set('scope', query.scope)
  for (const line of query.businessLines) params.append('businessLine', line)
  for (const brandId of query.brandIds) params.append('brandId', String(brandId))
  for (const ctCode of query.ctCodes) params.append('ctCode', ctCode)
  for (const userId of query.userIds) params.append('userId', userId)
  if (query.accepted !== null) {
    const { from, to } = acceptedDatesOf(query.accepted, businessToday())
    params.set('acceptedFrom', from)
    params.set('acceptedTo', to)
  }
  const q = searchTerm(query.q)
  if (q !== '') params.set('q', q)
  return params
}

const listParams = (query: TaskListQuery, cursor: string | null): URLSearchParams => {
  const params = conditionParams(query)
  params.set('limit', String(PAGE_LIMIT))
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

/** 换条件时先留着上一份列表，新的读回来再换，不闪成空白。 */
export const useTaskList = (query: TaskListQuery) =>
  useInfiniteQuery({
    queryFn: ({ pageParam, signal }) => fetchTaskPage(query, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: TaskPage) => last.nextCursor,
    placeholderData: keepPreviousData,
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

/**
 * 当前条件下的筛选项与各项单数（分面口径，由后端算），以及全部条件生效时的单数。换条件时先留着上一份；
 * `enabled` 为 false（没有打开的选项列表）时不读。
 */
export const useTaskFilterOptions = (
  { sort: _sort, ...conditions }: TaskListQuery,
  enabled: boolean,
) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) =>
      apiFetch(
        `/tasks/filter-options?${conditionParams(conditions).toString()}`,
        zTaskFilterOptionsOut,
        { cache: 'no-store', fallbackErrorMessage: '读取筛选项失败', signal },
      ),
    placeholderData: keepPreviousData,
    queryKey: tasksQueryKeys.filterOptions(conditions),
  })

/** 不存在或是别人的草稿时后端答 404，前端统一当「看不到」处理。 */
export const isTaskMissing = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404

/** 状态码为 `status` 的答复里的 `code`。 */
const errorCodeOf = (error: unknown, status: number): unknown =>
  error instanceof ApiError &&
  error.status === status &&
  typeof error.body === 'object' &&
  error.body !== null &&
  'code' in error.body
    ? error.body.code
    : undefined

/**
 * 草稿保存被拒：草稿在调用方读取之后已在别处保存过（`409 task_draft_changed`），重新读取后再保存。
 */
export const isTaskDraftChanged = (error: unknown): boolean =>
  errorCodeOf(error, 409) === 'task_draft_changed'

/** 读一张单的最新内容。 */
export const fetchTask = (taskId: string, signal?: AbortSignal) =>
  apiFetch(taskPath(taskId), taskSchema, {
    cache: 'no-store',
    fallbackErrorMessage: '读取需求单失败',
    signal: signal ?? null,
  })

// 参考视频在后台转存时，展开的单隔这么久重读一次
const REFERENCE_POLL_MS = 3000

/**
 * 读一张单；`placeholder`（列表里已有的同一张）在读回来之前先顶上。有参考视频正在转存时每隔几秒重读，
 * 全部有了结果就停。
 */
export const useTask = (taskId: string | null, placeholder?: Task) =>
  useQuery({
    enabled: taskId !== null,
    ...(placeholder === undefined ? {} : { placeholderData: placeholder }),
    queryFn: ({ signal }) => fetchTask(taskId ?? '', signal),
    queryKey: tasksQueryKeys.detail(taskId ?? ''),
    refetchInterval: ({ state }) =>
      state.data?.references.some((item) => item.status === 'pending') === true
        ? REFERENCE_POLL_MS
        : false,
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
 * 按款号查品牌与 CT（款号由调用方去空格转大写）。这款没有某项资料时那一项为 null；
 * 商品库里没有这个款号、未配置（见 `isCatalogStyleUnconfigured`）与读取失败都是查询出错。
 * 不自动重试：本机开发环境默认未配置，每次都是 409。
 */
export const catalogStyleQuery = (styleNo: string) =>
  queryOptions({
    queryFn: ({ signal }) =>
      apiFetch(`/catalog-styles?${new URLSearchParams({ styleNo })}`, zCatalogStyleOut, {
        fallbackErrorMessage: '读取款号资料失败',
        signal,
      }),
    queryKey: ['catalog-styles', styleNo],
    retry: false,
    staleTime: Infinity,
  })

/** 这个部署没配置款号资料接口（`409 catalog_style_unconfigured`）：提交不会因此被拒，不算读取失败。 */
export const isCatalogStyleUnconfigured = (error: unknown): boolean =>
  errorCodeOf(error, 409) === 'catalog_style_unconfigured'

const post = (path: string, fallbackErrorMessage: string, body?: unknown) =>
  apiFetch(path, taskSchema, { body, fallbackErrorMessage, method: 'POST' })

// 动作改的是单本身，也会改各范围的单数和筛选项；一律刷新 tasks 下的全部缓存。返回的 promise 在界面上的
// 几份都读回来后完成
const refreshTasks = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all })

const useTaskMutation = <TVariables>(mutationFn: (variables: TVariables) => Promise<Task>) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    // 失败多半是单已被别人改过（先被认领、已撤回……），同样刷新，界面跟上后端
    onError: () => void refreshTasks(queryClient),
    onSuccess: (task) => {
      queryClient.setQueryData(tasksQueryKeys.detail(task.id), task)
      void refreshTasks(queryClient)
    },
  })
}

/**
 * 一张单的发布记录（由发布组件轮询）换了状态时，刷新需求单与各处的发布记录：发布有了结果，单的细分状态
 * （如变为已发布）、列表、各范围单数和行上的发布数据都要跟上。`records` 还没读回来时为 undefined。
 */
export const useTasksFollowPublications = (
  records: readonly Pick<Publication, 'id' | 'status'>[] | undefined,
) => {
  const queryClient = useQueryClient()
  const seenRef = useRef<ReadonlyMap<string, Publication['status']> | null>(null)
  useEffect(() => {
    if (records === undefined) return
    const seen = seenRef.current
    seenRef.current = new Map(records.map((item) => [item.id, item.status]))
    if (seen === null) return
    const changed = records.some((item) => {
      const before = seen.get(item.id)
      return before !== undefined && before !== item.status
    })
    if (!changed) return
    void refreshTasks(queryClient)
    void refreshPublications(queryClient)
  }, [queryClient, records])
}

/** 建单。`id` 由调用方生成；同一 id 重发拿回已有的单，不会多建，也不会补提交。 */
export const useCreateTask = () =>
  useTaskMutation((body: TaskCreateIn) => post('/tasks', '新建需求单失败', body))

/**
 * 下单人整体替换草稿内容。`expectedUpdatedAt` 是上次读到或保存后答复里这张单的 `updatedAt`，原样传回、
 * 不经 `Date` 转换（`Date` 只到毫秒）；草稿此后已在别处保存过时被拒，见 `isTaskDraftChanged`。
 */
export const useSaveTaskDraft = () =>
  useTaskMutation(
    ({
      body,
      expectedUpdatedAt,
      taskId,
    }: {
      taskId: string
      body: TaskDraftIn
      expectedUpdatedAt: string
    }) =>
      apiFetch(taskPath(taskId), taskSchema, {
        body: { ...body, expectedUpdatedAt },
        fallbackErrorMessage: '保存草稿失败',
        method: 'PUT',
      }),
  )

/** 批量撤回、删除一次最多的张数，与后端一致。 */
export const TASK_BATCH_MAX = 20

/** 一批里通不过的一张：`id` 与原因。 */
export type TaskBatchProblem = { id: string; message: string }

/**
 * 批量撤回或删除被拒时通不过的那几张；不是这类拒绝（网络错误、参数不对……）时为 null。只给一张时后端直接答
 * 那一张的问题（403 / 404 / 409），原因就是报错那句话。
 */
export const taskBatchProblemsOf = (
  error: unknown,
  taskIds: readonly string[],
): readonly TaskBatchProblem[] | null => {
  const [only, ...others] = taskIds
  if (
    only !== undefined &&
    others.length === 0 &&
    error instanceof ApiError &&
    [403, 404, 409].includes(error.status)
  ) {
    return [{ id: only, message: error.message }]
  }
  if (!(error instanceof ApiError) || errorCodeOf(error, 422) !== 'task_batch_refused') return null
  return zTaskBatchRefusedOut.parse(error.body).problems
}

/**
 * 下单人删除草稿或还没开始制作的单，一次最多 `TASK_BATCH_MAX` 张；有一张删不了就整批不删，原因见
 * `taskBatchProblemsOf`。界面上的列表读回来之后才算完成（失败时也一样）。
 */
export const useDeleteTasks = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (taskIds: readonly string[]) =>
      apiFetch('/tasks/delete', zDeleteTasksTasksDeletePostResponse, {
        body: { ids: taskIds },
        fallbackErrorMessage: '删除需求单失败',
        method: 'POST',
      }),
    onError: () => refreshTasks(queryClient),
    onSuccess: (_, taskIds) => {
      for (const taskId of taskIds) {
        queryClient.removeQueries({ queryKey: tasksQueryKeys.detail(taskId) })
      }
      return refreshTasks(queryClient)
    },
  })
}

/** 草稿 → 待认领；内容不齐全时报错，后端的那句话说明缺什么。 */
export const useSubmitTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/submit`, '提交需求单失败'))

export const useClaimTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/claim`, '认领失败'))

/** 进行中 → 待验收，记为新的一版：一个视频（已直传并确认的上传）与交付链接至少一项。 */
export const useDeliverTask = () =>
  useTaskMutation(({ taskId, body }: { taskId: string; body: TaskDeliverIn }) =>
    post(`${taskPath(taskId)}/deliver`, '交付失败', body),
  )

/**
 * 交付版本上的动作（验收、提修改意见、撤回交付）都带 `expectedVersion`：调用方看到的待验收版本号。
 * 待验收的已换成别的版本时后端拒绝，答复说明现在是第几版。
 */
type DeliveryVersion = { taskId: string; expectedVersion: number }

/** 下单人验收第 `expectedVersion` 版：待验收 → 已验收（终态）。 */
export const useAcceptTask = () =>
  useTaskMutation(({ expectedVersion, taskId }: DeliveryVersion) =>
    post(`${taskPath(taskId)}/accept`, '验收失败', { expectedVersion }),
  )

/** 下单人对第 `expectedVersion` 版提修改意见：待验收 → 进行中，制作人再交付即下一版。 */
export const useRequestTaskChanges = () =>
  useTaskMutation(({ expectedVersion, feedback, taskId }: DeliveryVersion & { feedback: string }) =>
    post(`${taskPath(taskId)}/request-changes`, '提交修改意见失败', {
      expectedVersion,
      feedback,
    }),
  )

/**
 * 下单人把还没开始制作的单撤回为草稿，编号不变，一次最多 `TASK_BATCH_MAX` 张；有一张撤不了就整批不撤，原因见
 * `taskBatchProblemsOf`。界面上的列表读回来之后才算完成（失败时也一样）。
 */
export const useWithdrawTasks = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (taskIds: readonly string[]) =>
      apiFetch('/tasks/withdraw', zWithdrawTasksTasksWithdrawPostResponse, {
        body: { ids: taskIds },
        fallbackErrorMessage: '撤回需求单失败',
        method: 'POST',
      }),
    onError: () => refreshTasks(queryClient),
    onSuccess: ({ tasks }) => {
      for (const task of tasks) queryClient.setQueryData(tasksQueryKeys.detail(task.id), task)
      return refreshTasks(queryClient)
    },
  })
}

/** 制作人撤回第 `expectedVersion` 版：待验收 → 进行中，这一版标为已撤回。 */
export const useWithdrawTaskDelivery = () =>
  useTaskMutation(({ expectedVersion, taskId }: DeliveryVersion) =>
    post(`${taskPath(taskId)}/withdraw-delivery`, '撤回交付失败', { expectedVersion }),
  )

/** 制作人放弃认领：进行中 → 待认领，制作人清空，已挂的对话保留。 */
export const useUnclaimTask = () =>
  useTaskMutation((taskId: string) => post(`${taskPath(taskId)}/unclaim`, '放弃认领失败'))

/** 下单人或制作人手动重试一条转存失败的参考视频；按次计费，只在点击时发。 */
export const useRetryTaskReference = () =>
  useTaskMutation(({ taskId, referenceId }: { taskId: string; referenceId: string }) =>
    post(`${taskPath(taskId)}/references/${encodeURIComponent(referenceId)}/retry`, '重试转存失败'),
  )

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

/**
 * 制作人在进行中整组替换参考视频，可以清空。已有的几条传回各自对外的地址，后端原样保留、不重新转存；
 * 新的短视频平台链接会排队转存。
 */
export const useReplaceTaskReferences = () =>
  useTaskMutation(({ referenceUrls, taskId }: { taskId: string; referenceUrls: string[] }) =>
    apiFetch(`${taskPath(taskId)}/references`, taskSchema, {
      body: { referenceUrls },
      fallbackErrorMessage: '保存参考视频失败',
      method: 'PUT',
    }),
  )
