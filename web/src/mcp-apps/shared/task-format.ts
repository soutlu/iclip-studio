import { TASK_COUNTRIES } from '@/features/tasks/task-labels'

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

/** 版本的短写法，用在意见标题、跳转入口与验收确认上，如「V2」。 */
export const shortVersion = (version: number): string => `V${version}`

/**
 * 需求单的名称：有交付视频时是那一版的文件名去掉扩展名，否则是正式标题，都没有时是编号。正式标题不在卡片上重新生成。
 */
export const taskNameOf = (fileName: string | null, title: string | null, number: number) =>
  fileName === null ? (title ?? `#${number}`) : fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '')

/** 「品牌 · CT」：没有的项跳过。 */
export const brandLine = (product: { brand: string | null; ct: string | null }): string =>
  [product.brand, product.ct].filter((part) => part !== null && part !== '').join(' · ')
