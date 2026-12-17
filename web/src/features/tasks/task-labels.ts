import type { Task, TaskScope, TaskSort } from './tasks.api'

export const TASK_STATUS_LABELS = {
  draft: '草稿',
  submitted: '待认领',
  producing: '进行中',
  delivered: '已交付',
  withdrawn: '已撤回',
} satisfies Record<Task['status'], string>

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

/** 处理记录里每种动态的说法。 */
export const TASK_EVENT_LABELS = {
  saved: '保存草稿',
  submitted: '提交需求',
  claimed: '认领需求',
  delivered: '完成交付',
  withdrawn: '需求已撤回',
} satisfies Record<Task['events'][number]['kind'], string>

/** 详情的三个页签；「关联对话」只在有制作人时出现。 */
export const TASK_DETAIL_TAB_LABELS = {
  progress: '处理进度',
  info: '需求信息',
  conversations: '关联对话',
} as const

export type TaskDetailTab = keyof typeof TASK_DETAIL_TAB_LABELS

/** 页签与两个独立视图的名字。 */
export const TASK_SCOPE_LABELS = {
  all: '全部',
  mine: '我提交的',
  claimed: '我认领的',
  queue: '待认领',
  drafts: '草稿箱',
  deliveries: '我的交付物',
} satisfies Record<TaskScope, string>

export const TASK_SORT_LABELS = {
  new: '编号从新到旧',
  old: '编号从旧到新',
  due: '期望交付从近到远',
} satisfies Record<TaskSort, string>

/** 常用投放平台；不在其中的由下单人自己填。 */
export const TASK_PLATFORMS = [
  'TikTok',
  'Amazon',
  'Instagram',
  'Facebook',
  'YouTube',
  '官网',
  '抖音',
] as const

/** 常用目标国家：两位代码 → 中文名；不在其中的由下单人填代码。 */
export const TASK_COUNTRIES: Readonly<Record<string, string>> = {
  US: '美国',
  GB: '英国',
  DE: '德国',
  CA: '加拿大',
  FR: '法国',
  JP: '日本',
  AU: '澳大利亚',
  IT: '意大利',
  ES: '西班牙',
  MX: '墨西哥',
  NL: '荷兰',
  CN: '中国',
  BR: '巴西',
  SG: '新加坡',
  KR: '韩国',
  IN: '印度',
  AE: '阿联酋',
}
