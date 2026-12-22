import { http, HttpResponse } from 'msw'
import type { z } from 'zod'
import {
  zTaskBatchIn,
  zTaskCreateIn,
  zTaskDeliverIn,
  zTaskDeliveryVersionIn,
  zTaskImagesIn,
  zTaskReferencesIn,
  zTaskRequestChangesIn,
  zTaskSaveIn,
  zTaskStageOptionOut,
} from '@/shared/api/generated/zod.gen'
import { businessToday, formatBusinessDate } from '@/shared/lib/date-time'
import {
  TIKTOK_MAX_VIDEO_BYTES,
  TIKTOK_MAX_VIDEO_SIZE,
  targetsTikTok,
} from '@/shared/publications/tiktok'
import sampleVideoUrl from '../fixtures/sample-video.mp4?no-inline'
import type { mockAuthUser } from './auth-user'
import { mockStyleColorsOf } from './catalog-images'
import { mockHasLivePublication } from './publications'
import {
  baseMockTask,
  mockDeliveryFileName,
  mockTaskOutput,
  mockTaskProduct,
  mockTaskProgress,
  mockReferenceSourceOf,
  mockTaskReferences,
  mockTasks,
  mockTaskUser,
  mockTransferOf,
  setMockTransfer,
  startMockTransfers,
  submitMockTask,
  type MockTask,
} from './tasks'
import { mockUploadOf } from './uploads'

/**
 * 需求单接口的桩，规则照后端：草稿只有下单人看得到；动作按「看不到 404 → 角色不对 403 → 状态不对 409」判定，
 * 入参不合格 422。
 */
type MockAccount = typeof mockAuthUser

const fail = (detail: string, status: number) => HttpResponse.json({ detail }, { status })
const conflict = (code: string, detail: string) =>
  HttpResponse.json({ code, detail }, { status: 409 })

/** 待验收的那一版（待验收单的最新一版）不是调用方看到的 `expectedVersion` 时，照后端答 409。 */
const versionConflict = (task: MockTask, expectedVersion: number) => {
  const current = task.deliveries.at(-1)?.version
  return current === expectedVersion
    ? null
    : conflict(
        'task_delivery_changed',
        `交付内容已更新至第 ${current} 版，请查看最新版本后重新确认`,
      )
}

/** 新的更新时间：比上一次至少晚 1 毫秒，同一毫秒里连续保存也不重复。 */
const touched = (previous: string) =>
  new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString()

const MISSING_TASK = '需求单不存在'
// 新加的链接、重试之后过这么久转存好
const RETRY_SETTLE_MS = 4000
// 会转存的短视频平台，其余链接只存网址
const TRANSFER_HOST = /^https?:\/\/([\w-]+\.)*(tiktok|instagram)\.com\//
const visibleTo = (task: MockTask, userId: string) =>
  task.status !== 'draft' || task.creator.id === userId

type Rule = {
  role: 'anyone' | 'creator' | 'producer'
  statuses: readonly MockTask['status'][]
  wrongRole: string
  wrongStatus: string
  /** 开始制作后不能做的动作，开始后答这句。 */
  started?: string
}

