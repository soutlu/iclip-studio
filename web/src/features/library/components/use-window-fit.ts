import { useEffectEvent, useLayoutEffect, type RefObject } from 'react'

export type WindowShape = {
  /** 画面的宽高比；大于等于 1 时几幅画面上下排，否则左右并排。 */
  ratio: number
  /** 有几幅画面。 */
  screens: number
  /** 正文在画面右侧；否则在画面下面，或没有正文。 */
  beside: boolean
}

const SCREEN_GAP_PX = 2
const MIN_HEIGHT_PX = 540
const WIDE_ALONE_PX = 1000
const WIDE_ALONE_MIN_PX = 640
const TALL_ALONE_PX = 420

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/**
 * 定画面的大小，窗口跟着画面和文字走。竖版画面的高度跟右侧文字的自然高度走，文字少时不留空；其余情况画面
 * 尽量宽，再收到连同下面的文字一起放得进为止。
 */
function fitWindow(panel: HTMLElement, { ratio, screens, beside }: WindowShape) {
  const stage = panel.parentElement
  const strip = panel.querySelector<HTMLElement>('.library-window-screens')
  if (stage === null || strip === null) return
  const partOf = (name: 'head' | 'body' | 'actions') =>
    panel.querySelector<HTMLElement>(`[data-window-part="${name}"]`)
  const heightOf = (name: 'head' | 'body' | 'actions') => partOf(name)?.offsetHeight ?? 0
  const put = (width: number) => {
    panel.style.setProperty('--window-screen-width', `${Math.floor(width)}px`)
    panel.style.setProperty('--window-screen-height', `${Math.floor(width / ratio)}px`)
  }
  const { clientHeight: maxHeight, clientWidth: maxWidth } = stage
  const wide = ratio >= 1
  const gaps = (screens - 1) * SCREEN_GAP_PX
  const side = beside ? (partOf(wide ? 'body' : 'head')?.offsetWidth ?? 0) : 0

  if (beside && !wide) {
    const natural = heightOf('head') + heightOf('body') + heightOf('actions')
    const height = clamp(natural, Math.min(MIN_HEIGHT_PX, maxHeight), maxHeight)
    put(Math.min(height * ratio, (maxWidth - side - gaps) / screens))
    return
  }
  const widest = beside ? maxWidth - side : Math.min(maxWidth, wide ? WIDE_ALONE_PX : TALL_ALONE_PX)
  const narrowest = Math.min(wide && !beside ? WIDE_ALONE_MIN_PX : 320, widest)
  put(widest)
  // 画面变窄后下面的文字可能多折一行，多收几次才稳
  for (let round = 0; round < 3; round += 1) {
    const under = panel.offsetHeight - strip.offsetHeight
    put(clamp(((maxHeight - under - gaps) / screens) * ratio, narrowest, widest))
  }
}

/** 按画面比例、文字多少和窗口大小定画面的大小；`contentKey` 变了就重新量一次文字。 */
export function useWindowFit(
  panelRef: RefObject<HTMLElement | null>,
  shape: WindowShape,
  contentKey: string,
) {
  const { beside, ratio, screens } = shape
  const fit = useEffectEvent(() => {
    if (panelRef.current !== null) fitWindow(panelRef.current, shape)
  })
  useLayoutEffect(() => {
    fit()
    const listener = () => fit()
    window.addEventListener('resize', listener)
    return () => window.removeEventListener('resize', listener)
  }, [beside, contentKey, ratio, screens])
}
