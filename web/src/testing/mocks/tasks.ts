import type { z } from 'zod'
import type { zTaskOut } from '@/shared/api/generated/zod.gen'
import { formatBusinessDate } from '@/shared/lib/date-time'
import { mockAuthUser, mockGovernor } from './auth-user'
import { mockColorHasImage } from './catalog-images'
import { mockDeliveryPublished } from './publications'

type MockTaskOut = z.output<typeof zTaskOut>

/**
 * 需求单的桩数据。存的 `products[].coverUrl` 是提交时从商品图库转存的封面，输出时第一张产品图优先；
 * 处理记录、细分状态、当前处理人与参考项不存，输出时现算。
 */
export type MockTask = Omit<MockTaskOut, 'events' | 'handler' | 'references' | 'stage'>
type MockTaskUser = MockTask['creator']
type MockTaskProduct = MockTask['products'][number]

export const mockTasks: MockTask[] = []

const FIRST_NUMBER = 10001
let nextNumber = FIRST_NUMBER

export const resetMockTasks = () => {
  mockTasks.length = 0
  nextNumber = FIRST_NUMBER
  mockTransfers.clear()
}

/**
 * 桩里一条参考链接的转存情况（桩不会自己发起转存，由造数据或测试写进来）。`ready` 时对外的地址是
 * `storedUrl`；`settleAfterMs` 给了的 `pending`（演示用）在这张单第一次被单独读到之后过这么久变成 `ready`。
 */
export type MockTransfer = {
  status: 'pending' | 'ready' | 'failed'
  storedUrl: string
  durationMs: number | null
  sizeBytes: number | null
  error: string | null
  settleAfterMs?: number
  settleAt?: number
}

// 键是「单 id + 原链接」：按链接认，编辑时参考项挪了位置也还是同一条
const mockTransfers = new Map<string, MockTransfer>()
const transferKey = (taskId: string, url: string) => `${taskId} ${url}`

export const setMockTransfer = (task: Pick<MockTask, 'id'>, url: string, transfer: MockTransfer) =>
  mockTransfers.set(transferKey(task.id, url), transfer)

export const mockTransferOf = (task: Pick<MockTask, 'id'>, url: string) =>
  mockTransfers.get(transferKey(task.id, url))

/** 单独读一张单时调：演示用的转存从这时开始计时。 */
export const startMockTransfers = (task: MockTask, now = Date.now()) => {
  for (const url of task.referenceUrls) {
    const transfer = mockTransferOf(task, url)
    if (transfer?.status !== 'pending' || transfer.settleAfterMs === undefined) continue
    transfer.settleAt ??= now + transfer.settleAfterMs
  }
}

/** 前端传回的参考地址换回原链接：等于这张单里某条已转存参考项的存储地址时，就是那一条。 */
export const mockReferenceSourceOf = (task: Pick<MockTask, 'id'>, url: string) => {
  for (const [key, transfer] of mockTransfers) {
    if (
      key.startsWith(`${task.id} `) &&
      transfer.status === 'ready' &&
      transfer.storedUrl === url
    ) {
      return key.slice(task.id.length + 1)
    }
  }
  return url
}

const storedByMock = (url: string) =>
  url.startsWith(MOCK_OSS_PREFIX) ||
  [...mockTransfers.values()].some((each) => each.status === 'ready' && each.storedUrl === url)

export const mockTaskUser = (
  account: Pick<typeof mockAuthUser, 'avatarUrl' | 'departments' | 'displayName' | 'id'>,
): MockTaskUser => ({
  avatarUrl: account.avatarUrl || null,
  departments: account.departments.map((department) => department.name),
  id: account.id,
  name: account.displayName,
})

const brand = (id: number, name: string) => ({ id, name })
const ct = (code: string, name: string) => ({ code, name })
const DREAM_PAIRS = brand(2, 'DREAM PAIRS')
const BRUNO_MARC = brand(1, 'BRUNO MARC')
const NORTIV8 = brand(3, 'NORTIV8')

// 提交时按款号带出的品牌与 CT；查不到的款这两项留空
const STYLE_SNAPSHOTS: Readonly<Record<string, Pick<MockTaskProduct, 'brand' | 'ct'>>> = {
  SBLS2407M: { brand: BRUNO_MARC, ct: ct('BMAS', 'Bruno Marc') },
  SBWS2510M: { brand: BRUNO_MARC, ct: ct('BMAS', 'Bruno Marc') },
  SDKB2307W: { brand: DREAM_PAIRS, ct: ct('BOOTS', 'Boots') },
  DWUMSB2520: { brand: DREAM_PAIRS, ct: ct('BOOTS', 'Boots') },
  SDLS26012W: { brand: DREAM_PAIRS, ct: ct('DPC', 'Dream Pairs Comfort') },
  SDFA24014W: { brand: DREAM_PAIRS, ct: ct('DPC', 'Dream Pairs Comfort') },
  SDPU26016W: { brand: DREAM_PAIRS, ct: ct('DPC', 'Dream Pairs Comfort') },
  NMUMHB2505: { brand: NORTIV8, ct: ct('N8AS', 'Nortiv8') },
}