const RULES = {
  edit: {
    role: 'creator',
    statuses: ['draft'],
    wrongRole: '只有下单人可以修改需求单',
    wrongStatus: '需求单提交后不能再修改',
  },
  delete: {
    role: 'creator',
    statuses: ['draft', 'submitted', 'producing'],
    wrongRole: '只有下单人可以删除需求单',
    wrongStatus: '已开始制作的需求单不能删除',
    started: '已开始制作的需求单不能删除',
  },
  submit: {
    role: 'creator',
    statuses: ['draft'],
    wrongRole: '只有下单人可以提交需求单',
    wrongStatus: '需求单已提交',
  },
  claim: {
    role: 'anyone',
    statuses: ['submitted'],
    wrongRole: '',
    wrongStatus: '需求单不在待认领状态',
  },
  unclaim: {
    role: 'producer',
    statuses: ['producing'],
    wrongRole: '只有制作人可以放弃认领',
    wrongStatus: '只有进行中的需求单可以放弃认领',
  },
  deliver: {
    role: 'producer',
    statuses: ['producing'],
    wrongRole: '只有制作人可以交付',
    wrongStatus: '只有进行中的需求单可以交付',
  },
  accept: {
    role: 'creator',
    statuses: ['delivered'],
    wrongRole: '只有下单人可以验收',
    wrongStatus: '只有待验收的需求单可以验收',
  },
  requestChanges: {
    role: 'creator',
    statuses: ['delivered'],
    wrongRole: '只有下单人可以提修改意见',
    wrongStatus: '只有待验收的需求单可以提修改意见',
  },
  withdraw: {
    role: 'creator',
    statuses: ['submitted', 'producing'],
    wrongRole: '只有下单人可以撤回需求单',
    wrongStatus: '需求单还是草稿，无需撤回',
    started: '已开始制作的需求单不能撤回',
  },
  withdrawDelivery: {
    role: 'producer',
    statuses: ['delivered'],
    wrongRole: '只有制作人可以撤回交付',
    wrongStatus: '只有待验收的需求单可以撤回交付',
  },
  images: {
    role: 'producer',
    statuses: ['producing'],
    wrongRole: '只有制作人可以修改产品图',
    wrongStatus: '只有进行中的需求单可以修改产品图',
  },
  references: {
    role: 'producer',
    statuses: ['producing'],
    wrongRole: '只有制作人可以修改参考视频',
    wrongStatus: '只有进行中的需求单可以修改参考视频',
  },
} satisfies Record<string, Rule>

/** 判定一个动作：通过时返回那张单，否则返回该答的错误。给了 `position` 时那一款不存在也按看不到处理。 */
const guard = (
  taskId: unknown,
  userId: string,
  rule: Rule,
  position?: number,
): { task: MockTask; error?: never } | { task?: never; error: Response } => {
  const task = mockTasks.find((item) => item.id === taskId)
  if (task === undefined || !visibleTo(task, userId)) return { error: fail(MISSING_TASK, 404) }
  if (position !== undefined && task.products[position] === undefined) {
    return { error: fail('需求单里没有这一款商品', 404) }
  }
  const allowed = {
    anyone: true,
    creator: task.creator.id === userId,
    producer: task.producer?.id === userId,
  }[rule.role]
  if (!allowed) return { error: fail(rule.wrongRole, 403) }
  if (rule.started !== undefined && task.startedAt !== null) {
    return { error: fail(rule.started, 409) }
  }
  if (!rule.statuses.includes(task.status)) return { error: fail(rule.wrongStatus, 409) }
  return { task }
}

/**
 * 整批撤回或删除的判定，照后端：有一张通不过就整批不动。只给一张时直接答那一张的错误，多张时答 422 并逐张列出。
 */
const guardBatch = async (
  request: Request,
  userId: string,
  rule: Rule,
  undone: '撤回' | '删除',
): Promise<{ tasks: MockTask[]; error?: never } | { tasks?: never; error: Response }> => {
  const parsed = zTaskBatchIn.safeParse(await request.json())
  if (!parsed.success) return { error: fail('一次须给 1 到 20 张需求单', 422) }
  const checked = parsed.data.ids.map((id) => ({ id, ...guard(id, userId, rule) }))
  const refused = checked.flatMap(({ error, id }) => (error === undefined ? [] : [{ error, id }]))
  const [first] = refused
  if (first === undefined) return { tasks: checked.flatMap(({ task }) => task ?? []) }
  if (checked.length === 1) return { error: first.error }
  const problems = await Promise.all(
    refused.map(async ({ error, id }) => {
      const { detail } = (await error.json()) as { detail: string }
      const known = mockTasks.find((task) => task.id === id && visibleTo(task, userId))
      return { id, message: detail, number: known?.number ?? null }
    }),
  )
  const lines = problems.map(
    ({ message, number }) => `${number === null ? '所选需求单' : `#${number}`}：${message}`,
  )
  return {
    error: HttpResponse.json(
      {
        code: 'task_batch_refused',
        detail: [`本批需求单未${undone}，请处理提示的问题后重试`, ...lines].join('\n'),
        problems,
      },
      { status: 422 },
    ),
  }
}

