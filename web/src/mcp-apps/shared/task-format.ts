import { TASK_COUNTRIES } from '@/features/tasks/task-labels'
import type { Resolution } from './delivery-actions'

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 期望交付日 `YYYY-MM-DD` 的短写法，如「12/28 周一」；日期本身不涉及时区。 */
export const deadlineLabel = (date: string): string => {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number)
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? ''
  return `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')} ${weekday}`
}

export const countryLabel = (code: string): string => TASK_COUNTRIES[code] ?? code

export const durationLabel = (seconds: number | null): string | null =>
  seconds === null ? null : `${seconds} 秒`

/** 列表行上交付内容的第二行「制作方式 · 时长」，没填时长时只有制作方式。 */
export const briefLine = (task: {
  production_method: string
  duration_seconds: number | null
}): string =>
  [task.production_method, durationLabel(task.duration_seconds)]
    .filter((part) => part !== null)
    .join(' · ')

/** 验收通过或提修改意见成功后的说法。 */
export const RESOLVED_TEXT = {
  accept: '已验收通过',
  changes: '修改意见已提交',
} as const satisfies Record<Resolution, string>

/** 版本的短写法，用在意见标题、跳转入口与验收确认上，如「V2」。 */
export const shortVersion = (version: number): string => `V${version}`

/**
 * 需求单的名称：有交付视频时是那一版的文件名去掉扩展名，否则是正式标题，都没有时是编号。正式标题不在卡片上重新生成。
 */
export const taskNameOf = (fileName: string | null, title: string | null, number: number) =>
  fileName === null ? (title ?? `#${number}`) : fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '')

/** 名称下一行的「#编号 · 品牌 · CT」：多款时品牌、CT 各自去重后用顿号连起，没有的项跳过。 */
export const taskIdLine = (
  number: number,
  products: readonly { brand: string | null; ct: string | null }[],
): string => {
  const distinct = (values: (string | null)[]) =>
    [...new Set(values.filter((value) => value !== null && value !== ''))].join('、')
  const brands = distinct(products.map((product) => product.brand))
  const cts = distinct(products.map((product) => product.ct))
  return [`#${number}`, brands, cts].filter((part) => part !== '').join(' · ')
}

/** 「品牌 · CT」：没有的项跳过。 */
export const brandLine = (product: { brand: string | null; ct: string | null }): string =>
  [product.brand, product.ct].filter((part) => part !== null && part !== '').join(' · ')
