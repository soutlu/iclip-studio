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

/** 「品牌 · CT」：没有的项跳过。 */
export const brandLine = (product: { brand: string | null; ct: string | null }): string =>
  [product.brand, product.ct].filter((part) => part !== null && part !== '').join(' · ')
