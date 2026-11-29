import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DateRange } from '@/shared/lib/date-range'
import { renderWithProviders } from '@/testing/render'
import { DateRangePicker } from './date-range-picker'

const ALL: DateRange = { range: 'all', since: null, until: null }
const CUSTOM: DateRange = { range: 'custom', since: '2026-09-08', until: '2026-09-12' }
const renderPicker = async (value: DateRange = ALL) => {
  const applied: DateRange[] = []
  const view = await renderWithProviders(
    <DateRangePicker onChange={(n) => applied.push(n)} value={value} />,
  )
  return { ...view, applied, user: userEvent.setup() }
}
const btn = (name: string) => screen.getByRole('button', { name })
const radio = (name: string) => screen.getByRole('radio', { name })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 8, 12, 12))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('DateRangePicker', () => {
  it('自定义跨月/逆序/同日选满生效；快捷范围切换、取消草稿与再点已生效项清空', async () => {
    const v1 = await renderPicker()
    await v1.user.click(radio('自定义'))
    await v1.user.click(btn('2026年9月30日'))
    expect(v1.applied).toEqual([])
    await v1.user.click(btn('下个月'))
    await v1.user.click(btn('2026年10月2日'))
    await v1.user.click(btn('上个月'))
    for (const d of ['2026年9月12日', '2026年9月8日', '2026年9月8日', '2026年9月8日'])
      await v1.user.click(btn(d))
    expect(v1.applied).toEqual([
      { range: 'custom', since: '2026-09-30', until: '2026-10-02' },
      CUSTOM,
      { range: 'custom', since: '2026-09-08', until: '2026-09-08' },
    ])
    v1.unmount()

    const c2 = await renderPicker({ range: '7d', since: null, until: null })
    expect(radio('近 7 天')).toBeChecked()
    await c2.user.click(btn('2026年9月8日'))
    expect(radio('自定义')).toBeChecked()
    await c2.user.click(radio('自定义'))
    expect(c2.applied).toEqual([])
    expect(radio('近 7 天')).toBeChecked()
    await c2.user.click(radio('近 7 天'))
    expect(c2.applied).toEqual([ALL])
  })

  it('键盘跨月/跨闰年/周首尾选区、翻月后 Tab 聚焦与宽屏双月布局', async () => {
    vi.setSystemTime(new Date(2024, 0, 31, 12))
    const v1 = await renderPicker()
    await v1.user.click(radio('自定义'))
    expect(btn('2024年1月31日')).toHaveFocus()
    await v1.user.keyboard(
      '{PageDown}{ArrowRight}{ArrowLeft}{Shift>}{PageDown}{/Shift}{Home}{End}{Enter}',
    )
    expect(btn('2025年3月2日')).toHaveFocus()
    await v1.user.keyboard('{ArrowDown} ')
    expect(v1.applied).toEqual([{ range: 'custom', since: '2025-03-02', until: '2025-03-09' }])
    await v1.user.click(btn('下个月'))
    await v1.user.tab()
    expect(btn('2025年4月1日')).toHaveFocus()
    v1.unmount()

    vi.stubGlobal('matchMedia', (media: string) => ({
      addEventListener: () => {},
      matches: true,
      media,
      removeEventListener: () => {},
    }))
    vi.setSystemTime(new Date(2026, 8, 12, 12))
    await renderPicker()
    expect(screen.getByRole('grid', { name: '2026 年 9 月' })).toBeInTheDocument()
    expect(screen.getByRole('grid', { name: '2026 年 10 月' })).toBeInTheDocument()
  })
})
