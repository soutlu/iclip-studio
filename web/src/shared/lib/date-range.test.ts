import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  type DateRange,
  dateRangeBounds,
  dateRangeFromSearch,
  dateRangeSearchFields,
  dateRangeToSearch,
  formatLocalDate,
  isDateRangeDayPreset,
  parseLocalDate,
  UNBOUNDED_RANGE,
} from './date-range'

describe('date-range', () => {
  it('预设、本地日期解析/格式化（含闰年/DST/跨年）与边界换算', () => {
    for (const v of ['all', 'custom', '3d', '', 'toString'])
      expect(isDateRangeDayPreset(v)).toBe(false)
    const now = new Date(2026, 8, 12, 20)
    for (const [range, days] of [
      ['7d', 7],
      ['30d', 30],
    ] as const) {
      const b = dateRangeBounds({ range, since: null, until: null }, now)
      expect([b.since?.getTime(), b.until]).toEqual([now.getTime() - days * 86_400_000, null])
    }
    expect(dateRangeBounds({ range: 'custom', since: '2026-09-08', until: '2026-09-12' })).toEqual({
      since: new Date(2026, 8, 8),
      until: new Date(2026, 8, 13),
    })
    for (const [until, next] of [
      ['2026-03-08', '2026-03-09'],
      ['2026-11-01', '2026-11-02'],
      ['2026-12-31', '2027-01-01'],
    ] as const) {
      expect(dateRangeBounds({ range: 'custom', since: until, until }, now).until).toEqual(
        parseLocalDate(next),
      )
    }
    expect(dateRangeBounds(UNBOUNDED_RANGE)).toEqual({ since: null, until: null })
    expect(dateRangeBounds({ range: 'custom', since: '2026-09-08', until: null }).until).toBeNull()

    for (const s of ['2024-02-29', '2026-03-08', '2026-11-01', '0099-12-31']) {
      const d = parseLocalDate(s)
      if (!d) throw new Error(s)
      expect([formatLocalDate(d), d.getHours(), d.getMinutes()]).toEqual([s, 0, 0])
    }
    for (const bad of [
      '2026-02-29',
      '2024-02-30',
      '2026-00-01',
      '2026-1-01',
      '2026-09-12T00:00:00Z',
    ])
      expect(parseLocalDate(bad)).toBeNull()
  })

  it('查询串互转与默认/异常参数兜底', () => {
    const parse = (s: Record<string, unknown>) => z.object(dateRangeSearchFields).parse(s)
    const DEF: DateRange = { range: '30d', since: null, until: null }
    for (const r of ['7d', '30d', 'all', 'custom'] as const) {
      const val: DateRange =
        r === 'custom'
          ? { range: r, since: '2026-09-01', until: '2026-09-10' }
          : { range: r, since: null, until: null }
      expect(
        dateRangeFromSearch(parse(dateRangeToSearch(val, UNBOUNDED_RANGE)), UNBOUNDED_RANGE),
      ).toEqual(val)
    }
    expect(dateRangeToSearch(DEF, DEF)).toEqual({})
    expect(
      dateRangeToSearch({ range: '7d', since: '2026-09-01', until: '2026-09-10' }, UNBOUNDED_RANGE),
    ).toEqual({ range: '7d' })
    for (const q of [
      {},
      { range: 'custom', since: '2026-09-01' },
      { range: '3d', since: '2026/09/01', until: '昨天' },
    ]) {
      expect(dateRangeFromSearch(parse(q), DEF)).toEqual(DEF)
    }
  })
})
