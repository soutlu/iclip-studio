import { formatLocalClock } from '@/shared/lib/date-time'

const pad = (value: number) => String(value).padStart(2, '0')

const DAY_MS = 24 * 60 * 60_000

/** `date`（`YYYY-MM-DD`）之后第 `days` 天，同样的写法。 */
export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10)

/** 从 `today` 到 `date` 还有几天，已过为负。 */
export const daysUntil = (date: string, today: string): number =>
  Math.round((Date.parse(date) - Date.parse(today)) / DAY_MS)

/** `2026-12-31` 写成 `12/31`。 */
export const shortDate = (date: string): string => date.slice(5).replace('-', '/')

/** `12/04 15:20`：交付时间线、处理记录、弹窗上下文行里的时刻，按本机时区。 */
export const momentShortLabel = (iso: string): string => {
  const at = new Date(iso)
  return `${pad(at.getMonth() + 1)}/${pad(at.getDate())} ${formatLocalClock(at)}`
}
