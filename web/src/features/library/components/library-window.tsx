import {
  Fragment,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { formatDateTime } from '@/shared/lib/date-time'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { DialogRoot, DialogSurface, DialogTitle } from '@/shared/ui/dialog'
import { VIDEO_PLAYER_SELECTOR, VideoPlayer } from '@/shared/ui/video-player'
import { AuthorAvatar } from './author-avatar'
import { cardMediaOf } from './card-focus'
import { ConfirmScopeProvider, useConfirmScope } from './inline-confirm-scope'
import { useCloseWindow, useWindowContext, WindowContext } from './library-window-context'
import { enterWindow, leaveWindow, type WindowEntrance } from './library-window-motion'
import type { VideoMeasure } from './use-video-measure'
import { useWindowFit } from './use-window-fit'
import './library-window.css'

const FLOAT_BUTTON = 'size-10 rounded-full bg-top-layer text-on-surface shadow-2'

// 这些控件自己用左右方向键
const OWNS_ARROWS = `${VIDEO_PLAYER_SELECTOR}, [role="radiogroup"], input, textarea`

type LibraryWindowProps = {
  /** 正在看的条目，也是它在墙上那张卡的 id。 */
  cardId: string
  previousId: string | null
  nextId: string | null
  /** 正在编辑等不能换条目的时候，收起前后翻的按钮，方向键也不翻。 */
  locked?: boolean
  onNavigate: (id: string) => void
  onClose: () => void
  onRestoreFocus: () => boolean
  /** 没有展开中的就地确认时，Esc 先交给它；它 `preventDefault` 就不关详情。 */
  onEscapeKeyDown?: ((event: globalThis.KeyboardEvent) => void) | undefined
  children: ReactNode
}

/** 资料库详情的窗口：浮在墙上，大小由内容定；从卡片处打开、关回卡片处，左右翻到相邻的条目。 */
export function LibraryWindow({
  cardId,
  previousId,
  nextId,
  locked = false,
  onNavigate,
  onClose,
  onRestoreFocus,
  onEscapeKeyDown,
  children,
}: LibraryWindowProps) {
  const confirms = useConfirmScope()
  const scopeRef = useRef<HTMLDivElement>(null)
  const entranceRef = useRef<WindowEntrance>('open')
  const closingRef = useRef(false)

  const close = () => {
    if (closingRef.current) return
    const scope = scopeRef.current
    const leaving = scope === null ? null : leaveWindow(scope, cardMediaOf(cardId))
    if (scope === null || leaving === null) {
      onClose()
      return
    }
    closingRef.current = true
    scope.style.pointerEvents = 'none'
    void leaving.then(() => {
      if (scope.isConnected) onClose()
    })
  }

  const step = (id: string, entrance: WindowEntrance) => {
    entranceRef.current = entrance
    // 墙跟着翻，关闭时画面缩回的就是正在看的这一张
    const cover = cardMediaOf(id)
    if (cover !== null && 'scrollIntoView' in cover) cover.scrollIntoView({ block: 'nearest' })
    onNavigate(id)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { currentTarget, target } = event
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    if (!(target instanceof Element) || target.closest('[role="dialog"]') !== currentTarget) return
    if (event.key === ' ' && target === currentTarget) {
      const video = currentTarget.querySelector('video')
      if (video === null) return
      event.preventDefault()
      if (video.paused) void video.play().catch(() => undefined)
      else video.pause()
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (locked || target.closest(OWNS_ARROWS) !== null) return
    const back = event.key === 'ArrowLeft'
    const id = back ? previousId : nextId
    if (id === null) return
    event.preventDefault()
    step(id, back ? 'previous' : 'next')
  }

  return (
    <DialogRoot
      onOpenChange={(open) => {
        if (!open) close()
      }}
      open
    >
      <DialogSurface
        aria-describedby={undefined}
        bare
        className="inset-0 top-0 left-0 h-full max-h-none w-full max-w-none translate-none data-[state=open]:animate-none max-sm:top-0 max-sm:max-h-none max-sm:translate-none"
        onCloseAutoFocus={(event) => {
          if (onRestoreFocus()) event.preventDefault()
        }}
        onEscapeKeyDown={(event) => {
          if (confirms.open !== null) {
            event.preventDefault()
            confirms.cancel()
            return
          }
          onEscapeKeyDown?.(event)
        }}
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(event) => {
          // 焦点停在窗口上而不是播放器里，打开后就能用方向键翻
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement)
            event.currentTarget.focus({ focusVisible: false, preventScroll: true })
        }}
        overlayClassName="bg-transparent"
      >
        <div className="absolute inset-0" ref={scopeRef}>
          <div
            aria-hidden
            className="library-window-scrim animate-in duration-(--dur-m) fade-in"
            data-window-around
          />
          <WindowContext value={{ cardId, close, entranceRef }}>
            <ConfirmScopeProvider value={confirms}>
              <div
                className="library-window-scroll"
                data-window-backdrop
                onPointerDown={(event) => {
                  if (
                    event.target instanceof Element &&
                    event.target.hasAttribute('data-window-backdrop')
                  )
                    close()
                }}
              >
                <div className="library-window-stage" data-window-backdrop>
                  {children}
                </div>
              </div>
            </ConfirmScopeProvider>
          </WindowContext>
          {locked || previousId === null ? null : (
            <IconButton
              className={cn(FLOAT_BUTTON, 'library-window-nav library-window-previous absolute')}
              data-window-around
              label="上一条"
              name="back"
              onClick={() => step(previousId, 'previous')}
            />
          )}
          {locked || nextId === null ? null : (
            <IconButton
              className={cn(FLOAT_BUTTON, 'library-window-nav library-window-next absolute')}
              data-window-around
              label="下一条"
              name="next"
              onClick={() => step(nextId, 'next')}
            />
          )}
        </div>
      </DialogSurface>
    </DialogRoot>
  )
}

