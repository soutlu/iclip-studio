import { describe, expect, it } from 'vitest'
import { formatClock, formatDuration, formatElapsed, formatPreciseClock } from './duration'

describe('时长与时刻的写法', () => {
  it.each([
    [0, '0:00'],
    [12.6, '0:12'],
    [64, '1:04'],
    [3723, '1:02:03'],
    [-1, '0:00'],
    [Number.NaN, '0:00'],
    [Infinity, '0:00'],
  ])('放到 %s 秒：%s', (seconds, shown) => {
    expect(formatClock(seconds)).toBe(shown)
  })

  it.each([
    [0, '0:00'],
    [0.4, '0:01'],
    [12.6, '0:12'],
    [Number.NaN, '0:00'],
  ])('时长 %s 秒：%s', (seconds, shown) => {
    expect(formatDuration(seconds)).toBe(shown)
  })

  it.each([
    [0, '00:00.00'],
    [1.5, '00:01.50'],
    [59.999, '01:00.00'],
    [600, '10:00.00'],
  ])('精确到百分之一秒的 %s 秒：%s', (seconds, shown) => {
    expect(formatPreciseClock(seconds)).toBe(shown)
  })

  it.each([
    [999, null],
    [1000, '1 秒'],
    [59_600, '1 分'],
    [185_000, '3 分 5 秒'],
    [3_600_000, '1 小时'],
    [3_900_000, '1 小时 5 分'],
  ])('耗时 %s 毫秒：%s', (ms, shown) => {
    expect(formatElapsed(ms)).toBe(shown)
  })
})
