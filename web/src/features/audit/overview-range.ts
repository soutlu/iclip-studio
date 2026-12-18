import { z } from 'zod'
import { businessParts, formatBusinessDate, parseBusinessDate } from '@/shared/lib/date-time'
import { addDays, startOfBusinessMonth } from './audit-time'

export const OVERVIEW_PRESETS = [
  'today',
  'yesterday',
  '7d',
  '30d',
  'month',
  'lastMonth',
  '90d',
] as const

export type OverviewPreset = (typeof OVERVIEW_PRESETS)[number]

export type OverviewRange =
  { preset: OverviewPreset } | { preset: 'custom'; first: string; last: string }

export const DEFAULT_OVERVIEW_RANGE: OverviewRange = { preset: '30d' }

export const PRESET_LABELS: Record<OverviewPreset, string> = {
  today: '今天',
  yesterday: '昨天',
  '7d': '近 7 天',
  '30d': '近 30 天',
  month: '本月',
  lastMonth: '上月',
  '90d': '近 90 天',
}

export const QUICK_PRESETS: readonly { preset: OverviewPreset; label: string }[] = [
  { preset: 'today', label: '今天' },
  { preset: '7d', label: '7 天' },
  { preset: '30d', label: '30 天' },
  { preset: '90d', label: '90 天' },
]

const LAST_DAYS = { '7d': 7, '30d': 30, '90d': 90 } as const

/** 截到今天的预设：时间窗的 `until` 取请求时的此刻。 */
const UP_TO_NOW: ReadonlySet<OverviewRange['preset']> = new Set([
  'today',
  '7d',
  '30d',
  '90d',
  'month',
])

/** `today`（UTC+8 的今天，`YYYY-MM-DD`）0 点的时刻。 */
export const startOfToday = (today: string): Date => {
  const start = parseBusinessDate(today)
  if (start === null) throw new Error(`业务日期格式不对：${today}`)
  return start
}

/** 范围的首尾两天（UTC+8 0 点），只由 `range` 与业务日 `today` 决定。 */
export function overviewDays(range: OverviewRange, today: string): { first: Date; last: Date } {
  const day = startOfToday(today)
  switch (range.preset) {
    case 'today':
      return { first: day, last: day }
    case 'yesterday': {
      const yesterday = addDays(day, -1)
      return { first: yesterday, last: yesterday }
    }
    case '7d':
    case '30d':
    case '90d':
      return { first: addDays(day, 1 - LAST_DAYS[range.preset]), last: day }
    case 'month':
      return { first: startOfBusinessMonth(day), last: day }
    case 'lastMonth':
      return { first: startOfBusinessMonth(day, -1), last: addDays(startOfBusinessMonth(day), -1) }
    case 'custom':
      return {
        first: parseBusinessDate(range.first) ?? day,
        last: parseBusinessDate(range.last) ?? day,
      }
  }
}

/**
 * 请求的时间窗：日界按业务日 `today`，截到今天的预设 `until` 取 `now`。
 * `now` 已过 `today` 的次日零点时（业务日还没跟上），`until` 停在那个零点，不混进次日的数据。
 */
export function overviewWindow(
  range: OverviewRange,
  today: string,
  now: Date,
): { since: Date; until: Date } {
  const { first, last } = overviewDays(range, today)
  const end = addDays(last, 1)
  return { since: first, until: UP_TO_NOW.has(range.preset) && now < end ? now : end }
}

const monthDay = (at: Date, withYear: boolean) => {
  const { year, month, day } = businessParts(at)
  return `${withYear ? `${year}年` : ''}${month}月${day}日`
}

export function overviewRangeLabel(range: OverviewRange, today: string): string {
  const { first, last } = overviewDays(range, today)
  const thisYear = businessParts(startOfToday(today)).year
  const withYear = businessParts(first).year !== thisYear || businessParts(last).year !== thisYear
  if (first.getTime() === last.getTime()) return monthDay(first, withYear)
  return `${monthDay(first, withYear)} – ${monthDay(last, withYear)}`
}

export function customRange(a: Date, b: Date): OverviewRange {
  const [first, last] = a.getTime() <= b.getTime() ? [a, b] : [b, a]
  return { preset: 'custom', first: formatBusinessDate(first), last: formatBusinessDate(last) }
}

const dateField = z
  .string()
  .refine((value) => parseBusinessDate(value) !== null)
  .optional()
  .catch(undefined)

export const overviewRangeSearchFields = {
  period: z
    .enum([...OVERVIEW_PRESETS, 'custom'])
    .optional()
    .catch(undefined),
  from: dateField,
  to: dateField,
}

export type OverviewRangeSearch = {
  period?: OverviewPreset | 'custom' | undefined
  from?: string | undefined
  to?: string | undefined
}

export function overviewRangeFromSearch(search: OverviewRangeSearch): OverviewRange {
  if (search.period === 'custom') {
    const { from, to } = search
    if (from === undefined || to === undefined || from > to) return DEFAULT_OVERVIEW_RANGE
    return { preset: 'custom', first: from, last: to }
  }
  return search.period === undefined ? DEFAULT_OVERVIEW_RANGE : { preset: search.period }
}

export function overviewRangeToSearch(range: OverviewRange): OverviewRangeSearch {
  if (range.preset === 'custom') return { period: 'custom', from: range.first, to: range.last }
  return { period: range.preset === DEFAULT_OVERVIEW_RANGE.preset ? undefined : range.preset }
}
