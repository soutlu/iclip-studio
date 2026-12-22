import { useEffect, useState } from 'react'
import { formatLocalDate } from './date-range'
import { recencyBucket } from './recency-group'

const pad = (value: number) => String(value).padStart(2, '0')

/** `HH:MM`，按本机时区。 */
export const formatLocalClock = (at: Date): string =>
  `${pad(at.getHours())}:${pad(at.getMinutes())}`

export const formatDateTime = (iso: string): string => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return `${formatLocalDate(at)} ${formatLocalClock(at)}`
}

/** 精确到秒的时间，如 `2026-12-17 08:30:05`，用在悬停提示里。 */
export const formatFullTime = (iso: string): string => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return `${formatLocalDate(at)} ${formatLocalClock(at)}:${pad(at.getSeconds())}`
}

export const formatShortTime = (iso: string, now: Date): string => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const clock = formatLocalClock(at)
  switch (recencyBucket(iso, now)) {
    case 'today':
      return clock
    case 'yesterday':
      return `昨天 ${clock}`
    case 'week':
    case 'earlier':
      return `${at.getMonth() + 1}月${at.getDate()}日`
  }
}

const BUSINESS_OFFSET_MS = 8 * 3_600_000

export type BusinessParts = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0 为周日。 */
  weekday: number
}

/** 时刻在 UTC+8 的年月日、时分与星期，不受本机时区影响。 */
export const businessParts = (at: Date): BusinessParts => {
  const shifted = new Date(at.getTime() + BUSINESS_OFFSET_MS)
  return {
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    month: shifted.getUTCMonth() + 1,
    weekday: shifted.getUTCDay(),
    year: shifted.getUTCFullYear(),
  }
}

/** UTC+8 某天 0 点的时刻；月、日越界时按 `Date.UTC` 的规则进位。 */
export const businessMidnight = (year: number, month: number, day: number): Date =>
  new Date(Date.UTC(year, month - 1, day) - BUSINESS_OFFSET_MS)

export const startOfBusinessDay = (at: Date): Date => {
  const { year, month, day } = businessParts(at)
  return businessMidnight(year, month, day)
}

/** 时刻在 UTC+8 的日期，`YYYY-MM-DD`。 */
export const formatBusinessDate = (at: Date): string => {
  const { year, month, day } = businessParts(at)
  return [String(year).padStart(4, '0'), pad(month), pad(day)].join('-')
}

/** `YYYY-MM-DD` 那天在 UTC+8 的 0 点；格式不对或日期不存在时为 null。 */
export const parseBusinessDate = (text: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (match === null) return null
  const at = businessMidnight(Number(match[1]), Number(match[2]), Number(match[3]))
  return formatBusinessDate(at) === text ? at : null
}

/** UTC+8 的今天，`YYYY-MM-DD`：需求单标题日期、期望交付日与逾期都按它，与后端一致。 */
export const businessToday = (now: Date = new Date()): string => formatBusinessDate(now)

/**
 * 组件里用的 UTC+8 今天，`YYYY-MM-DD`：到下一个 UTC+8 零点时更新，页面切回前台时重新校准。
 * 定时器在电脑休眠时会延后，所以每次触发都按当下时刻重新排到下个零点。
 */
export function useBusinessToday(): string {
  const [today, setToday] = useState(() => businessToday())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (now: Date) => {
      const { year, month, day } = businessParts(now)
      timer = setTimeout(sync, businessMidnight(year, month, day + 1).getTime() - now.getTime())
    }
    const sync = () => {
      clearTimeout(timer)
      const now = new Date()
      setToday(businessToday(now))
      arm(now)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync()
    }
    arm(new Date())
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  return today
}
