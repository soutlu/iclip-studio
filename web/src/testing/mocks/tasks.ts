import type { z } from 'zod'
import type { zTaskOut } from '@/shared/api/generated/zod.gen'
import { mockAuthUser, mockGovernor } from './auth-user'

/**
 * 需求单的桩数据。存的 `products[].coverUrl` 是提交时从商品图库转存的封面，输出时第一张产品图优先。
 */
export type MockTask = z.output<typeof zTaskOut>
type MockTaskUser = MockTask['creator']
type MockTaskProduct = MockTask['products'][number]

export const mockTasks: MockTask[] = []

const FIRST_NUMBER = 10001
let nextNumber = FIRST_NUMBER

export const resetMockTasks = () => {
  mockTasks.length = 0
  nextNumber = FIRST_NUMBER
}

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

/** 款号资料接口给这个款号的品牌与 CT；查不到时两项都为 null。 */
export const mockStyleFacts = (styleNo: string): Pick<MockTaskProduct, 'brand' | 'ct'> =>
  STYLE_SNAPSHOTS[styleNo] ?? { brand: null, ct: null }

const snapshotCovers = new Map<string, string>()

/** 给某个款号配一张提交时转存的封面（演示数据用本地图片）。 */
export const setMockStyleCover = (styleNo: string, url: string) => {
  snapshotCovers.set(styleNo, url)
}

const dateParts = (at: Date) => [
  String(at.getFullYear()),
  String(at.getMonth() + 1).padStart(2, '0'),
  String(at.getDate()).padStart(2, '0'),
]

export const mockToday = () => dateParts(new Date()).join('-')

const titleOf = (task: MockTask, at: Date) => {
  const first = task.products[0]
  return [
    dateParts(at).join(''),
    `Q${Math.floor(at.getMonth() / 3) + 1}`,
    first?.brand?.name ?? '',
    first?.styleNo ?? '',
    task.platform ?? '',
    String(task.number),
    task.country,
  ]
    .filter((part) => part !== '')
    .join('-')
}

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
export const submitMockTask = (task: MockTask, by: MockTaskUser, at = new Date()) => {
  task.products = task.products.map((item) => ({
    ...item,
    ...mockStyleFacts(item.styleNo),
    coverUrl: snapshotCovers.get(item.styleNo) ?? null,
  }))
  task.status = 'submitted'
  task.submittedAt = at.toISOString()
  task.updatedAt = task.submittedAt
  task.title = titleOf(task, at)
  task.events.unshift({ at: task.submittedAt, kind: 'submitted', user: by })
}

/** 治理者提交、测试用户认领的进行中单，一款没图的商品；每次取一个新编号。 */
export const baseMockTask = (): Omit<MockTask, 'title'> => {
  const at = new Date().toISOString()
  const creator = mockTaskUser(mockGovernor)
  const producer = mockTaskUser(mockAuthUser)
  return {
    claimedAt: at,
    country: 'US',
    createdAt: at,
    creator,
    deadline: null,
    deliveredAt: null,
    deliveryType: 'finished_video',
    deliveryUrl: null,
    description: '',
    durationSeconds: null,
    events: [
      { at, kind: 'claimed', user: producer },
      { at, kind: 'submitted', user: creator },
    ],
    id: crypto.randomUUID(),
    number: nextNumber++,
    platform: null,
    producer,
    productionMethod: 'ai',
    products: [mockTaskProduct('DEMO24001W', 'Black')],
    referenceUrls: [],
    status: 'producing',
    submittedAt: at,
    updatedAt: at,
    withdrawnAt: null,
  }
}

/**
 * 加一张已提交的需求单。默认是治理者提交、测试用户认领的进行中单（测试用户可以把对话挂上去），
 * 只有一款没图的商品；要别的样子用 `overrides` 改。
 */
export const addMockTask = (title: string, overrides: Partial<Omit<MockTask, 'title'>> = {}) => {
  const task = { ...baseMockTask(), ...overrides, title }
  mockTasks.push(task)
  return task
}

/** 接口返回的样子：第一张产品图优先当封面，没有产品图才用提交时转存的封面。 */
export const mockTaskOutput = (task: MockTask): MockTask => ({
  ...task,
  products: task.products.map((item) => ({
    ...item,
    coverUrl: item.imageUrls[0] ?? item.coverUrl,
  })),
})