function WindowCloseButton() {
  const close = useCloseWindow()
  return (
    <IconButton
      className={cn(FLOAT_BUTTON, 'library-window-close absolute')}
      label="关闭"
      name="close"
      onClick={close}
    />
  )
}

/** 条目还没读出来、读取失败或看不了时的小窗口。 */
export function WindowNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="library-window library-window-notice animate-in duration-(--dur-m) fade-in">
      <div aria-hidden className="library-window-sheet" />
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <div className="relative text-center">{children}</div>
      <WindowCloseButton />
    </div>
  )
}

/** 单条详情的读取状态：没有错误时是读取中。 */
export function WindowPending({
  title,
  error,
  onRetry,
}: {
  title: string
  error: string | null
  onRetry: () => void
}) {
  return (
    <WindowNotice title={title}>
      {error === null ? (
        <p className="text-body-sm text-on-surface-variant" role="status">
          正在读取…
        </p>
      ) : (
        <>
          <p className="text-body text-on-surface" role="alert">
            {error}
          </p>
          <Button className="mt-4" onClick={onRetry} size="md" variant="inverted">
            重试
          </Button>
        </>
      )}
    </WindowNotice>
  )
}

type WindowPanesProps = {
  /** 画面的宽高比，决定窗口怎么排。 */
  ratio: number
  /** 一幅或几幅 `WindowVideo`，几幅时同样大小、挨着排。 */
  screens: ReactNode
  screenCount?: number
  head: ReactNode
  /** 没有正文时不给，窗口收成画面加标题。 */
  body?: ReactNode
  /** 横版时正文排在画面下面，不放右侧。 */
  bodyUnderWide?: boolean
  actions: ReactNode
  /** 横版时操作区另占一行，不和标题同行；放得下一整句确认时用。 */
  actionsRow?: boolean
  /** 正文撑满画面旁边的高度，如编辑框。 */
  bodyFill?: boolean
  /** 正文换了一批内容时跟着变，窗口按新内容重新定大小。 */
  contentKey: string
}

/** 一条详情在窗口里的几块：画面、标题、正文、操作。竖版画面在左、文字在右；横版画面在上。 */
export function WindowPanes({
  ratio,
  screens,
  screenCount = 1,
  head,
  body,
  bodyUnderWide = false,
  bodyFill = false,
  actions,
  actionsRow = false,
  contentKey,
}: WindowPanesProps) {
  const { cardId, entranceRef } = useWindowContext()
  const panelRef = useRef<HTMLDivElement>(null)
  const wide = ratio >= 1
  const beside = body !== undefined && !(wide && bodyUnderWide)
  useWindowFit(panelRef, { beside, ratio, screens: screenCount }, contentKey)
  const enter = useEffectEvent(() => {
    if (panelRef.current !== null)
      enterWindow(panelRef.current, entranceRef.current, cardMediaOf(cardId))
  })
  useLayoutEffect(() => enter(), [])

  return (
    <div
      className="library-window"
      data-actions-row={actionsRow ? '' : undefined}
      data-beside={beside ? '' : undefined}
      data-body-fill={bodyFill ? '' : undefined}
      data-wide={wide ? '' : undefined}
      ref={panelRef}
      style={{ '--window-ratio': ratio, '--window-screens': screenCount } as CSSProperties}
    >
      <div aria-hidden className="library-window-sheet" />
      <section aria-label="播放" className="library-window-screens">
        {screens}
      </section>
      <header className="library-window-head" data-window-part="head">
        {head}
      </header>
      {body === undefined ? null : (
        <div className="library-window-body">
          <div className="library-window-read" data-window-part="body">
            {body}
          </div>
        </div>
      )}
      <footer className="library-window-actions" data-window-part="actions">
        {actions}
      </footer>
      <WindowCloseButton />
    </div>
  )
}

