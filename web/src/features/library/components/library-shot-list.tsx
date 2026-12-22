import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { formatClock } from '@/shared/lib/duration'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { formatSecond } from '../library-media'
import { shotIndexAt, type LibraryShot } from '../library-shots'

const THUMB_WIDTH = 176

export type ShotEntry = LibraryShot & {
  /** 这一镜前面的小标题，如它所在段落的名字。 */
  heading?: string | null
  /** 看得见的描述；不给时用 `text`。 */
  description?: ReactNode
  /** 展开后才显示的其他几栏。 */
  notes?: readonly { label: string; text: string }[]
}

const shotTime = (seconds: number): string => {
  const tenths = Math.round(seconds * 10)
  return `${formatClock(Math.floor(tenths / 10))}.${tenths % 10}`
}

type ShotListProps = {
  shots: readonly ShotEntry[]
  /** 截每一镜画面用的视频地址。 */
  videoUrl: string
  /** 正在放这条视频的播放器，列表跟着它走进度。 */
  playerRef: RefObject<HTMLVideoElement | null>
  onSeek: (seconds: number) => void
}

/** 视频的镜头列表：缩略图、时刻与描述，随播放标出放到哪一镜；点一镜就从那里放，并展开全文。 */
export function ShotList({ shots, videoUrl, playerRef, onSeek }: ShotListProps) {
  const listRef = useRef<HTMLOListElement>(null)
  const [expanded, setExpanded] = useState<number | null>(null)
  const [current, setCurrent] = useState(0)

  useEffect(() => {
    const video = playerRef.current
    const list = listRef.current
    if (video === null || list === null) return
    let frame = 0
    const paint = () => {
      const at = video.currentTime
      shots.forEach((shot, order) => {
        const passed = (at - shot.start) / Math.max(shot.end - shot.start, 0.1)
        list.children[order]?.setAttribute(
          'style',
          `--shot-passed: ${Math.min(Math.max(passed, 0), 1).toFixed(3)}`,
        )
      })
      setCurrent(shotIndexAt(shots, at))
    }
    const follow = () => {
      cancelAnimationFrame(frame)
      paint()
      if (!video.paused) frame = requestAnimationFrame(follow)
    }
    follow()
    const events = ['play', 'pause', 'seeked', 'timeupdate'] as const
    for (const event of events) video.addEventListener(event, follow)
    return () => {
      cancelAnimationFrame(frame)
      for (const event of events) video.removeEventListener(event, follow)
    }
  }, [playerRef, shots])

  return (
    <ol className="grid" ref={listRef}>
      {shots.map((shot, order) => {
        const thumb = videoSnapshotUrl(videoUrl, THUMB_WIDTH, shot.frameAt)
        const open = expanded === order
        const playing = current === order
        const notes = open ? (shot.notes ?? []) : []
        return (
          <li key={shot.start}>
            {shot.heading === undefined || shot.heading === null ? null : (
              <p className={cn('pb-1 text-label text-on-surface-faint', order > 0 && 'pt-4')}>
                {shot.heading}
              </p>
            )}
            <div className="library-shot-row">
              <button
                aria-current={playing ? 'step' : undefined}
                aria-expanded={open}
                aria-label={`镜头 ${order + 1}，${formatSecond(shot.start)} 秒起`}
                className={cn(
                  'flex w-full ui-state cursor-pointer gap-3 rounded-r-sm ui-focus-row py-2 pr-2.5 pl-4 text-left ui-focus',
                  open ? 'items-start' : 'items-center',
                )}
                onClick={() => {
                  setExpanded(open ? null : order)
                  onSeek(shot.start)
                }}
                type="button"
              >
                {thumb === undefined ? null : (
                  <span aria-hidden className="library-shot-thumb">
                    <img
                      alt=""
                      className="size-full object-cover"
                      loading="lazy"
                      onError={(event) => {
                        event.currentTarget.hidden = true
                      }}
                      src={thumb}
                    />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block text-caption text-on-surface-faint tabular-nums">
                    {shotTime(shot.start)}
                  </span>
                  <span
                    className={cn(
                      'text-body-sm text-pretty ui-motion-s',
                      open ? 'block' : 'line-clamp-2',
                      playing ? 'text-on-surface' : 'text-on-surface-variant',
                    )}
                  >
                    {shot.description ?? shot.text}
                  </span>
                </span>
              </button>
              {notes.length === 0 ? null : (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 pr-2.5 pb-3 pl-4 text-body-sm">
                  {notes.map(({ label, text }) => (
                    <div className="contents" key={label}>
                      <dt className="text-on-surface-faint">{label}</dt>
                      <dd className="break-words whitespace-pre-line text-on-surface-variant">
                        {text}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