/** 把对话挂到这张单并记为开始制作，不能挂时返回该答的错误：只有进行中需求单的制作人可以挂。 */
export const mockStartTask = (taskId: string, userId: string): Response | null => {
  const task = mockTasks.find((item) => item.id === taskId)
  if (task === undefined || !visibleTo(task, userId)) return fail(MISSING_TASK, 422)
  if (task.producer?.id !== userId) return fail('只有需求单的制作人可以挂对话', 403)
  if (task.status !== 'producing') return fail('需求单已不在进行中，不能再挂对话', 409)
  task.startedAt ??= new Date().toISOString()
  return null
}

const inScope = (task: MockTask, scope: string, userId: string) => {
  const mine = task.creator.id === userId
  switch (scope) {
    case 'mine':
      return mine && task.status !== 'draft'
    case 'claimed':
      return task.producer?.id === userId
    case 'queue':
      return task.status === 'submitted'
    case 'drafts':
      return mine && task.status === 'draft'
    case 'deliveries':
      return mine && task.status === 'delivered'
    case 'todo':
      return task.status !== 'draft' && mockTaskProgress(task).handler?.id === userId
    case 'accepted':
    case 'published':
      return mockTaskProgress(task).stage === scope
    default:
      return task.status !== 'draft'
  }
}

const SCOPES = [
  'all',
  'mine',
  'claimed',
  'queue',
  'drafts',
  'deliveries',
  'todo',
  'accepted',
  'published',
] as const

const STAGES = zTaskStageOptionOut.shape.stage.options

/** 下单、制作或交付过这张单的人，按 id。 */
const peopleOf = (task: MockTask): ReadonlyMap<string, MockTask['creator']> =>
  new Map(
    [task.creator, task.producer, ...task.deliveries.map((delivery) => delivery.producer)].flatMap(
      (user) => (user === null ? [] : [[user.id, user]]),
    ),
  )

const matchesQuery = (task: MockTask, q: string) => {
  const term = q.toLowerCase()
  return (
    (/^\d+$/.test(q) && task.number === Number(q)) ||
    task.products.some(
      (item) =>
        item.styleNo.toLowerCase().includes(term) ||
        (item.ct?.code.toLowerCase().includes(term) ?? false),
    ) ||
    [...peopleOf(task).values()].some((user) => user.name.toLowerCase().includes(term))
  )
}

/**
 * 列表与筛选项共用的条件：业务线、品牌、CT、用户、细分状态可多选，同一项内取并集，不同项之间取交集；验收日按 UTC+8 算，
 * 起止都含当天。
 */
type MockTaskFilter = {
  scope: string
  businessLines: string[]
  brandIds: string[]
  ctCodes: string[]
  userIds: string[]
  stages: string[]
  status: string | null
  acceptedFrom: string | null
  acceptedTo: string | null
  q: string
}

const filterOf = (params: URLSearchParams): MockTaskFilter => ({
  scope: params.get('scope') ?? 'all',
  businessLines: params.getAll('businessLine'),
  brandIds: params.getAll('brandId'),
  ctCodes: params.getAll('ctCode'),
  userIds: params.getAll('userId'),
  stages: params.getAll('stage'),
  status: params.get('status'),
  acceptedFrom: params.get('acceptedFrom'),
  acceptedTo: params.get('acceptedTo'),
  q: params.get('q')?.trim() ?? '',
})

const anyOf = (selected: readonly string[], values: readonly (string | undefined)[]) =>
  selected.length === 0 || values.some((value) => value !== undefined && selected.includes(value))

const acceptedBetween = (task: MockTask, from: string | null, to: string | null) => {
  if (from === null && to === null) return true
  const at = task.deliveries.find((delivery) => delivery.outcome === 'accepted')?.resolvedAt
  if (at == null) return false
  const day = formatBusinessDate(new Date(at))
  return (from === null || day >= from) && (to === null || day <= to)
}

