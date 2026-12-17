import { formatLocalDate } from '@/shared/lib/date-range'

// 时间戳按本机时区取日期；期望交付日本身就是 `YYYY-MM-DD`
const partsOf = (value: string) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : formatLocalDate(new Date(value))
  const [year = '', month = '', date = ''] = day.split('-')
  return { date, month, year }
}

/** `12 月 4 日`：详情里的提交日、处理记录、期望交付。 */
export const monthDayLabel = (value: string): string => {
  const { date, month } = partsOf(value)
  return `${Number(month)} 月 ${Number(date)} 日`
}

/** `12/04`：三步进度下的日期。 */
export const shortDateLabel = (value: string): string => {
  const { date, month } = partsOf(value)
  return `${month}/${date}`
}