type WindowVideoProps = {
  src: string
  label: string
  poster?: string | undefined
  autoPlay?: boolean
  startAt?: number | undefined
  playerRef: Ref<HTMLVideoElement>
  onExpand: (currentTime: number) => void
  onMeasured?: (measure: VideoMeasure) => void
  /** 叠在画面上的标签与操作。 */
  children?: ReactNode
}

export function WindowVideo({
  src,
  label,
  poster,
  autoPlay = false,
  startAt,
  playerRef,
  onExpand,
  onMeasured,
  children,
}: WindowVideoProps) {
  return (
    <div className="library-window-screen">
      <VideoPlayer
        autoPlay={autoPlay}
        className="size-full rounded-none"
        label={label}
        loop
        onExpand={onExpand}
        onLoadedMetadata={(event) => {
          const { duration, videoHeight, videoWidth } = event.currentTarget
          if (videoWidth > 0 && videoHeight > 0)
            onMeasured?.({ ratio: videoWidth / videoHeight, seconds: duration })
        }}
        poster={poster}
        ref={playerRef}
        src={src}
        startAt={startAt}
        videoClassName="object-cover"
      />
      {children}
    </div>
  )
}

/** 标题下面那行里的链接。 */
export const WINDOW_LINK_CLASS =
  'rounded-xs whitespace-nowrap text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface'

type WindowHeadProps = {
  title: string
  author: string | null
  at: string
  /** 给了就能点作者筛选；`itemNoun` 是条目的叫法，用在提示里。 */
  onAuthor?: ((userName: string) => void) | undefined
  itemNoun: string
  facts: readonly (string | null)[]
  /** 跟在说明后面的来源链接。 */
  source?: ReactNode
  /** 标题区里再往下的内容，如版本切换。 */
  children?: ReactNode
}

/** 详情的标题区：标题、作者与时间，以及用「·」隔开的几项说明。 */
export function WindowHead({
  title,
  author,
  at,
  onAuthor,
  itemNoun,
  facts,
  source,
  children,
}: WindowHeadProps) {
  const shown = facts.filter((fact) => fact !== null).join(' · ')
  return (
    <>
      <DialogTitle className="library-window-title text-title-lg font-semibold text-balance break-words">
        {/* 需求单标题常用下划线连成一长串，让它优先在下划线后面折行 */}
        {[...title.matchAll(/[^_]+_?|_/g)].map((piece) => (
          <Fragment key={piece.index}>
            {piece.index > 0 ? <wbr /> : null}
            {piece[0]}
          </Fragment>
        ))}
      </DialogTitle>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-on-surface-faint">
        <span className="inline-flex min-w-0 items-center gap-2">
          {author === null ? (
            '未知作者'
          ) : onAuthor === undefined ? (
            <AuthorName name={author} />
          ) : (
            <button
              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-xs underline-offset-2 ui-focus hover:underline"
              onClick={() => onAuthor(author)}
              title={`仅显示 ${author} 的${itemNoun}`}
              type="button"
            >
              <AuthorName name={author} />
            </button>
          )}
          <time className="shrink-0" dateTime={at} title={formatDateTime(at)}>
            {formatRelativeTime(at)}
          </time>
        </span>
        {shown === '' && source === undefined ? null : (
          <span className="min-w-0 break-words tabular-nums">
            {shown}
            {source === undefined ? null : (
              <>
                {shown === '' ? null : ' · '}
                {source}
              </>
            )}
          </span>
        )}
      </div>
      {children}
    </>
  )
}

function AuthorName({ name }: { name: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-on-surface">
      <AuthorAvatar className="size-5 text-caption" name={name} />
      <span className="truncate">{name}</span>
    </span>
  )
}