const matches = (task: MockTask, filter: MockTaskFilter, userId: string) =>
  inScope(task, filter.scope, userId) &&
  anyOf(filter.businessLines, [task.businessLine ?? undefined]) &&
  anyOf(
    filter.brandIds,
    task.products.map((item) => (item.brand === null ? undefined : String(item.brand.id))),
  ) &&
  anyOf(
    filter.ctCodes,
    task.products.map((item) => item.ct?.code),
  ) &&
  anyOf(filter.userIds, [...peopleOf(task).keys()]) &&
  anyOf(filter.stages, [mockTaskProgress(task).stage]) &&
  (filter.status === null || task.status === filter.status) &&
  acceptedBetween(task, filter.acceptedFrom, filter.acceptedTo) &&
  (filter.q === '' || matchesQuery(task, filter.q))

/** 按单计数：每张单给出的各项各计一次（同一张单里重复的项只计一次）。 */
const tally = <T extends object>(
  tasks: readonly MockTask[],
  itemsOf: (task: MockTask) => ReadonlyMap<string, T>,
): (T & { count: number })[] => {
  const counted = new Map<string, T & { count: number }>()
  for (const task of tasks) {
    for (const [key, item] of itemsOf(task)) {
      const entry = counted.get(key) ?? { ...item, count: 0 }
      entry.count += 1
      counted.set(key, entry)
    }
  }
  return [...counted.values()]
}

const sorted = (tasks: MockTask[], sort: string) =>
  [...tasks].sort((a, b) => {
    if (sort === 'old') return a.number - b.number
    if (sort === 'due' && a.deadline !== b.deadline) {
      if (a.deadline === null) return 1
      if (b.deadline === null) return -1
      return a.deadline < b.deadline ? -1 : 1
    }
    return b.number - a.number
  })

const BAD_CURSOR = 'cursor 不是一个有效的翻页位置'

const urlListError = (urls: readonly string[]) => {
  if (urls.length > 16) return '最多 16 个地址'
  const bad = urls.findIndex((url) => !/^https?:\/\/\S+$/.test(url))
  return bad < 0 ? null : `[${bad}] 必须是 http:// 或 https:// 地址`
}

/** 需求单的全部内容，建单与整体保存共用。 */
type DraftBody = Omit<z.output<typeof zTaskSaveIn>, 'expectedUpdatedAt'>

const contentError = (draft: DraftBody) => {
  const styles = draft.products.map((item) => item.styleNo.trim().toUpperCase())
  if (styles.some((styleNo) => styleNo === '')) return '商品款号不能为空'
  const chosen = draft.products.map((item, at) =>
    JSON.stringify([styles[at], item.color.trim().toLowerCase()]),
  )
  if (new Set(chosen).size !== chosen.length) {
    return '同一张需求单里，款号和颜色都相同的商品不能重复'
  }
  return (
    urlListError(draft.referenceUrls ?? []) ??
    draft.products.map((item) => urlListError(item.imageUrls ?? [])).find((e) => e !== null) ??
    null
  )
}

const applyDraft = (task: MockTask, draft: DraftBody) => {
  Object.assign(task, {
    businessLine: draft.businessLine ?? null,
    country: draft.country,
    deadline: draft.deadline ?? null,
    deliveryType: draft.deliveryType,
    description: draft.description,
    durationSeconds: draft.durationSeconds ?? null,
    platform: draft.platform ?? null,
    productionMethod: draft.productionMethod,
    products: draft.products.map((item) =>
      mockTaskProduct(item.styleNo.trim().toUpperCase(), item.color.trim(), [
        ...new Set(item.imageUrls ?? []),
      ]),
    ),
    // 传回的存储地址认回原来那一条，不重新转存
    referenceUrls: [
      ...new Set((draft.referenceUrls ?? []).map((url) => mockReferenceSourceOf(task, url))),
    ],
    updatedAt: touched(task.updatedAt),
  })
}

