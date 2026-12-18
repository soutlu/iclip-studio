import { formatLocalClock } from '@/shared/lib/date-time'

const pad = (value: number) => String(value).padStart(2, '0')

/** `12/04 15:20`：交付时间线、处理记录、弹窗上下文行里的时刻，按本机时区。 */
export const momentShortLabel = (iso: string): string => {
  const at = new Date(iso)
  return `${pad(at.getMonth() + 1)}/${pad(at.getDate())} ${formatLocalClock(at)}`
}
