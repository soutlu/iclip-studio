import { useState, type DragEvent, type HTMLAttributes, type KeyboardEvent } from 'react'

type Moving = { id: string; order: readonly string[] }

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index])

const placedAt = (order: readonly string[], id: string, target: string, after: boolean) => {
  const rest = order.filter((each) => each !== id)
  const at = rest.indexOf(target) + (after ? 1 : 0)
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/**
 * 一组格子的排序：直接拖动，或聚焦后按 Alt + 左右方向键。拖动途中先按 `order` 显示，放手后才调 `onReorder`；
 * `onReorder` 为 null 时不能排。
 */
export function useTileSorting(
  ids: readonly string[],
  onReorder: ((ids: readonly string[]) => void) | null,
) {
  const [moving, setMoving] = useState<Moving | null>(null)
  const tileProps = (id: string): HTMLAttributes<HTMLLIElement> => {
    if (onReorder === null) return {}
    return {
      draggable: true,
      onDragEnd: () => {
        if (moving !== null && !sameOrder(moving.order, ids)) onReorder(moving.order)
        setMoving(null)
      },
      onDragOver: (event: DragEvent) => {
        if (moving === null) return
        event.preventDefault()
        if (moving.id === id) return
        const { left, width } = event.currentTarget.getBoundingClientRect()
        const order = placedAt(moving.order, moving.id, id, event.clientX > left + width / 2)
        if (!sameOrder(order, moving.order)) setMoving({ ...moving, order })
      },
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.effectAllowed = 'move'
        // Firefox 没有数据就不开始拖
        event.dataTransfer.setData('text/plain', '')
        setMoving({ id, order: ids })
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        const after = event.key === 'ArrowRight'
        const target = ids[ids.indexOf(id) + (after ? 1 : -1)]
        if (target !== undefined) onReorder(placedAt(ids, id, target, after))
      },
    }
  }
  return { lifted: moving?.id ?? null, order: moving?.order ?? ids, tileProps }
}
