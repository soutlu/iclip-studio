import { prefersReducedMotion } from '@/shared/lib/reduced-motion'

/** 这一条是怎么换进窗口的：从墙上打开，或在窗口里往前、往后翻。 */
export type WindowEntrance = 'open' | 'previous' | 'next'

const EASE = 'cubic-bezier(0.2, 0, 0, 1)'
const OPEN_MS = 400
const CLOSE_MS = 320
const STEP_MS = 250
const FADE_MS = 150
const STEP_SHIFT_PX = 28

const canAnimate = (node: HTMLElement) => 'animate' in node && !prefersReducedMotion()

const HOME: Keyframe = { transform: 'none', transformOrigin: '0 0' }

/** 把 `to` 处的画面摆回 `from` 处的位置和大小。 */
const placedAt = (from: DOMRect, to: DOMRect): Keyframe => ({
  transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
  transformOrigin: '0 0',
})

const partsOf = (panel: HTMLElement) =>
  [...panel.children].filter((part): part is HTMLElement => part instanceof HTMLElement)

const screenOf = (panel: HTMLElement) => panel.querySelector<HTMLElement>('.library-window-screen')

/** 从墙上打开时画面由封面处长出来，其余部分随后淡入；前后翻时整条横移进来。 */
export function enterWindow(
  panel: HTMLElement,
  entrance: WindowEntrance,
  cover: HTMLElement | null,
): void {
  if (!canAnimate(panel)) return
  if (entrance !== 'open') {
    const shift = entrance === 'next' ? STEP_SHIFT_PX : -STEP_SHIFT_PX
    for (const part of partsOf(panel))
      part.animate(
        [
          { opacity: 0, transform: `translateX(${shift}px)` },
          { opacity: 1, transform: 'none' },
        ],
        { duration: STEP_MS, easing: EASE },
      )
    return
  }
  const screen = screenOf(panel)
  const flying = screen !== null && cover !== null
  if (flying)
    screen.animate(
      [placedAt(cover.getBoundingClientRect(), screen.getBoundingClientRect()), HOME],
      {
        duration: OPEN_MS,
        easing: EASE,
      },
    )
  for (const part of partsOf(panel)) {
    if (flying && part.contains(screen)) continue
    part.animate([{ opacity: 0 }, { opacity: 1 }], {
      delay: flying ? FADE_MS : 0,
      duration: STEP_MS,
      easing: EASE,
      fill: 'backwards',
    })
  }
}

/** 关闭：画面缩回墙上的封面，其余部分淡出；放完后兑现。不能放动画时返回 null。 */
export function leaveWindow(scope: HTMLElement, cover: HTMLElement | null): Promise<void> | null {
  if (!canAnimate(scope)) return null
  const panel = scope.querySelector<HTMLElement>('.library-window')
  const screen = panel === null ? null : screenOf(panel)
  const flying = screen !== null && cover !== null
  scope.querySelector('video')?.pause()
  const fade = (node: HTMLElement, duration: number) =>
    node.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration,
      easing: EASE,
      fill: 'forwards',
    })
  const animations = [...scope.querySelectorAll<HTMLElement>('[data-window-around]')].map((node) =>
    fade(node, CLOSE_MS),
  )
  for (const part of panel === null ? [] : partsOf(panel))
    if (!(flying && part.contains(screen))) animations.push(fade(part, FADE_MS))
  if (flying)
    animations.push(
      screen.animate(
        [HOME, placedAt(cover.getBoundingClientRect(), screen.getBoundingClientRect())],
        { duration: CLOSE_MS, easing: EASE, fill: 'forwards' },
      ),
    )
  return Promise.allSettled(animations.map((animation) => animation.finished)).then(() => undefined)
}