/** 款号资料接口给这个款号的品牌与 CT；没登记的款号两项都为 null。 */
export const mockStyleFacts = (styleNo: string): Pick<MockTaskProduct, 'brand' | 'ct'> =>
  STYLE_SNAPSHOTS[styleNo] ?? { brand: null, ct: null }

const snapshotCovers = new Map<string, string>()

/** 给某个款号配一张提交时转存的封面（演示数据用本地图片）。 */
export const setMockStyleCover = (styleNo: string, url: string) => {
  snapshotCovers.set(styleNo, url)
}

const titleOf = (task: MockTask, at: Date) => {
  const first = task.products[0]
  return [
    formatBusinessDate(at).replaceAll('-', ''),
    first?.brand?.name ?? '',
    first?.styleNo ?? '',
    task.platform ?? '',
    String(task.number),
    task.country,
  ]
    .filter((part) => part !== '')
    .join('_')
}

/**
 * 一版交付视频的文件名，照后端：`{标题}_V{版本号}` 加原文件的扩展名（取最后一个点之后的部分、转小写）；
 * 原名没有扩展名时不加。
 */
export const mockDeliveryFileName = (title: string, version: number, original: string) => {
  const dot = original.lastIndexOf('.')
  const ext = dot > 0 && dot < original.length - 1 ? original.slice(dot).toLowerCase() : ''
  return `${title}_V${version}${ext}`
}

type MockDelivery = MockTask['deliveries'][number]

/** 造一版交付：缺省是测试用户刚交的第 1 版，没有视频和链接，还没有结论；要别的样子用 `fields` 改。 */
export const mockDelivery = (fields: Partial<MockDelivery> = {}): MockDelivery => ({
  deliveredAt: new Date().toISOString(),
  feedback: null,
  id: crypto.randomUUID(),
  outcome: null,
  producer: mockTaskUser(mockAuthUser),
  resolvedAt: null,
  resolvedBy: null,
  url: null,
  version: 1,
  video: null,
  ...fields,
})

export const mockTaskProduct = (
  styleNo: string,
  color = '',
  imageUrls: string[] = [],
): MockTaskProduct => ({
  brand: null,
  color,
  coverUrl: null,
  ct: null,
  imageUrls,
  styleNo,
})

/** 按后端提交时的做法带出品牌、CT、封面并生成标题，直接改传入的单。 */
export const submitMockTask = (task: MockTask, at = new Date()) => {
  task.products = task.products.map((item) => ({
    ...item,
    ...mockStyleFacts(item.styleNo),
    coverUrl: mockColorHasImage(item.styleNo, item.color)
      ? (snapshotCovers.get(item.styleNo) ?? null)
      : null,
  }))
  task.status = 'submitted'
  task.submittedAt = at.toISOString()
  task.updatedAt = task.submittedAt
  task.title = titleOf(task, at)
}

/** 治理者提交、测试用户认领、还没开始制作的单，一款没图的商品；每次取一个新编号。 */
export const baseMockTask = (): Omit<MockTask, 'title'> => {
  const at = new Date().toISOString()
  const creator = mockTaskUser(mockGovernor)
  const producer = mockTaskUser(mockAuthUser)
  return {
    businessLine: 'mkt',
    claimedAt: at,
    country: 'US',
    createdAt: at,
    creator,
    deadline: null,
    deliveries: [],
    deliveryType: 'finished_video',
    description: '',
    durationSeconds: null,
    id: crypto.randomUUID(),
    number: nextNumber++,
    platform: null,
    producer,
    productionMethod: 'ai',
    products: [mockTaskProduct('DEMO24001W', 'Black')],
    referenceUrls: [],
    startedAt: null,
    status: 'producing',
    submittedAt: at,
    updatedAt: at,
  }
}

/**
 * 加一张已提交的需求单。默认是治理者提交、测试用户认领、还没开始制作的单（测试用户可以把对话挂上去），
 * 只有一款没图的商品；要别的样子用 `overrides` 改。带交付而没写开始制作时间的，按第一版的交付时刻。
 */
export const addMockTask = (title: string, overrides: Partial<Omit<MockTask, 'title'>> = {}) => {
  const startedAt = overrides.deliveries?.[0]?.deliveredAt ?? null
  const task = { ...baseMockTask(), startedAt, ...overrides, title }
  mockTasks.push(task)
  return task
}

