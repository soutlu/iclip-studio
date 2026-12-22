import { describe, expect, it } from 'vitest'
import { COMPUTER_ZONES, simulateComputerZone } from '@/testing/computer-zone'
import {
  businessToday,
  formatDateTime,
  formatFullTime,
  formatLocalClock,
  formatShortTime,
  parseBusinessDate,
  startOfBusinessDay,
} from './date-time'

const MOMENT = '2026-12-17T00:30:00Z'

const SHOWN = {
  'America/Los_Angeles': { clock: '16:30', dateTime: '2026-12-16 16:30', short: '昨天 16:30' },
  'Asia/Shanghai': { clock: '08:30', dateTime: '2026-12-17 08:30', short: '08:30' },
} as const

describe.each(COMPUTER_ZONES)('电脑时区 $zone', ({ offsetMinutes, zone }) => {
  simulateComputerZone(zone, offsetMinutes)

  it('同一时刻按电脑时区显示', () => {
    expect(formatDateTime(MOMENT)).toBe(SHOWN[zone].dateTime)
    expect(formatFullTime(MOMENT)).toBe(`${SHOWN[zone].dateTime}:00`)
    expect(formatLocalClock(new Date(MOMENT))).toBe(SHOWN[zone].clock)
    // 两台电脑的「今天」都是各自的 12 月 17 日中午
    const noon = new Date(2026, 11, 17, 12)
    expect(formatShortTime(MOMENT, noon)).toBe(SHOWN[zone].short)
  })

  it('业务日期按 UTC+8：UTC 15:59:59 还是当天，16:00:00 已是次日', () => {
    expect(businessToday(new Date('2026-12-17T15:59:59Z'))).toBe('2026-12-17')
    expect(businessToday(new Date('2026-12-17T16:00:00Z'))).toBe('2026-12-18')
    expect(businessToday(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01')
    expect(startOfBusinessDay(new Date('2026-12-17T15:59:59Z')).toISOString()).toBe(
      '2026-12-16T16:00:00.000Z',
    )
    expect(parseBusinessDate('2026-12-18')?.toISOString()).toBe('2026-12-17T16:00:00.000Z')
    expect(parseBusinessDate('2026-02-30')).toBeNull()
  })
})
