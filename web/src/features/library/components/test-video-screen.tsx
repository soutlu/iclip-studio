import type { ReactNode, Ref } from 'react'
import { Icon } from '@/shared/icons'
import { videoModelShortName } from '@/shared/lib/video-model-support'
import { useElapsed } from '@/shared/ui/media-preview'
import { testOutcomeOf, type TestVideo } from '../references.api'
import { WindowVideo } from './library-window'

type ScreenLabelProps = {
  label: string
  meta?: string | undefined
  note?: ReactNode
}

/** 两幅画面并排时叠在左上角的名字。 */
export function ScreenLabel({ label, meta, note }: ScreenLabelProps) {
  return (
    <div className="layer-local-1 pointer-events-none absolute inset-x-3 top-3 flex flex-col items-start gap-1.5 max-md:inset-x-2 max-md:top-2">
      <p className="library-window-glass flex h-7 items-center rounded-sm px-2.5 text-label font-medium whitespace-nowrap">
        {label}
        {meta === undefined ? null : (
          <span className="ml-1 font-normal text-on-scrim/72 max-md:hidden">· {meta}</span>
        )}
      </p>
      {note}
    </div>
  )
}

type TestVideoScreenProps = {
  testVideo: TestVideo
  poster: string | undefined
  /** 失败后用同一个模型再生成一次；只读时不给。 */
  onRetry: (() => void) | undefined
  retryDisabled: boolean
  onExpand: (url: string, at: number) => void
  playerRef: Ref<HTMLVideoElement>
}

/** 与原片并排的一次试生成：进行中、失败或生成好的视频。 */
export function TestVideoScreen({
  testVideo,
  poster,
  onRetry,
  retryDisabled,
  onExpand,
  playerRef,
}: TestVideoScreenProps) {
  const outcome = testOutcomeOf(testVideo)
  const meta = [videoModelShortName(testVideo.model), testVideo.resolution]
    .filter((part) => part !== null)
    .join(' ')

  if (outcome.kind === 'ready') {
    const { url } = outcome
    return (
      <WindowVideo
        label="试生成"
        onExpand={(at) => onExpand(url, at)}
        playerRef={playerRef}
        src={url}
      >
        <ScreenLabel
          label="试生成"
          meta={meta}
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

  if (outcome.kind === 'running')
    return (
      <SlotFrame meta={meta} poster={poster} role="status">
        <SlotIcon>
          <Icon className="animate-spin" decorative name="spinner" size="md" />
        </SlotIcon>
        <RunningTitle since={testVideo.createdAt} />
        <SlotNote>关闭详情不影响生成</SlotNote>
      </SlotFrame>
    )

  return (
    <SlotFrame meta={meta} poster={poster} role="alert">
      <SlotIcon>
        <Icon className="text-error" decorative name="alert" size="md" />
      </SlotIcon>
      <SlotTitle>试生成失败</SlotTitle>
      {outcome.reason === '' ? null : <SlotNote>{outcome.reason}</SlotNote>}
      {onRetry === undefined ? null : (
        <button
          className="library-window-glass mt-3 inline-flex h-(--control-height-md) cursor-pointer items-center gap-1.5 rounded-sm pr-3.5 pl-3 text-body-sm font-medium ui-focus"
          disabled={retryDisabled}
          onClick={onRetry}
          type="button"
        >
          <Icon decorative name="refresh" size="sm" />
          重新试生成
        </button>
      )}
    </SlotFrame>
  )
}

function SlotFrame({
  meta,
  poster,
  role,
  children,
}: {
  meta: string
  poster: string | undefined
  role: 'status' | 'alert'
  children: ReactNode
}) {
  return (
    <div className="library-window-screen">
      {poster === undefined ? null : (
        <img alt="" aria-hidden className="library-window-backdrop" src={poster} />
      )}
      <ScreenLabel label="试生成" meta={meta} />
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

function SlotNote({ children }: { children: ReactNode }) {
  return (
    <p className="max-w-[17em] text-caption text-balance break-words text-on-scrim/72 max-md:text-label">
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