const ANY_COLOR = '不限颜色'
const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** 颜色须是商品图上这款的颜色或「不限颜色」，报错同后端。 */
const colorError = (products: readonly { styleNo: string; color: string }[]) => {
  for (const [index, item] of products.entries()) {
    if (sameColor(item.color, ANY_COLOR)) continue
    const styleNo = item.styleNo.trim().toUpperCase()
    const colors = mockStyleColorsOf(styleNo)
    if (colors.length === 0) {
      return `第 ${index + 1} 款商品 ${styleNo} 在商品库里没有可选颜色，确认不限颜色后再填「${ANY_COLOR}」`
    }
    if (!colors.some((color) => sameColor(color, item.color))) {
      return `第 ${index + 1} 款商品 ${styleNo} 没有颜色「${item.color}」，可选颜色：${colors.join('、')}`
    }
  }
  return null
}

const submitError = (task: {
  products: readonly { styleNo: string; color: string }[]
  businessLine?: string | null | undefined
  description: string
  deadline?: string | null | undefined
}) => {
  const blank = task.products.findIndex((item) => item.color.trim() === '')
  if (blank >= 0) return `须为第 ${blank + 1} 款商品选择颜色`
  if (task.businessLine == null) return '须选择业务线'
  if (task.description.trim() === '') return '须填写需求描述'
  if (task.deadline == null) return '须填写期望交付日'
  if (task.deadline < businessToday()) return '期望交付日不能早于今天'
  return colorError(task.products)
}

/** 给待验收的那一版（待验收单的最新一版）记下结论；版本只增不删。 */
const resolvePending = (
  task: MockTask,
  resolution: Partial<Pick<MockTask['deliveries'][number], 'feedback'>> &
    Pick<MockTask['deliveries'][number], 'outcome' | 'resolvedAt' | 'resolvedBy'>,
) => {
  task.deliveries = task.deliveries.map((delivery, index) =>
    index === task.deliveries.length - 1 ? { ...delivery, ...resolution } : delivery,
  )
}

const envelope = (task: MockTask, status = 200) =>
  HttpResponse.json({ task: mockTaskOutput(task) }, { status })

