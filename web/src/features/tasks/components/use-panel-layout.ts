import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import { fitMaterials, type MaterialSection } from '../material-layout'

// 面板内容宽到不了这么多时依次收紧、改成一栏；样式按 data-size 走
const SLIM_WIDTH = 868
const NARROW_WIDTH = 596
const PORTRAIT_HEIGHT = 312
const LANDSCAPE_WIDTH = 480
const BLOCK_GAP = 16
// 左边放素材时，右边那一栏至少留这么宽；素材先按一行大图的高来排
const DETAIL_MIN = 420
const FREE_HEIGHT = 204
const LEAST_HEIGHT = 108
// 底部栏里需求单名称与右侧按钮至少隔这么宽
const NAME_GAP = 16

const sizeOf = (width: number) =>
  width <= NARROW_WIDTH ? 'narrow' : width <= SLIM_WIDTH ? 'slim' : 'wide'

const part = (root: HTMLElement, name: string) =>
  root.querySelector<HTMLElement>(`[data-part="${name}"]`)

const partsOf = (root: HTMLElement, name: string) => [
  ...root.querySelectorAll<HTMLElement>(`[data-part="${name}"]`),
]

const sectionOf = (element: HTMLElement): MaterialSection => ({
  groups: partsOf(element, 'group').map((group) => ({
    labelWidth: part(group, 'label')?.offsetWidth ?? 0,
    ratios: [...group.querySelectorAll<HTMLElement>('[data-ratio]')].map((tile) =>
      Number(tile.dataset['ratio']),
    ),
  })),
  headingWidth: part(element, 'heading')?.offsetWidth ?? 0,
})

const arrange = (section: HTMLElement, videoRatio: number | null) => {
  const body = part(section, 'body')
  const materials = body === null ? null : part(body, 'materials')
  if (body === null || materials === null || body.clientWidth === 0) return
  const width = body.clientWidth
  const size = sizeOf(width)
  section.dataset['size'] = size
  const stacked = size === 'narrow'
  const gap = Number.parseFloat(getComputedStyle(body).columnGap) || 0
  const setMediaWidth = (value: number) =>
    section.style.setProperty('--media-width', `${Math.ceil(value)}px`)
  const heightOf = (name: string) => part(body, name)?.offsetHeight ?? 0
  const detailHeight = () => heightOf('brief') + heightOf('steps') + BLOCK_GAP

  let room = width
  let height = FREE_HEIGHT
  if (videoRatio !== null) {
    const video = Math.min(
      videoRatio < 1 ? PORTRAIT_HEIGHT * videoRatio : LANDSCAPE_WIDTH,
      stacked ? width : width * 0.48,
    )
    setMediaWidth(video)
    if (!stacked) {
      room = width - video - gap
      height = Math.max(LEAST_HEIGHT, heightOf('video') - detailHeight() - BLOCK_GAP)
    }
  } else if (!stacked) {
    // 先按素材能占的最宽摆好再量右边，右边最窄时的高才是要对齐的高
    room = size === 'slim' ? (width - gap) / 2 : Math.min(width * 0.66, width - gap - DETAIL_MIN)
    setMediaWidth(room)
    height = Math.max(FREE_HEIGHT, detailHeight())
  }

  const elements = partsOf(materials, 'section')
  // 各组、各块的宽取整后会多出不到 2px，先从可用宽里扣掉
  const slack = 2 * partsOf(materials, 'group').length + elements.length + 1
  const layout = fitMaterials(elements.map(sectionOf), room - slack, height)
  if (videoRatio === null && !stacked) setMediaWidth(layout.width + slack)
  materials.style.setProperty('--tile', `${layout.tile}px`)
  elements.forEach((element, index) => {
    const placed = layout.sections[index]
    if (placed === undefined) return
    const tiles = partsOf(element, 'tiles')
    // 块的宽写死，里面的换行才和算出来的一致
    element.style.width = `${Math.ceil(placed.width) + 2 * tiles.length}px`
    tiles.forEach((each, order) => {
      each.style.width = `${Math.ceil(placed.groups[order] ?? 0) + 1}px`
    })
  })
}

/** 底部栏里的需求单名称与右边那一栏对齐；左侧按钮越过那条线、或和右侧按钮一起放不下时，改为跟在左侧按钮后面。 */
const placeName = (section: HTMLElement) => {
  const links = part(section, 'links')
  const name = part(section, 'name')
  const actions = part(section, 'actions')
  const brief = part(section, 'brief')
  if (links === null || name === null || actions === null || brief === null) return
  const start = brief.getBoundingClientRect().left
  const room = actions.getBoundingClientRect().right - start - NAME_GAP
  const fits =
    links.getBoundingClientRect().right <= start && name.scrollWidth + actions.offsetWidth <= room
  // 面板不宽时名称单独一行，由样式排
  section.toggleAttribute('data-name-beside', section.dataset['size'] === 'wide' && !fits)
}

/**
 * 展开面板的排布：素材每一格等高、按原比例、不裁切，先排到和左边的视频一样高，放不下就往下排，一次摆开不用滚动。
 * `videoRatio` 是左边交付视频（或上传入口）的宽高比，没有时为 null、左边放素材。面板每次重画、宽度变了时重排。
 */
export function usePanelLayout(
  sectionRef: RefObject<HTMLElement | null>,
  videoRatio: number | null,
) {
  const relayout = useEffectEvent(() => {
    if (sectionRef.current === null) return
    arrange(sectionRef.current, videoRatio)
    placeName(sectionRef.current)
  })
  useLayoutEffect(() => relayout())
  useEffect(() => {
    const section = sectionRef.current
    if (section === null) return
    let width = section.clientWidth
    const observer = new ResizeObserver(() => {
      if (section.clientWidth === width) return
      width = section.clientWidth
      relayout()
    })
    observer.observe(section)
    return () => observer.disconnect()
  }, [sectionRef])
}
