import { afterEach, beforeEach, expect, vi } from 'vitest'

/** 模拟的两台电脑：UTC+8 与 UTC-8（取 12 月，洛杉矶不在夏令时）。 */
export const COMPUTER_ZONES = [
  { zone: 'Asia/Shanghai', offsetMinutes: -480 },
  { zone: 'America/Los_Angeles', offsetMinutes: 480 },
] as const

/**
 * 当前 describe 里的用例都在 `zone` 这台电脑上跑，并先确认时区确实切过去了。
 * 只能用在 `*.tz.test.ts(x)` 里：只有那组用例跑在 forks 池，改 `TZ` 才生效。
 */
export const simulateComputerZone = (zone: string, offsetMinutes: number) => {
  beforeEach(() => {
    vi.stubEnv('TZ', zone)
    expect(new Date('2026-12-17T00:00:00Z').getTimezoneOffset()).toBe(offsetMinutes)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
}
