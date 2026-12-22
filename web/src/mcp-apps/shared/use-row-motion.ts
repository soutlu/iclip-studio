import { useLayoutEffect, useRef, type RefObject } from 'react'
import {
  ghostOf,
  playRowChange,
  rowTopsOf,
  shownOf,
  type RowGhost,
} from '@/features/tasks/components/row-motion-play'
import { canAnimate } from '@/features/tasks/components/task-row-motion'

type Before = {
  height: number
  tops: ReadonlyMap<string, number>
  ghosts: readonly RowGhost[]
  open: ReadonlySet<HTMLElement>
  shown: ReadonlyMap<HTMLElement, number>
}

const itemsOf = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>(':scope > [data-task]'),
]
const isOpen = (item: HTMLElement) => item.dataset['open'] !== undefined

/**
 * 卡片列表里展开、收起一行时的动画。卡片随内容定高、自己不滚动，所以列表的高也一起平滑变化。改变展开的行之前先调
 * 返回的函数记下各行位置，`openKey` 变了就放动画。
 */
export function useRowMotion(listRef: RefObject<HTMLUListElement | null>, openKey: string) {
  const beforeRef = useRef<Before | null>(null)
  const stopRef = useRef<() => void>(() => undefined)

  useLayoutEffect(() => {
    const before = beforeRef.current
    const list = listRef.current
    beforeRef.current = null
    stopRef.current()
    if (before === null || list === null || !canAnimate()) return
    stopRef.current = playRowChange({
      fromHeight: before.height,
      ghosts: before.ghosts.filter(({ item }) => list.contains(item) && !isOpen(item)),
      list,
      opened: itemsOf(list)
        .filter((item) => isOpen(item) && !before.open.has(item))
        .map((item) => ({ item, shown: before.shown.get(item) ?? 0 })),
      tops: before.tops,
    })
  }, [listRef, openKey])

  return () => {
    const list = listRef.current
    if (list === null) return
    const items = itemsOf(list)
    beforeRef.current = {
      ghosts: items.flatMap((item) => (isOpen(item) ? (ghostOf(item) ?? []) : [])),
      height: list.offsetHeight,
      open: new Set(items.filter(isOpen)),
      shown: new Map(items.map((item) => [item, shownOf(item)])),
      tops: rowTopsOf(list),
    }
  }
}