const OUTCOME_EVENTS = {
  accepted: 'accepted',
  changes_requested: 'changes_requested',
  withdrawn: 'delivery_withdrawn',
} as const

/**
 * 处理记录，照后端现算，最新的在前：草稿只有一条「保存」（最近一次保存、下单人）；其余取认领、提交
 * 的时间列，每一版交付出一条「交付」，有结论的再出一条结论；时间相同时保持这个先后。
 */
const mockTaskEvents = (task: MockTask): MockTaskOut['events'] => {
  if (task.status === 'draft') {
    return [{ at: task.updatedAt, kind: 'saved', user: task.creator, version: null }]
  }
  const events: MockTaskOut['events'] = []
  for (const delivery of [...task.deliveries].reverse()) {
    const { outcome, resolvedAt, resolvedBy, version } = delivery
    if (outcome !== null && resolvedAt !== null && resolvedBy !== null) {
      events.push({ at: resolvedAt, kind: OUTCOME_EVENTS[outcome], user: resolvedBy, version })
    }
    events.push({ at: delivery.deliveredAt, kind: 'delivered', user: delivery.producer, version })
  }
  if (task.claimedAt !== null && task.producer !== null) {
    events.push({ at: task.claimedAt, kind: 'claimed', user: task.producer, version: null })
  }
  if (task.submittedAt !== null) {
    events.push({ at: task.submittedAt, kind: 'submitted', user: task.creator, version: null })
  }
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

/**
 * 细分状态与当前处理人，照后端：进行中还没开始制作的是已认领，再按最新一版的结论分出待修改、待重交，已验收且有一版已发布为已发布；
 * 草稿与待验收由下单人处理，进行中由制作人处理。桩里只在这里推导，输出与筛选都调它。
 */
export const mockTaskProgress = (task: MockTask): Pick<MockTaskOut, 'handler' | 'stage'> => {
  const handler =
    task.status === 'draft' || task.status === 'delivered'
      ? task.creator
      : task.status === 'producing'
        ? task.producer
        : null
  if (task.status === 'producing') {
    if (task.startedAt === null) return { handler, stage: 'claimed' }
    const latest = task.deliveries.at(-1)?.outcome
    if (latest === 'changes_requested') return { handler, stage: 'changes_requested' }
    if (latest === 'withdrawn') return { handler, stage: 'delivery_withdrawn' }
    return { handler, stage: 'producing' }
  }
  if (task.status === 'accepted' && task.deliveries.some(({ id }) => mockDeliveryPublished(id))) {
    return { handler, stage: 'published' }
  }
  return { handler, stage: task.status }
}

// 桩的对象存储地址前缀，与上传桩一致
const MOCK_OSS_PREFIX = 'http://localhost/mock-oss/'

/**
 * 参考项，照后端由参考地址现算：记了转存情况的按它；桩的对象存储里的地址（含转存好的）为已转存、没有原链接；
 * 其余都是普通链接。id 由单号与位置推出，同一张单每次输出都一样。
 */
export const mockTaskReferences = (task: MockTask, now = Date.now()): MockTaskOut['references'] =>
  task.referenceUrls.map((url, index) => {
    const id = `${task.id.slice(0, -4)}${index.toString(16).padStart(4, '0')}`
    const transfer = mockTransferOf(task, url)
    if (
      transfer?.status === 'pending' &&
      transfer.settleAt !== undefined &&
      transfer.settleAt <= now
    ) {
      transfer.status = 'ready'
    }
    if (transfer !== undefined) {
      const ready = transfer.status === 'ready'
      return {
        durationMs: ready ? transfer.durationMs : null,
        error: transfer.status === 'failed' ? transfer.error : null,
        id,
        sizeBytes: ready ? transfer.sizeBytes : null,
        sourceUrl: url,
        status: transfer.status,
        url: ready ? transfer.storedUrl : url,
      }
    }
    const stored = storedByMock(url)
    return {
      durationMs: null,
      error: null,
      id,
      sizeBytes: null,
      sourceUrl: stored ? null : url,
      status: stored ? 'ready' : 'link',
      url,
    }
  })

/**
 * 接口返回的样子：第一张产品图优先当封面，没有产品图才用提交时转存的封面；带上现算的处理记录、细分状态、
 * 当前处理人与参考项，`referenceUrls` 是各参考项对外的地址。
 */
export const mockTaskOutput = (task: MockTask): MockTaskOut => {
  const references = mockTaskReferences(task)
  return {
    ...task,
    ...mockTaskProgress(task),
    events: mockTaskEvents(task),
    referenceUrls: references.map((item) => item.url),
    references,
    products: task.products.map((item) => ({
      ...item,
      coverUrl: item.imageUrls[0] ?? item.coverUrl,
    })),
  }
}
