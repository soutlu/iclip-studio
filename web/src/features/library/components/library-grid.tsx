import { useVirtualizer } from '@tanstack/react-virtual'
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { prefersReducedMotion } from '@/shared/lib/reduced-motion'
import { columnCountFor, columnGapFor } from '../library-layout'
import { useThumbSize } from '../library-thumb-size'

const ROW_GAP = 28

const INITIAL_RECT = { height: 900, width: 1200 }

type LibraryGridProps<T> = {
  items: readonly T[]
  keyOf: (item: T) => string
  estimateHeight: (item: T, columnWidth: number) => number
  renderItem: (item: T, columnWidth: number) => ReactNode
  getScrollElement: () => HTMLElement | null
}

export function LibraryGrid<T>({
  items,
  keyOf,
  estimateHeight,
  renderItem,
  getScrollElement,
}: LibraryGridProps<T>) {
  const [thumbSize] = useThumbSize()
  const containerRef = useRef<HTMLDivElement>(null)
  const [{ width, offsetTop }, observeContainer] = useContainerBox(getScrollElement)
  const lanes = columnCountFor(width, thumbSize)
  const gap = columnGapFor(width)
  const columnWidth = width > 0 ? (width - gap * (lanes - 1)) / lanes : 0

  // eslint-disable-next-line react-hooks/incompatible-library -- 虚拟列表的方法随滚动变化，编译器跳过这个组件正是需要的
  const virtualizer = useVirtualizer({
    count: items.length,
    estimateSize: (index) => {
      const item = items[index]
      return item === undefined ? 0 : estimateHeight(item, columnWidth)
    },
    gap: ROW_GAP,
    getItemKey: (index) => {
      const item = items[index]
      return item === undefined ? index : keyOf(item)
    },
    getScrollElement,
    initialRect: INITIAL_RECT,
    lanes,
    overscan: 6,
    scrollMargin: offsetTop,
  })

  useLayoutEffect(() => {
    virtualizer.measure()
  }, [virtualizer, lanes, columnWidth])

  const order = useMemo(() => items.map(keyOf).join(), [items, keyOf])
  const cells = virtualizer.getVirtualItems().flatMap((row) => {
    const item = items[row.index]
    if (item === undefined) return []
    const box: Box = {
      left: row.lane * (columnWidth + gap),
      top: row.start - virtualizer.options.scrollMargin,
      width: columnWidth,
    }
    return [{ box, item, row }]
  })
  useGlide(
    containerRef,
    new Map(cells.map(({ box, row }) => [String(row.key), box])),
    // 还没量到宽度时排的位置不算数，不从那里滑过来
    width > 0 ? `${lanes}|${order}` : null,
  )

  return (
    <div
      className="relative w-full"
      ref={(node) => {
        containerRef.current = node
        return observeContainer(node)
      }}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {cells.map(({ box, item, row }) => (
        <div
          className="absolute top-0"
          data-cell={row.key}
          data-index={row.index}
          key={row.key}
          ref={virtualizer.measureElement}
          style={{
            left: box.left,
            transform: `translateY(${box.top}px)`,
            width: box.width,
          }}
        >
          {renderItem(item, columnWidth)}
        </div>
      ))}
    </div>
  )
}

type Box = { left: number; top: number; width: number }

/** 列数变了、条目增减或换序时，屏上的卡片从原位滑到新位置，新来的淡入；滚动和量高带来的位移不做动画。 */
function useGlide(
  containerRef: RefObject<HTMLElement | null>,
  boxes: ReadonlyMap<string, Box>,
  arrangement: string | null,
) {
  const lastRef = useRef({ arrangement, boxes })

  useLayoutEffect(() => {
    const before = lastRef.current
    lastRef.current = { arrangement, boxes }
    if (before.arrangement === null || before.arrangement === arrangement) return
    if (before.boxes.size === 0) return
    // 换列数会接着触发一次重新量高，同一帧里还会再排一遍；等排完再取终点
    queueMicrotask(() => {
      const container = containerRef.current
      if (container !== null && !prefersReducedMotion())
        glide(container, before.boxes, lastRef.current.boxes)
    })
  })
}

function glide(
  container: HTMLElement,
  before: ReadonlyMap<string, Box>,
  after: ReadonlyMap<string, Box>,
) {
  const style = getComputedStyle(container)
  const timing = {
    duration: Number.parseFloat(style.getPropertyValue('--dur-l')) || 0,
    easing: style.getPropertyValue('--ease').trim() || 'ease',
  }
  for (const cell of container.children) {
    const card = cell.firstElementChild
    const key = cell.getAttribute('data-cell') ?? ''
    const to = after.get(key)
    if (card === null || to === undefined) continue
    const from = before.get(key)
    if (from === undefined) {
      card.animate([{ opacity: 0 }, { opacity: 1 }], timing)
      continue
    }
    const [x, y, scale] = [from.left - to.left, from.top - to.top, from.width / to.width]
    if (Math.abs(x) + Math.abs(y) + Math.abs(from.width - to.width) < 1) continue
    card.animate(
      [
        { transform: `translate(${x}px, ${y}px) scale(${scale})`, transformOrigin: '0 0' },
        { transform: 'none', transformOrigin: '0 0' },
      ],
      timing,
    )
  }
}

function useContainerBox(getScrollElement: () => HTMLElement | null) {
  const [box, setBox] = useState({ offsetTop: 0, width: 0 })

  const observeContainer = useCallback(
    (container: HTMLDivElement | null) => {
      if (container === null) return
      const measure = () => {
        const scroller = getScrollElement()
        const top = container.getBoundingClientRect().top
        const offsetTop =
          scroller === null ? 0 : top - scroller.getBoundingClientRect().top + scroller.scrollTop
        const width = container.clientWidth
        setBox((old) =>
          old.width === width && old.offsetTop === offsetTop ? old : { offsetTop, width },
        )
      }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(container)
      return () => observer.disconnect()
    },
    [getScrollElement],
  )

  return [box, observeContainer] as const
}

const SKELETONS = [
  { id: 'a', ratio: '9 / 16' },
  { id: 'b', ratio: '3 / 4' },
  { id: 'c', ratio: '9 / 16' },
  { id: 'd', ratio: '16 / 9' },
  { id: 'e', ratio: '9 / 16' },
  { id: 'f', ratio: '4 / 5' },
  { id: 'g', ratio: '9 / 16' },
  { id: 'h', ratio: '3 / 4' },
] as const

export function LibraryGridSkeleton({ label }: { label: string }) {
  return (
    <div className="library-skeleton-grid" role="status">
      <span className="sr-only">{label}</span>
      {SKELETONS.map(({ id, ratio }) => (
        <div
          aria-hidden="true"
          className="mb-7 flex break-inside-avoid flex-col gap-2 motion-safe:animate-pulse"
          key={id}
        >
          <div className="rounded-sm bg-surface-container-low" style={{ aspectRatio: ratio }} />
          <div className="h-3 w-4/5 rounded-xs bg-surface-container-low" />
          <div className="h-3 w-1/2 rounded-xs bg-surface-container-low" />
        </div>
      ))}
    </div>
  )
}
