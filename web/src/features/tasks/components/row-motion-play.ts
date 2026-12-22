import { easeOf } from './task-row-motion'

const OPEN_MS = 540
const CLOSE_MS = 440
const FADE_MS = 260
// 展开时面板内容从上方这么多像素处落下来
const CONTENT_SHIFT = 10
// 先快后慢、不回弹（临界阻尼），取 41 个点写成 linear()
const MOVE = `linear(${Array.from({ length: 41 }, (_, index) => {
  const t = (index / 40) * 9
  return index === 40 ? '1' : (1 - (1 + t) * Math.exp(-t)).toFixed(4)
}).join(',')})`
// 面板裁切时上方放开这么多，不切掉上移中的内容
const CLIP_TOP = 160

/** 收起的那一行面板的副本，在动画里代替已经拿掉的面板。 */
export type RowGhost = {
  item: HTMLElement
  panel: HTMLElement
  ground: HTMLElement
  height: number
  /** 当时看得见的高度，展开到一半时小于 `height`。 */
  shown: number
}

export const lineOf = (item: HTMLElement) => item.firstElementChild as HTMLElement
export const topOf = (element: Element) => element.getBoundingClientRect().top
export const bottomOf = (element: Element) => element.getBoundingClientRect().bottom
export const panelOf = (item: HTMLElement) =>
  item.querySelector<HTMLElement>(':scope > [data-part="panel"]')
const groundOf = (item: HTMLElement) =>
  item.querySelector<HTMLElement>(':scope > [data-part="ground"]')
/** 这一行的面板此刻看得见的高度。 */
export const shownOf = (item: HTMLElement) => {
  const ground = groundOf(item)
  return ground === null ? 0 : Math.max(0, bottomOf(ground) - bottomOf(lineOf(item)))
}
const rowsOf = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>(':scope > [data-task]'),
]
/** 各行此刻的上沿，按需求单 id。 */
export const rowTopsOf = (list: HTMLElement): ReadonlyMap<string, number> =>
  new Map(rowsOf(list).map((row) => [row.dataset['task'] ?? '', topOf(row)]))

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

/** 换掉展开的行之前，给展开着的 `item` 留一份面板副本；没有展开时为 null。 */
export const ghostOf = (item: HTMLElement): RowGhost | null => {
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

type RowChange = {
  list: HTMLElement
  /** 变化前各行的上沿。 */
  tops: ReadonlyMap<string, number>
  /** 这次收起的各行。 */
  ghosts: readonly RowGhost[]
  /** 这次展开的各行；`shown` 是上一次收起还没放完时看得见的高度。 */
  opened: readonly { item: HTMLElement; shown: number }[]
  /** 列表变化前的高；给了就从它平滑变到现在的高。 */
  fromHeight?: number
}

/**
 * 展开与收起时放的动画：各行从原处移到新位置，收起的面板卷上去，展开的面板放下来。DOM 换好之后立刻调；返回的
 * 函数停掉还没放完的动画并清掉副本。
 */
export const playRowChange = ({
  fromHeight,
  ghosts,
  list,
  opened,
  tops,
}: RowChange): (() => void) => {
  const animations: Animation[] = []
  const timing = { duration: opened.length === 0 ? CLOSE_MS : OPEN_MS, easing: MOVE }
  const run = (
    element: Element,
    frames: Keyframe[],
    options: KeyframeAnimationOptions = timing,
  ) => {
    const animation = element.animate(frames, options)
    animations.push(animation)
    return animation
  }
  if (fromHeight !== undefined) {
    run(list, [{ height: `${fromHeight}px` }, { height: `${list.offsetHeight}px` }])
  }
  for (const row of rowsOf(list)) {
    const was = tops.get(row.dataset['task'] ?? '')
    const moved = was === undefined ? 0 : was - topOf(row)
    if (Math.abs(moved) > 0.5) {
      run(row, [{ transform: `translateY(${moved}px)` }, { transform: 'none' }])
    }
  }
  for (const { ground, height, item, panel, shown } of ghosts) {
    item.append(panel, ground)
    const leaving = { ...timing, fill: 'forwards' } as const
    run(
      panel,
      [
        { clipPath: clip(height - shown), opacity: 1 },
        { clipPath: clip(height), opacity: 0 },
      ],
      leaving,
    )
    run(
      ground,
      [
        { bottom: `-${shown}px`, opacity: 1 },
        { offset: 0.8, opacity: 1 },
        { bottom: '0px', opacity: 0 },
      ],
      leaving,
    ).onfinish = () => {
      panel.remove()
      ground.remove()
    }
  }
  for (const { item, shown } of opened) {
    const panel = panelOf(item)
    const ground = groundOf(item)
    if (panel === null || ground === null) continue
    const hidden = panel.offsetHeight - shown
    run(panel, [{ clipPath: clip(hidden) }, { clipPath: clip(0) }])
    run(ground, [
      { bottom: `${hidden}px`, opacity: shown > 0 ? 1 : 0 },
      { offset: 0.25, opacity: 1 },
      { bottom: '0px', opacity: 1 },
    ])
    const growing = shown > 0 ? null : growingTileOf(lineOf(item), panel)
    if (growing !== null) {
      const { frames, tile } = growing
      tile.dataset['growing'] = ''
      const land = () => delete tile.dataset['growing']
      run(tile, frames).finished.then(land, land)
    }
    const content = panel.firstElementChild
    if (content !== null) {
      run(content, [{ transform: `translateY(-${CONTENT_SHIFT}px)` }, { transform: 'none' }])
      run(content, [{ opacity: 0 }, { opacity: 1 }], {
        duration: FADE_MS,
        easing: easeOf(content, '--ease-decel'),
      })
    }
  }
  return () => {
    for (const animation of animations) animation.cancel()
    for (const { ground, panel } of ghosts) {
      panel.remove()
      ground.remove()
    }
  }
}
