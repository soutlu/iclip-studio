import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import { fitMaterials, type MaterialSection } from '../material-layout'

// 面板内容宽到不了这么多时依次收紧、改成一栏；样式按 data-size 走
const SLIM_WIDTH = 868
const NARROW_WIDTH = 596
const PORTRAIT_HEIGHT = 312
const LANDSCAPE_WIDTH = 480
const BLOCK_GAP = 16
// 左边没有视频可以对齐时，素材先按一行大图的高来排
const FREE_HEIGHT = 204
const LEAST_HEIGHT = 108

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
  const beside = videoRatio !== null && size !== 'narrow'
  let room = width
  if (videoRatio !== null) {
    const video = Math.min(
      videoRatio < 1 ? PORTRAIT_HEIGHT * videoRatio : LANDSCAPE_WIDTH,
      beside ? width * 0.48 : width,
    )
    body.style.setProperty('--media-width', `${Math.ceil(video)}px`)
    if (beside) room = width - video - (Number.parseFloat(getComputedStyle(body).columnGap) || 0)
  }
  const heightOf = (name: string) => part(body, name)?.offsetHeight ?? 0
  const height = beside
    ? Math.max(
        LEAST_HEIGHT,
        heightOf('video') - heightOf('brief') - heightOf('steps') - 2 * BLOCK_GAP,
      )
    : FREE_HEIGHT

  const elements = partsOf(materials, 'section')
  // 各组、各块的宽取整后会多出不到 2px，先从可用宽里扣掉
  const slack = 2 * partsOf(materials, 'group').length + elements.length + 1
  const layout = fitMaterials(elements.map(sectionOf), room - slack, height)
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

/**
 * 展开面板的排布：素材每一格等高、按原比例、不裁切，先排到和左边的视频一样高，放不下就往下排，一次摆开不用滚动。
 * `videoRatio` 是左边交付视频（或上传入口）的宽高比，左边没有内容时为 null。面板每次重画、宽度变了时重排。
 */
export function usePanelLayout(
  sectionRef: RefObject<HTMLElement | null>,
  videoRatio: number | null,
) {
  const relayout = useEffectEvent(() => {
    if (sectionRef.current !== null) arrange(sectionRef.current, videoRatio)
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
