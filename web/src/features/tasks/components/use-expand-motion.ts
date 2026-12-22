import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import {
  bottomOf,
  ghostOf,
  lineOf,
  panelOf,
  playRowChange,
  rowTopsOf,
  shownOf,
  topOf,
  type RowGhost,
} from './row-motion-play'
import { canAnimate, rowElementOf } from './task-row-motion'

// 展开的卡离表头、离列表底边各留这么多
const TOP_GAP = 10
const BOTTOM_GAP = 20

type Point = { x: number; y: number }

type Before = {
  taskId: string
  /** 被点那一行当时在窗口里的上沿。 */
  y: number
  tops: ReadonlyMap<string, number>
  ghost: RowGhost | null
  /** 被点那一行上一次收起还没放完时，看得见的高度。 */
  shown: number
  pointer: Point | null
  /** 收起后回到这个位置；不给时停在当时的位置。 */
  backTo: number | undefined
}

/** 展开时这一行上移过：鼠标没动又点了一下时，收起并回到 `backTo`。 */
type Spot = Point & { taskId: string; scrollTop: number; backTo: number }

type ExpandMotionOptions = {
  expandedId: string | null
  /** 展开的那张在不在列表里；带着地址进来时它要等列表读回来才出现。 */
  mounted: boolean
  getScrollElement: () => HTMLElement | null
  listRef: RefObject<HTMLUListElement | null>
  /** 展开或收起一行；只在「鼠标没动又点了一下」时由这里调。 */
  onToggle: (taskId: string) => void
}

/**
 * 展开与收起一行时的位置和动画。改变展开的那张之前先调 `capture` 记下各行位置，换完之后被点的那一行停在原处，
 * 鼠标始终在它上面；面板在下方放不下时整张卡上移，仍留在表头下面。位置靠滚动列表得到，列表底部不够滚时在表格
 * 末尾临时补一段空白，往回滚时收掉。没有先调 `capture` 的变化（地址、前进后退）只把展开的那张带进视野。
 */
export function useExpandMotion({
  expandedId,
  getScrollElement,
  listRef,
  mounted,
  onToggle,
}: ExpandMotionOptions) {
  const headRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLDivElement>(null)
  const beforeRef = useRef<Before | null>(null)
  const spotRef = useRef<Spot | null>(null)
  const tailRef = useRef(0)
  const stopRef = useRef<() => void>(() => undefined)

  const setTail = (height: number) => {
    tailRef.current = height
    tableRef.current?.style.setProperty('padding-bottom', height > 0 ? `${height}px` : '')
  }
  // 补的空白里，当前滚动位置用得上的那部分
  const neededTail = (host: HTMLElement) =>
    Math.max(
      0,
      Math.ceil(tailRef.current - (host.scrollHeight - host.clientHeight - host.scrollTop)),
    )

  const capture = (taskId: string, pointer: Point | null = null, backTo?: number) => {
    const list = listRef.current
    const item = rowElementOf(list, taskId)
    if (list === null || item === null) return
    const open = list.querySelector<HTMLElement>(':scope > [data-open]')
    beforeRef.current = {
      backTo,
      ghost: open === null ? null : ghostOf(open),
      pointer,
      shown: shownOf(item),
      taskId,
      tops: rowTopsOf(list),
      y: topOf(lineOf(item)),
    }
    spotRef.current = null
  }

  const settle = useEffectEvent(() => {
    const before = beforeRef.current
    beforeRef.current = null
    stopRef.current()
    const host = getScrollElement()
    const list = listRef.current
    if (host === null || list === null) return
    const opened = expandedId === null ? null : rowElementOf(list, expandedId)
    const item = before === null ? null : rowElementOf(list, before.taskId)
    if (before === null || item === null) {
      opened?.scrollIntoView({ block: 'nearest' })
      return
    }
    const line = lineOf(item)
    const panel = opened === item ? panelOf(item) : null
    const height = panel?.offsetHeight ?? 0
    let y = before.backTo ?? before.y
    if (panel !== null) {
      const head = headRef.current
      const ceiling = Math.max(topOf(host), head === null ? 0 : bottomOf(head)) + TOP_GAP
      const card = line.offsetHeight + height
      y = Math.max(ceiling, Math.min(before.y, bottomOf(host) - BOTTOM_GAP - card))
      // 面板太短、上移后鼠标落在卡外时少移一点
      const beyond = (before.pointer?.y ?? 0) + TOP_GAP - (y + card)
      if (beyond > 0) y = Math.min(before.y, y + beyond)
    }
    setTail(tailRef.current + host.clientHeight)
    host.scrollTop += topOf(line) - y
    setTail(neededTail(host))
    if (panel !== null && before.pointer !== null && y !== before.y) {
      spotRef.current = {
        ...before.pointer,
        backTo: before.y,
        scrollTop: host.scrollTop,
        taskId: before.taskId,
      }
    }

    if (!canAnimate()) return
    const { ghost } = before
    stopRef.current = playRowChange({
      ghosts: ghost !== null && ghost.item !== opened && list.contains(ghost.item) ? [ghost] : [],
      list,
      opened: panel === null ? [] : [{ item, shown: before.shown }],
      tops: before.tops,
    })
  })
  useLayoutEffect(() => settle(), [expandedId, mounted])

  const onScroll = useEffectEvent((host: HTMLElement) => {
    headRef.current?.toggleAttribute('data-stuck', host.scrollTop > 2)
    if (tailRef.current > 0 && neededTail(host) < tailRef.current) setTail(neededTail(host))
  })
  useEffect(() => {
    const host = getScrollElement()
    if (host === null) return
    const listener = () => onScroll(host)
    host.addEventListener('scroll', listener, { passive: true })
    return () => host.removeEventListener('scroll', listener)
  }, [getScrollElement])

  const onClickCapture = (event: ReactMouseEvent) => {
    const spot = spotRef.current
    if (
      spot === null ||
      event.detail === 0 ||
      // 面板里打开的弹窗挂在别处，点它不算
      !event.currentTarget.contains(event.target as Node) ||
      spot.taskId !== expandedId ||
      Math.hypot(event.clientX - spot.x, event.clientY - spot.y) > 3 ||
      Math.abs((getScrollElement()?.scrollTop ?? 0) - spot.scrollTop) > 1
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    capture(spot.taskId, null, spot.backTo)
    onToggle(spot.taskId)
  }

  return { capture, headRef, onClickCapture, tableRef }
}
