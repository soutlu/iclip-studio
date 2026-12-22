import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import { balanceMaterials, fitMaterials, type MaterialGroup } from '../material-layout'

// 面板内容宽到不了这么多时依次收紧、改成一栏；样式按 data-size 走
const SLIM_WIDTH = 868
const NARROW_WIDTH = 596
// 右边那一栏至少留这么宽
const DETAIL_MIN = 420
const PORTRAIT_HEIGHT = 312
const LANDSCAPE_WIDTH = 480
const BLOCK_GAP = 16

const sizeOf = (width: number) =>
  width <= NARROW_WIDTH ? 'narrow' : width <= SLIM_WIDTH ? 'slim' : 'wide'

const part = (root: HTMLElement, name: string) =>
  root.querySelector<HTMLElement>(`[data-part="${name}"]`)

const groupOf = (element: HTMLElement): MaterialGroup => ({
  joined: element.dataset['joined'] !== undefined,
  labelWidth: element.querySelector<HTMLElement>('[data-part="label"]')?.offsetWidth ?? 0,
  ratios: [...element.querySelectorAll<HTMLElement>('[data-ratio]')].map((tile) =>
    Number(tile.dataset['ratio']),
  ),
})

const arrange = (section: HTMLElement, videoRatio: number | null) => {
  const body = part(section, 'body')
  const materials = body === null ? null : part(body, 'materials')
  if (body === null || materials === null || body.clientWidth === 0) return
  const width = body.clientWidth
  const size = sizeOf(width)
  section.dataset['size'] = size
  const gap = Number.parseFloat(getComputedStyle(body).columnGap) || 0
  const elements = [...materials.querySelectorAll<HTMLElement>('[data-part="group"]')]
  const groups = elements.map(groupOf)
  // 各组的宽取整后会多出不到 1px，先从可用宽里扣掉
  const slack = 2 * groups.length + 2
  const besideHeight = () =>
    (part(body, 'brief')?.offsetHeight ?? 0) + (part(body, 'steps')?.offsetHeight ?? 0) + BLOCK_GAP
  const setMediaWidth = (value: number) =>
    body.style.setProperty('--media-width', `${Math.ceil(value)}px`)

  const layoutOf = () => {
    if (videoRatio === null) {
      const room =
        size === 'narrow'
          ? width
          : size === 'slim'
            ? width / 2
            : Math.min(width * 0.66, width - gap - DETAIL_MIN)
      if (size === 'narrow') {
        return fitMaterials(groups, room - slack, {
          enough: 112,
          heights: [240, 320, 440],
          max: 140,
        })
      }
      // 先按素材能占的最宽摆好，再量右边：右边最窄时的高才是要对齐的高
      setMediaWidth(room)
      const layout = balanceMaterials(groups, room - slack, {
        beside: besideHeight(),
        max: size === 'slim' ? 140 : 160,
        min: 84,
      })
      setMediaWidth(layout.width + slack)
      return layout
    }
    const portrait = videoRatio < 1
    const videoWidth = Math.min(
      portrait ? PORTRAIT_HEIGHT * videoRatio : LANDSCAPE_WIDTH,
      size === 'narrow' ? width : width * 0.48,
    )
    setMediaWidth(videoWidth)
    const spare = (part(body, 'video')?.offsetHeight ?? 0) - besideHeight()
    // 横版视频矮，两栏又窄时素材放在它下面
    if (size === 'slim' && !portrait) {
      return fitMaterials(groups, videoWidth - slack, {
        enough: 76,
        heights: [108, 200, 300],
        max: 110,
      })
    }
    const base = Math.max(spare - BLOCK_GAP, 108)
    return fitMaterials(groups, (size === 'narrow' ? width : width - videoWidth - gap) - slack, {
      enough: 100,
      heights: [0, 24, 48, 72, 96, 128, 160].map((more) => base + more),
      max: 176,
    })
  }

  const layout = layoutOf()
  materials.style.setProperty('--tile', `${layout.tile}px`)
  elements.forEach((element, index) => {
    const placed = layout.groups[index]
    if (placed === undefined) return
    element.toggleAttribute('data-beside', placed.beside)
    const tiles = part(element, 'tiles')
    if (tiles !== null) tiles.style.width = `${Math.ceil(placed.width) + 1}px`
  })
}

/**
 * 展开面板的排布：素材每一格等高、按原比例、不裁切，格子的高按两栏的高度算出来，一次摆开不用滚动。
 * `videoRatio` 是左边交付视频的宽高比，还没有交付视频时为 null、左边放素材。面板每次重画、宽度变了时重排。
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
