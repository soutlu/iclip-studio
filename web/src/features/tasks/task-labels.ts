import type { Task, TaskScope, TaskSort, TaskStage } from './tasks.api'

/**
 * 需求单状态的说法，网页与 MCP 卡片只此一张：按细分状态（`stage`）取。`stage` 的取值包含 `status` 的全部取值，
 * 只有 `status` 的地方也从这里取。后端给模型的说法与此相同，由 mcp-apps/shared/views.test.ts 对照。
 */
export const TASK_STAGE_LABELS = {
  draft: '草稿',
  submitted: '待认领',
  claimed: '已认领',
  producing: '制作中',
  changes_requested: '待修改',
  delivery_withdrawn: '待重交',
  delivered: '待验收',
  accepted: '已验收',
  published: '已发布',
} satisfies Record<TaskStage, string>

export const DELIVERY_TYPE_LABELS = {
  finished_video: '成片',
  raw_footage: '素材',
  remix: '混剪',
  re_edit: '二次剪辑',
} satisfies Record<Task['deliveryType'], string>

export const PRODUCTION_METHOD_LABELS = {
  ai: 'AI',
  live: '实拍',
} satisfies Record<Task['productionMethod'], string>

export const BUSINESS_LINE_LABELS = {
  mkt: 'MKT',
  amz: 'AMZ',
  jf: 'JF',
} satisfies Record<NonNullable<Task['businessLine']>, string>

type TaskEvent = Task['events'][number]

const TASK_EVENT_LABELS = {
  saved: '保存草稿',
  submitted: '提交需求',
  claimed: '认领需求',
  delivered: '完成交付',
  accepted: '验收通过',
  changes_requested: '提出修改意见',
  delivery_withdrawn: '撤回交付',
} satisfies Record<TaskEvent['kind'], string>

/** 一版交付的叫法，如「第 2 版」。 */
export const versionLabel = (version: number): string => `第 ${version} 版`

/** 处理记录里一条动态的说法；属于某一版的在后面带版本，如「完成交付 · 第 1 版」。 */
export const taskEventLabel = (event: Pick<TaskEvent, 'kind' | 'version'>): string =>
  event.version === null
    ? TASK_EVENT_LABELS[event.kind]
    : `${TASK_EVENT_LABELS[event.kind]} · ${versionLabel(event.version)}`

/** 页签与两个独立视图的名字。 */
export const TASK_SCOPE_LABELS = {
  all: '全部',
  todo: '待处理',
  mine: '我提交的',
  claimed: '我认领的',
  queue: '待认领',
  accepted: '已验收',
  published: '已发布',
  drafts: '草稿箱',
  deliveries: '收到的交付',
} satisfies Record<TaskScope, string>

export const TASK_SORT_LABELS = {
  new: '编号从新到旧',
  old: '编号从旧到新',
  due: '期望交付从近到远',
} satisfies Record<TaskSort, string>

/** 投放平台，常用的在前；不在其中的由下单人自己填。 */
export const TASK_PLATFORMS = [
  'TikTok',
  'Amazon',
  'DTC',
  'Instagram',
  'Facebook',
  'YouTube',
  '抖音',
] as const

/** 目标国家：两位代码 → 中文名，常用的在前；不在其中的由下单人填代码。 */
export const TASK_COUNTRIES: Readonly<Record<string, string>> = {
  US: '美国',
  FR: '法国',
  DE: '德国',
  MX: '墨西哥',
  GB: '英国',
  CA: '加拿大',
  JP: '日本',
  AU: '澳大利亚',
  IT: '意大利',
  ES: '西班牙',
  NL: '荷兰',
  CN: '中国',
  BR: '巴西',
  SG: '新加坡',
  KR: '韩国',
  IN: '印度',
  AE: '阿联酋',
}
