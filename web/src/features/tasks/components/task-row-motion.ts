import { prefersReducedMotion } from '@/shared/lib/reduced-motion'

/** 有没有动画可放：系统要求减少动态效果，或环境没有 Web Animations 时没有。 */
export const canAnimate = (): boolean =>
  typeof Element.prototype.animate === 'function' && !prefersReducedMotion()

/** 列表里的一行（`<li>`），按需求单 id 找。 */
export const rowElementOf = (list: HTMLElement | null, taskId: string): HTMLElement | null =>
  list?.querySelector<HTMLElement>(`[data-task="${CSS.escape(taskId)}"]`) ?? null

/** 设计 Token 里的曲线，动画要的是算好的值。 */
export const easeOf = (
  element: Element,
  token: '--ease' | '--ease-accel' | '--ease-decel' = '--ease',
): string => getComputedStyle(element).getPropertyValue(token).trim()

const LEAVE_MS = 440
const LEAVE_STAGGER_MS = 26

/** 撤回、删除成功后把这几行收起；动画放完时完成，之后由调用方把它们从列表里去掉。 */
export const collapseRows = async (
  list: HTMLElement | null,
  taskIds: readonly string[],
): Promise<void> => {
  if (!canAnimate()) return
  const rows = taskIds.flatMap((taskId) => rowElementOf(list, taskId) ?? [])
  await Promise.allSettled(
    rows.map((row, index) => {
      const height = `${row.offsetHeight}px`
      row.style.overflow = 'hidden'
      return row.animate(
        [
          { height, opacity: 1 },
          { height, offset: 0.35, opacity: 0 },
          { height: '0px', opacity: 0 },
        ],
        {
          delay: index * LEAVE_STAGGER_MS,
          duration: LEAVE_MS,
          easing: easeOf(row),
          fill: 'forwards',
        },
      ).finished
    }),
  )
}

/** 元素从页面上拿掉之后，放回原处淡出再移走。在它的 effect 清理函数里调。 */
export const fadeOutOnRemoval = (element: HTMLElement) => {
  const parent = element.parentElement
  if (parent === null || !canAnimate()) return
  queueMicrotask(() => {
    if (element.isConnected || !parent.isConnected) return
    element.inert = true
    element.setAttribute('aria-hidden', 'true')
    parent.append(element)
    void element
      .animate(
        [
          { opacity: 1, transform: 'none' },
          { opacity: 0, transform: 'translateY(16px)' },
        ],
        { duration: 200, easing: easeOf(element, '--ease-accel'), fill: 'forwards' },
      )
      .finished.finally(() => element.remove())
  })
}

type Flight = {
  /** 图片地址。 */
  src: string
  from: DOMRect
  to: DOMRect
  duration: number
  delay?: number
  /** 途中抬高多少像素。 */
  lift?: number
  /** 到终点时淡出。 */
  fade?: boolean
}

/** 一张封面从一处飞到另一处；放完时完成，自己清掉。有一头没显示（窄屏的操作条不放封面）就不飞。 */
export const flyCover = async ({
  delay = 0,
  duration,
  fade = false,
  from,
  lift = 0,
  src,
  to,
}: Flight): Promise<void> => {
  if (!canAnimate() || from.width === 0 || to.width === 0) return
  const cover = document.createElement('img')
  cover.alt = ''
  cover.src = src
  cover.className =
    'pointer-events-none fixed layer-popup rounded-sm bg-surface-container-low object-cover shadow-[var(--shadow-2)]'
  Object.assign(cover.style, {
    height: `${to.height}px`,
    left: `${to.left}px`,
    top: `${to.top}px`,
    width: `${to.width}px`,
  })
  document.body.append(cover)
  const dx = from.left + from.width / 2 - to.left - to.width / 2
  const dy = from.top + from.height / 2 - to.top - to.height / 2
  const scale = from.width / to.width
  const flight = cover.animate(
    [
      { opacity: 1, transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
      {
        offset: 0.55,
        opacity: 1,
        transform: `translate(${dx * 0.42}px, ${dy * 0.36 - lift}px) scale(${scale * 0.5 + 0.5})`,
      },
      { opacity: fade ? 0.2 : 1, transform: 'none' },
    ],
    { delay, duration, easing: easeOf(cover), fill: 'both' },
  )
  await flight.finished.catch(() => undefined)
  cover.remove()
}

/** 撤回成功：操作条里的封面依次飞向页头的「草稿箱」，最后一张落下时按钮轻轻弹一下。 */
export const flyToDrafts = async (
  bar: HTMLElement | null,
  draftsButton: HTMLElement | null,
  taskIds: readonly string[],
): Promise<void> => {
  if (bar === null || draftsButton === null || !canAnimate()) return
  const goal = draftsButton.getBoundingClientRect()
  const to = new DOMRect(goal.left + 12, goal.top + goal.height / 2 - 9, 18, 18)
  const covers = taskIds.flatMap(
    (taskId) =>
      bar.querySelector<HTMLImageElement>(`[data-cover="${CSS.escape(taskId)}"] img`) ?? [],
  )
  await Promise.all(
    covers.map((cover, index) =>
      flyCover({
        delay: index * 70,
        duration: 720,
        fade: true,
        from: cover.getBoundingClientRect(),
        lift: 60,
        src: cover.src,
        to,
      }),
    ),
  )
  draftsButton.animate(
    [{ transform: 'none' }, { offset: 0.35, transform: 'scale(1.08)' }, { transform: 'none' }],
    { duration: 500, easing: easeOf(draftsButton, '--ease-decel') },
  )
}
