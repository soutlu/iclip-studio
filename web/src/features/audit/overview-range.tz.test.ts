import { describe, expect, it } from 'vitest'
import { businessToday } from '@/shared/lib/date-time'
import { COMPUTER_ZONES, simulateComputerZone } from '@/testing/computer-zone'
import { overviewSearchParams } from './audit.api'
import { fromCalendarDay, toCalendarDay } from './audit-time'
import { periodLabel, tickLabel } from './overview-format'
import { customRange, overviewRangeLabel } from './overview-range'

// UTC+8 已是 12 月 18 日 01:00，洛杉矶还是 17 日 09:00
const NOW = new Date('2026-12-17T17:00:00Z')

describe.each(COMPUTER_ZONES)('电脑时区 $zone 看审计报表', ({ offsetMinutes, zone }) => {
  simulateComputerZone(zone, offsetMinutes)

  it('时间窗按 UTC+8 的日历日取，请求不带时区参数', () => {
    const today = businessToday(NOW)
    expect(Object.fromEntries(overviewSearchParams({ preset: 'today' }, today, NOW))).toEqual({
      since: '2026-12-17T16:00:00.000Z',
      until: '2026-12-17T17:00:00.000Z',
    })
    expect(
      Object.fromEntries(
        overviewSearchParams(
          { first: '2026-12-01', last: '2026-12-07', preset: 'custom' },
          today,
          NOW,
        ),
      ),
    ).toEqual({ since: '2026-11-30T16:00:00.000Z', until: '2026-12-07T16:00:00.000Z' })
    // 业务日还停在 17 日时，时间窗不越过 18 日零点
    expect(
      Object.fromEntries(overviewSearchParams({ preset: 'today' }, '2026-12-17', NOW)),
    ).toEqual({ since: '2026-12-16T16:00:00.000Z', until: '2026-12-17T16:00:00.000Z' })
    expect(overviewRangeLabel({ preset: '7d' }, today)).toBe('12月12日 – 12月18日')
  })

  it('趋势的期首按 UTC+8 标日期与星期', () => {
    const start = new Date('2026-12-13T16:00:00Z')
    const window = { since: start, until: NOW }
    expect(periodLabel(start, 'day', window)).toBe('12月14日 周一')
    expect(tickLabel(start, 'hour', false)).toBe('12/14')
  })

  it('日历上点的日子就是 UTC+8 的那一天', () => {
    const shown = toCalendarDay(NOW)
    expect([shown.getFullYear(), shown.getMonth() + 1, shown.getDate()]).toEqual([2026, 12, 18])
    expect(customRange(fromCalendarDay(shown), fromCalendarDay(shown))).toEqual({
      first: '2026-12-18',
      last: '2026-12-18',
      preset: 'custom',
    })
  })
})
