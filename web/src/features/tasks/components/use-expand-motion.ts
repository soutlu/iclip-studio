import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import { canAnimate, easeOf, rowElementOf } from './task-row-motion'

const OPEN_MS = 540
const CLOSE_MS = 440
const FADE_MS = 260
// 先快后慢、不回弹（临界阻尼），取 41 个点写成 linear()
const MOVE = `linear(${Array.from({ length: 41 }, (_, index) => {
  const t = (index / 40) * 9
  return index === 40 ? '1' : (1 - (1 + t) * Math.exp(-t)).toFixed(4)
}).join(',')})`
// 展开的卡离表头、离列表底边各留这么多
const TOP_GAP = 10
const BOTTOM_GAP = 20
// 面板裁切时上方放开这么多，不切掉上移中的内容
const CLIP_TOP = 160

type Point = { x: number; y: number }

type Ghost = {
  item: HTMLElement
  panel: HTMLElement
  ground: HTMLElement
  height: number
  /** 当时看得见的高度，展开到一半时小于 `height`。 */
  shown: number
}

type Before = {
  taskId: string
  /** 被点那一行当时在窗口里的上沿。 */
  y: number
  tops: ReadonlyMap<string, number>
  ghost: Ghost | null
  /** 被点那一行上一次收起还没放完时，看得见的高度。 */
  shown: number
  pointer: Point | null
  /** 收起后回到这个位置；不给时停在当时的位置。 */
  backTo: number | undefined
}

/** 展开时这一行上移过：鼠标没动又点了一下时，收起并回到 `backTo`。 */
type Spot = Point & { taskId: string; scrollTop: number; backTo: number }

const lineOf = (item: HTMLElement) => item.firstElementChild as HTMLElement
const topOf = (element: Element) => element.getBoundingClientRect().top
const bottomOf = (element: Element) => element.getBoundingClientRect().bottom
const panelOf = (item: HTMLElement) =>
  item.querySelector<HTMLElement>(':scope > [data-part="panel"]')
const groundOf = (item: HTMLElement) =>
  item.querySelector<HTMLElement>(':scope > [data-part="ground"]')
const shownOf = (item: HTMLElement) => {
  const ground = groundOf(item)
  return ground === null ? 0 : Math.max(0, bottomOf(ground) - bottomOf(lineOf(item)))
}
const rowsOf = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>(':scope > [data-task]'),
]
const pathOf = (image: HTMLImageElement | null | undefined) => image?.src.split('?')[0]

/** 面板左边第一张图与行首封面是同一张时，它从封面的位置放大过来；素材排在右边的不算。 */
const growingTileOf = (line: HTMLElement, panel: HTMLElement) => {
  const cover = line.querySelector<HTMLImageElement>('[data-part="cover"] img')
  const image = panel.querySelector<HTMLImageElement>('[data-part="tiles"] img')
  const tile = image?.closest<HTMLElement>('li')
  if (cover === null || tile == null || pathOf(cover) !== pathOf(image)) return null
  const from = cover.getBoundingClientRect()
  const to = tile.getBoundingClientRect()
  if (Math.abs(to.left - from.left) > 160 || to.width === 0) return null
  const dx = from.left + from.width / 2 - to.left - to.width / 2
  const dy = from.top + from.height / 2 - to.top - to.height / 2
  return {
    frames: [
      { transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width})` },
      { transform: 'none' },
    ],
    tile,
  }
}

const clip = (bottom: number) =>
  `inset(-${CLIP_TOP}px 0 ${bottom}px 0 round 0 0 var(--radius-xl) var(--radius-xl))`

const ghostOf = (item: HTMLElement | null): Ghost | null => {
  if (item === null) return null
  const panel = panelOf(item)
  const ground = groundOf(item)
  if (panel === null || ground === null) return null
  const copy = panel.cloneNode(true) as HTMLElement
  copy.removeAttribute('id')
  copy.classList.add('task-ghost')
  copy.setAttribute('aria-hidden', 'true')
  copy.inert = true
  return {
    ground: ground.cloneNode(true) as HTMLElement,
    height: panel.offsetHeight,
    item,
    panel: copy,
    shown: shownOf(item),
  }
}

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
  const runningRef = useRef<{ animations: Animation[]; ghosts: HTMLElement[] }>({
    animations: [],
    ghosts: [],
  })

  const stop = () => {
    for (const animation of runningRef.current.animations) animation.cancel()
    for (const ghost of runningRef.current.ghosts) ghost.remove()
    runningRef.current = { animations: [], ghosts: [] }
  }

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
    beforeRef.current = {
      backTo,
      ghost: ghostOf(list.querySelector<HTMLElement>(':scope > [data-open]')),
      pointer,
      shown: shownOf(item),
      taskId,
      tops: new Map(rowsOf(list).map((row) => [row.dataset['task'] ?? '', topOf(row)])),
      y: topOf(lineOf(item)),
    }
    spotRef.current = null
  }

  const settle = useEffectEvent(() => {
    const before = beforeRef.current
    beforeRef.current = null
    stop()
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
    const running = runningRef.current
    const timing = { duration: panel === null ? CLOSE_MS : OPEN_MS, easing: MOVE }
    const run = (
      element: Element,
      frames: Keyframe[],
      options: KeyframeAnimationOptions = timing,
    ) => {
      const animation = element.animate(frames, options)
      running.animations.push(animation)
      return animation
    }
    for (const row of rowsOf(list)) {
      const was = before.tops.get(row.dataset['task'] ?? '')
      const moved = was === undefined ? 0 : was - topOf(row)
      if (Math.abs(moved) > 0.5) {
        run(row, [{ transform: `translateY(${moved}px)` }, { transform: 'none' }])
      }
    }
    const { ghost } = before
    if (ghost !== null && ghost.item !== opened && list.contains(ghost.item)) {
      ghost.item.append(ghost.panel, ghost.ground)
      running.ghosts.push(ghost.panel, ghost.ground)
      const leaving = { ...timing, fill: 'forwards' } as const
      run(
        ghost.panel,
        [
          { clipPath: clip(ghost.height - ghost.shown), opacity: 1 },
          { clipPath: clip(ghost.height), opacity: 0 },
        ],
        leaving,
      )
      run(
        ghost.ground,
        [
          { bottom: `-${ghost.shown}px`, opacity: 1 },
          { offset: 0.8, opacity: 1 },
          { bottom: '0px', opacity: 0 },
        ],
        leaving,
      ).onfinish = () => {
        ghost.panel.remove()
        ghost.ground.remove()
      }
    }
    const ground = panel === null ? null : groundOf(item)
    if (panel === null || ground === null) return
    const hidden = height - before.shown
    run(panel, [{ clipPath: clip(hidden) }, { clipPath: clip(0) }])
    run(ground, [
      { bottom: `${hidden}px`, opacity: before.shown > 0 ? 1 : 0 },
      { offset: 0.25, opacity: 1 },
      { bottom: '0px', opacity: 1 },
    ])
    const growing = before.shown > 0 ? null : growingTileOf(line, panel)
    if (growing !== null) {
      const { frames, tile } = growing
      tile.dataset['growing'] = ''
      const land = () => delete tile.dataset['growing']
      run(tile, frames).finished.then(land, land)
    }
    const content = panel.firstElementChild
    if (content !== null) {
      run(content, [{ transform: `translateY(-${TOP_GAP}px)` }, { transform: 'none' }])
      run(content, [{ opacity: 0 }, { opacity: 1 }], {
        duration: FADE_MS,
        easing: easeOf(content, '--ease-decel'),
      })
    }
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
