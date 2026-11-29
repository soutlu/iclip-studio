import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'cue.appearance'
const stubSystem = (dark: boolean) => {
  const fns = new Set<() => void>()
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    addEventListener: (_: string, fn: () => void) => fns.add(fn),
    get matches() {
      return dark
    },
  } as unknown as MediaQueryList)
  return (next: boolean) => {
    dark = next
    for (const fn of fns) fn()
  }
}
const loadTheme = () => {
  vi.resetModules()
  return import('./theme')
}
const isDark = () => document.documentElement.classList.contains('dark')

describe('theme', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => {
    vi.restoreAllMocks()
    document.documentElement.classList.remove('dark')
    window.localStorage.clear()
  })

  it('跟随系统、手动覆盖持久保存、启动恢复与未知值/存储异常兜底', async () => {
    const setSystem = stubSystem(false)
    const t1 = await loadTheme()
    t1.initTheme()
    expect(isDark()).toBe(false)
    setSystem(true)
    expect(isDark()).toBe(true)

    t1.setThemePreference('light')
    expect([isDark(), window.localStorage.getItem(KEY)]).toEqual([false, 'light'])
    setSystem(true)
    expect(isDark()).toBe(false)

    stubSystem(true)
    window.localStorage.setItem(KEY, 'light')
    ;(await loadTheme()).initTheme()
    expect(isDark()).toBe(false)
    window.localStorage.setItem(KEY, 'sepia')
    ;(await loadTheme()).initTheme()
    expect(isDark()).toBe(true)

    stubSystem(false)
    const deny = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(deny)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(deny)
    const t2 = await loadTheme()
    t2.initTheme()
    t2.setThemePreference('dark')
    expect(isDark()).toBe(true)
  })
})
