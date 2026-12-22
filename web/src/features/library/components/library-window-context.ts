import { createContext, use, type RefObject } from 'react'
import type { WindowEntrance } from './library-window-motion'

type WindowContextValue = {
  cardId: string
  close: () => void
  entranceRef: RefObject<WindowEntrance>
}

export const WindowContext = createContext<WindowContextValue | null>(null)

export const useWindowContext = (): WindowContextValue => {
  const value = use(WindowContext)
  if (value === null) throw new Error('详情的内容必须放在 LibraryWindow 里')
  return value
}

/** 关掉所在的详情窗口，先放完关闭动画。 */
export const useCloseWindow = (): (() => void) => useWindowContext().close