export const taskHandlers = (activeUser: () => MockAccount) => {
  const me = () => mockTaskUser(activeUser())
  return [
    http.get('*/api/tasks', ({ request }) => {
      const params = new URL(request.url).searchParams
      const userId = activeUser().id
      const ids = params.getAll('ids')
      if (ids.length > 0) {
        const others = [
          'scope',
          'businessLine',
          'brandId',
          'ctCode',
          'userId',
          'stage',
          'status',
          'acceptedFrom',
          'acceptedTo',
          'q',
          'sort',
          'cursor',
        ]
        if (others.some((key) => params.has(key))) {
          return fail('ids 不能与其他筛选、排序或翻页参数同时使用', 422)
        }
        if (ids.length > 100) return fail('ids 一次最多 100 个', 422)
        const found = mockTasks.filter((task) => ids.includes(task.id) && visibleTo(task, userId))
        return HttpResponse.json({
          items: sorted(found, 'new').map(mockTaskOutput),
          nextCursor: null,
        })
      }
      const sort = params.get('sort') ?? 'new'
      const limit = Number(params.get('limit') ?? 20)
      const cursor = params.get('cursor')
      const filter = filterOf(params)
      const matched = mockTasks.filter((task) => matches(task, filter, userId))
      let offset = 0
      if (cursor !== null) {
        const [cursorSort, at] = cursor.split(':')
        if (cursorSort !== sort || !/^\d+$/.test(at ?? '')) return fail(BAD_CURSOR, 422)
        offset = Number(at)
      }
      const rows = sorted(matched, sort)
      const items = rows.slice(offset, offset + limit)
      const end = offset + items.length
      return HttpResponse.json({
        items: items.map(mockTaskOutput),
        nextCursor: end < rows.length ? `${sort}:${end}` : null,
      })
    }),

    http.get('*/api/tasks/counts', () => {
      const userId = activeUser().id
      return HttpResponse.json(
        Object.fromEntries(
          SCOPES.map((scope) => [
            scope,
            mockTasks.filter((task) => inScope(task, scope, userId)).length,
          ]),
        ),
      )
    }),

    // 分面计数：某一类的计数不套用这一类自己的已选条件，其余条件照常
    http.get('*/api/tasks/filter-options', ({ request }) => {
      const filter = { ...filterOf(new URL(request.url).searchParams), status: null }
      const userId = activeUser().id
      const matching = (cleared: Partial<MockTaskFilter>) =>
        mockTasks.filter((task) => matches(task, { ...filter, ...cleared }, userId))
      const brands = tally(
        matching({ brandIds: [] }),
        (task) =>
          new Map(
            task.products.flatMap((item) =>
              item.brand ? [[String(item.brand.id), item.brand]] : [],
            ),
          ),
      )
      const cts = tally(
        matching({ ctCodes: [] }),
        (task) =>
          new Map(task.products.flatMap((item) => (item.ct ? [[item.ct.code, item.ct]] : []))),
      )
      const users = tally(matching({ userIds: [] }), peopleOf)
      const staged = matching({ stages: [] }).map((task) => mockTaskProgress(task).stage)
      return HttpResponse.json({
        brands: brands.sort((a, b) => a.name.localeCompare(b.name)),
        cts: cts.sort((a, b) => a.code.localeCompare(b.code)),
        users: users.sort(
          (a, b) =>
            Number(b.id === userId) - Number(a.id === userId) ||
            b.count - a.count ||
            a.name.localeCompare(b.name, 'zh-CN'),
        ),
        stages: STAGES.map((stage) => ({
          count: staged.filter((each) => each === stage).length,
          stage,
        })),
        total: matching({}).length,
      })
    }),

    http.post('*/api/tasks', async ({ request }) => {
      const parsed = zTaskCreateIn.safeParse(await request.json())
      if (!parsed.success) return fail('需求单内容不合格', 422)
      const body = parsed.data
      // 后端先查内容齐不齐再建单，被拒的「建并提交」不留草稿
      const blocked = body.submit ? submitError(body) : null
      if (blocked !== null) return fail(blocked, 422)
      const existing = mockTasks.find((task) => task.id === body.id)
      if (existing !== undefined) {
        return existing.creator.id === activeUser().id
          ? envelope(existing)
          : fail(MISSING_TASK, 404)
      }
      const invalid = contentError(body)
      if (invalid !== null) return fail(invalid, 422)
      const now = new Date().toISOString()
      const task: MockTask = {
        ...baseMockTask(),
        claimedAt: null,
        createdAt: now,
        creator: me(),
        id: body.id,
        producer: null,
        status: 'draft',
        submittedAt: null,
        title: null,
      }
      applyDraft(task, body)
      mockTasks.push(task)
      if (body.submit) submitMockTask(task)
      return envelope(task, 201)
    }),

    http.get('*/api/tasks/:taskId', ({ params }) => {
      const task = mockTasks.find((item) => item.id === params['taskId'])
      if (task === undefined || !visibleTo(task, activeUser().id)) return fail(MISSING_TASK, 404)
      startMockTransfers(task)
      return envelope(task)
    }),

    http.put('*/api/tasks/:taskId', async ({ params, request }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.edit)
      if (error) return error
      const parsed = zTaskSaveIn.safeParse(await request.json())
      if (!parsed.success) return fail('需求单内容不合格', 422)
      const invalid = contentError(parsed.data)
      if (invalid !== null) return fail(invalid, 422)
      if (parsed.data.expectedUpdatedAt !== task.updatedAt) {
        return conflict('task_draft_changed', '草稿内容已在其他位置更新，请重新核对后保存')
      }
      applyDraft(task, parsed.data)
      return envelope(task)
    }),

    http.post('*/api/tasks/delete', async ({ request }) => {
      const { error, tasks } = await guardBatch(request, activeUser().id, RULES.delete, '删除')
      if (error) return error
      for (const task of tasks) mockTasks.splice(mockTasks.indexOf(task), 1)
      return new HttpResponse(null, { status: 204 })
    }),

    // 回到草稿：编号不变，标题、制作人与提交、认领时间清空
    http.post('*/api/tasks/withdraw', async ({ request }) => {
      const { error, tasks } = await guardBatch(request, activeUser().id, RULES.withdraw, '撤回')
      if (error) return error
      for (const task of tasks) {
        Object.assign(task, {
          claimedAt: null,
          producer: null,
          status: 'draft',
          submittedAt: null,
          title: null,
          updatedAt: touched(task.updatedAt),
        })
      }
      return HttpResponse.json({ tasks: tasks.map((task) => mockTaskOutput(task)) })
    }),

    http.post('*/api/tasks/:taskId/submit', ({ params }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.submit)
      if (error) return error
      const blocked = submitError(task)
      if (blocked !== null) return fail(blocked, 422)
      submitMockTask(task)
      return envelope(task)
    }),

    http.post('*/api/tasks/:taskId/claim', ({ params }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.claim)
      if (error) return error
      const at = new Date().toISOString()
      Object.assign(task, { claimedAt: at, producer: me(), status: 'producing', updatedAt: at })
      return envelope(task)
    }),

    // 回到待认领；已挂的对话不动，认领时间清空后处理记录里不再有认领那条
    http.post('*/api/tasks/:taskId/unclaim', ({ params }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.unclaim)
      if (error) return error
      Object.assign(task, {
        claimedAt: null,
        producer: null,
        status: 'submitted',
        updatedAt: new Date().toISOString(),
      })
      return envelope(task)
    }),

    http.post('*/api/tasks/:taskId/deliver', async ({ params, request }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.deliver)
      if (error) return error
      const parsed = zTaskDeliverIn.safeParse(await request.json())
      if (!parsed.success) return fail('交付物不合格', 422)
      const chosen = parsed.data.video
      // 照后端：版本号接着已有的最大版本号往后排；地址与大小取上传台账里的，只认视频；
      // 文件名由标题与版本号生成，原名只取扩展名
      const version = (task.deliveries.at(-1)?.version ?? 0) + 1
      const upload = mockUploadOf(chosen.uploadId)
      if (upload?.kind !== 'video') return fail('视频须为本人上传的视频', 422)
      if (targetsTikTok(task.platform) && (upload.sizeBytes ?? 0) > TIKTOK_MAX_VIDEO_BYTES) {
        return fail(`投放平台为 TikTok 的需求单，交付视频不能超过 ${TIKTOK_MAX_VIDEO_SIZE}`, 422)
      }
      const at = new Date().toISOString()
      task.deliveries = [
        ...task.deliveries,
        {
          deliveredAt: at,
          feedback: null,
          id: crypto.randomUUID(),
          outcome: null,
          producer: me(),
          resolvedAt: null,
          resolvedBy: null,
          url: null,
          version,
          video: {
            durationMs: chosen.durationMs ?? null,
            fileName: mockDeliveryFileName(task.title ?? '', version, chosen.fileName.trim()),
            sizeBytes: upload.sizeBytes ?? 0,
            url: upload.url,
          },
        },
      ]
      Object.assign(task, {
        startedAt: task.startedAt ?? at,
        status: 'delivered',
        updatedAt: at,
      })
      return envelope(task)
    }),

    http.post('*/api/tasks/:taskId/accept', async ({ params, request }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.accept)
      if (error) return error
      const parsed = zTaskDeliveryVersionIn.safeParse(await request.json())
      if (!parsed.success) return fail('缺少 expectedVersion', 422)
      const changed = versionConflict(task, parsed.data.expectedVersion)
      if (changed !== null) return changed
      const at = new Date().toISOString()
      resolvePending(task, { outcome: 'accepted', resolvedAt: at, resolvedBy: me() })
      Object.assign(task, { status: 'accepted', updatedAt: at })
      return envelope(task)
    }),

    http.post('*/api/tasks/:taskId/request-changes', async ({ params, request }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.requestChanges)
      if (error) return error
      const parsed = zTaskRequestChangesIn.safeParse(await request.json())
      if (!parsed.success) return fail('修改意见不合格', 422)
      const changed = versionConflict(task, parsed.data.expectedVersion)
      if (changed !== null) return changed
      const feedback = parsed.data.feedback.trim()
      if (feedback === '') return fail('请填写修改意见', 422)
      if (feedback.length > 2000) return fail('修改意见最长 2000 个字', 422)
      const at = new Date().toISOString()
      resolvePending(task, {
        feedback,
        outcome: 'changes_requested',
        resolvedAt: at,
        resolvedBy: me(),
      })
      Object.assign(task, { status: 'producing', updatedAt: at })
      return envelope(task)
    }),

    http.post('*/api/tasks/:taskId/withdraw-delivery', async ({ params, request }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.withdrawDelivery)
      if (error) return error
      const parsed = zTaskDeliveryVersionIn.safeParse(await request.json())
      if (!parsed.success) return fail('缺少 expectedVersion', 422)
      const changed = versionConflict(task, parsed.data.expectedVersion)
      if (changed !== null) return changed
      const pending = task.deliveries.at(-1)
      if (pending !== undefined && mockHasLivePublication(pending.id)) {
        return fail('视频正在发布、已排期或已发布，无法撤回交付', 409)
      }
      const at = new Date().toISOString()
      resolvePending(task, { outcome: 'withdrawn', resolvedAt: at, resolvedBy: me() })
      Object.assign(task, { status: 'producing', updatedAt: at })
      return envelope(task)
    }),

    // 照后端「看不到 404 → 没有这条 404 → 不是下单人或制作人 403 → 不是失败状态 409」；重试后重新排队，
    // 过几秒转存好
    http.post('*/api/tasks/:taskId/references/:referenceId/retry', ({ params }) => {
      const userId = activeUser().id
      const task = mockTasks.find((item) => item.id === params['taskId'])
      if (task === undefined || !visibleTo(task, userId)) return fail(MISSING_TASK, 404)
      const reference = mockTaskReferences(task).find(({ id }) => id === params['referenceId'])
      if (reference === undefined) return fail('需求单里没有这条参考项', 404)
      if (task.creator.id !== userId && task.producer?.id !== userId) {
        return fail('只有下单人或制作人可以重试转存', 403)
      }
      const transfer =
        reference.sourceUrl === null ? undefined : mockTransferOf(task, reference.sourceUrl)
      if (transfer?.status !== 'failed') return fail('只有转存失败的参考视频可以重试', 409)
      Object.assign(transfer, {
        error: null,
        settleAt: Date.now() + RETRY_SETTLE_MS,
        status: 'pending',
      })
      return envelope(task)
    }),

    http.put('*/api/tasks/:taskId/references', async ({ params, request }) => {
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.references)
      if (error) return error
      const parsed = zTaskReferencesIn.safeParse(await request.json())
      if (!parsed.success) return fail('参考视频地址不合格', 422)
      const invalid = urlListError(parsed.data.referenceUrls)
      if (invalid !== null) return fail(invalid, 422)
      // 传回的存储地址认回原来那一条，只有新加的才转存
      const urls = [
        ...new Set(parsed.data.referenceUrls.map((url) => mockReferenceSourceOf(task, url))),
      ]
      for (const url of urls) {
        if (task.referenceUrls.includes(url) || !TRANSFER_HOST.test(url)) continue
        setMockTransfer(task, url, {
          durationMs: 8000,
          error: null,
          settleAt: Date.now() + RETRY_SETTLE_MS,
          sizeBytes: null,
          status: 'pending',
          storedUrl: new URL(sampleVideoUrl, window.location.origin).href,
        })
      }
      task.referenceUrls = urls
      task.updatedAt = touched(task.updatedAt)
      return envelope(task)
    }),

    http.put('*/api/tasks/:taskId/products/:position/images', async ({ params, request }) => {
      const position = Number(params['position'])
      const { task, error } = guard(params['taskId'], activeUser().id, RULES.images, position)
      if (error) return error
      const parsed = zTaskImagesIn.safeParse(await request.json())
      const urls = parsed.success ? [...new Set(parsed.data.imageUrls)] : null
      const invalid = urls === null ? '产品图地址不合格' : urlListError(urls)
      if (invalid !== null || urls === null) return fail(invalid ?? '产品图地址不合格', 422)
      task.products = task.products.map((item, index) =>
        index === position ? { ...item, imageUrls: urls } : item,
      )
      task.updatedAt = new Date().toISOString()
      return envelope(task)
    }),
  ]
}
