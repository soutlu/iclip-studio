import { useState, type ReactNode, type Ref } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { useElapsed } from '@/shared/ui/media-preview'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import type { TestVideo } from '../references.api'
import { WindowVideo } from './library-window'

const TEST_MODEL_LABEL = 'HappyWan 480p'

type ScreenLabelProps = {
  label: string
  meta?: string | undefined
  action?: ReactNode
  note?: ReactNode
}

/** 两幅画面并排时叠在左上角的名字，右上角可放一个操作。 */
export function ScreenLabel({ label, meta, action, note }: ScreenLabelProps) {
  return (
    <div className="layer-local-1 pointer-events-none absolute inset-x-3 top-3 flex flex-col items-start gap-1.5 max-md:inset-x-2 max-md:top-2">
      <div className="flex w-full items-start justify-between gap-2">
        <p className="library-window-glass flex h-7 items-center rounded-sm px-2.5 text-label font-medium whitespace-nowrap">
          {label}
          {meta === undefined ? null : (
            <span className="ml-1 font-normal text-on-scrim/72 max-md:hidden">· {meta}</span>
          )}
        </p>
        {action === undefined ? null : <div className="pointer-events-auto flex">{action}</div>}
      </div>
      {note}
    </div>
  )
}

type TestVideoScreenProps = {
  testVideo: TestVideo
  canEdit: boolean
  /** 拆解完成、量到了原片比例，可以再生成一次。 */
  ready: boolean
  starting: boolean
  poster: string | undefined
  onStart: () => void
  onExpand: (url: string, at: number) => void
  playerRef: Ref<HTMLVideoElement>
}

/** 与原片并排的试生成：进行中、失败或生成好的视频。 */
export function TestVideoScreen({
  testVideo,
  canEdit,
  ready,
  starting,
  poster,
  onStart,
  onExpand,
  playerRef,
}: TestVideoScreenProps) {
  const retry = (compact: boolean) =>
    canEdit ? (
      <GlassRetry
        compact={compact}
        disabled={!ready || starting}
        onClick={onStart}
        starting={starting}
      />
    ) : undefined

  if (testVideo.status === 'completed' && testVideo.url !== null) {
    const { url } = testVideo
    return (
      <WindowVideo
        label="试生成"
        onExpand={(at) => onExpand(url, at)}
        playerRef={playerRef}
        src={url}
      >
        <ScreenLabel
          action={retry(true)}
          label="试生成"
          meta={TEST_MODEL_LABEL}
          note={
            testVideo.stale ? (
              <p className="library-window-glass flex max-w-full items-start gap-1.5 rounded-sm px-2.5 py-1 text-caption">
                <Icon className="mt-0.5 shrink-0" decorative name="info" size="sm" />
                <span>拆解已更新，该结果按更新前的拆解生成</span>
              </p>
            ) : undefined
          }
        />
      </WindowVideo>
    )
  }

  if (testVideo.status === 'running')
    return (
      <SlotFrame poster={poster} role="status">
        <SlotIcon>
          <Icon className="animate-spin" decorative name="spinner" size="md" />
        </SlotIcon>
        <RunningTitle since={testVideo.createdAt} />
        <SlotNote>关闭详情不影响生成</SlotNote>
      </SlotFrame>
    )

  const reason =
    testVideo.status === 'completed' ? '未返回视频地址' : (testVideo.errorMessage ?? '')
  return (
    <SlotFrame poster={poster} role="alert">
      <SlotIcon>
        <Icon className="text-error" decorative name="alert" size="md" />
      </SlotIcon>
      <SlotTitle>试生成失败</SlotTitle>
      {reason === '' ? null : <SlotNote>{reason}</SlotNote>}
      {canEdit ? <div className="mt-3">{retry(false)}</div> : null}
    </SlotFrame>
  )
}

const START_HINT = '仅用拆解文字生成一条视频，与原片对照可检查拆解是否完整'

type StartTestButtonProps = {
  /** 拆解完成了没有。 */
  ready: boolean
  /** 原片的比例量出来了没有。 */
  measured: boolean
  starting: boolean
  onStart: () => void
}

/** 「试生成」：点了之后画面一分为二，与原片并排。 */
export function StartTestButton({ ready, measured, starting, onStart }: StartTestButtonProps) {
  const [open, setOpen] = useState(false)
  const blocked = !ready || !measured
  return (
    <TooltipRoot onOpenChange={setOpen} open={open}>
      <TooltipTrigger
        asChild
        onClick={(event) => {
          if (!blocked) return
          event.preventDefault()
          setOpen(true)
        }}
      >
        <Button
          aria-disabled={blocked ? true : undefined}
          leadingIcon="video"
          loading={starting}
          onClick={() => {
            if (!blocked) onStart()
          }}
          size="md"
          variant="tonal"
        >
          试生成
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {ready ? `${START_HINT} · ${TEST_MODEL_LABEL}` : '拆解尚未完成，无法试生成'}
      </TooltipContent>
    </TooltipRoot>
  )
}

function SlotFrame({
  poster,
  role,
  children,
}: {
  poster: string | undefined
  role?: 'status' | 'alert'
  children: ReactNode
}) {
  return (
    <div className="library-window-screen">
      {poster === undefined ? null : (
        <img alt="" aria-hidden className="library-window-backdrop" src={poster} />
      )}
      <ScreenLabel label="试生成" />
      <div
        className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-6 pt-14 pb-6 text-center text-on-scrim max-md:px-3 max-md:pt-11 max-md:pb-3"
        role={role}
      >
        {children}
      </div>
    </div>
  )
}

function SlotIcon({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="library-window-glass mb-1.5 inline-grid size-11 place-items-center rounded-full max-md:size-9"
    >
      {children}
    </span>
  )
}

function SlotTitle({ children }: { children: ReactNode }) {
  return <p className="text-body font-semibold">{children}</p>
}

function SlotNote({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p
      className="max-w-[17em] text-caption text-balance break-words text-on-scrim/72 max-md:text-label"
      id={id}
    >
      {children}
    </p>
  )
}

function RunningTitle({ since }: { since: string }) {
  const elapsed = useElapsed(since)
  return (
    <SlotTitle>
      试生成中 · <span className="tabular-nums">{elapsed}</span>
    </SlotTitle>
  )
}

function GlassRetry({
  compact,
  disabled,
  starting,
  onClick,
}: {
  compact: boolean
  disabled: boolean
  starting: boolean
  onClick: () => void
}) {
  return (
    <button
      className={cn(
        'library-window-glass inline-flex cursor-pointer items-center gap-1.5 rounded-sm ui-focus',
        compact
          ? 'h-7 px-2.5 text-label font-medium max-md:w-7 max-md:justify-center max-md:p-0'
          : 'h-(--control-height-md) pr-3.5 pl-3 text-body-sm font-medium',
      )}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {starting ? (
        <Icon className="animate-spin" decorative name="loading" size="sm" />
      ) : (
        <Icon decorative name="refresh" size="sm" />
      )}
      <span className={compact ? 'max-md:sr-only' : undefined}>重新试生成</span>
    </button>
  )
}
