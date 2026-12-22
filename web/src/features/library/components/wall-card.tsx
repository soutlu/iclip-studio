import {
  useEffect,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import {
  measuredRatioOf,
  PLACEHOLDER_VIDEO_RATIO,
  rememberRatio,
  snapshotWidthFor,
} from '../library-layout'
import type { LibraryShot } from '../library-shots'
import { cardOpenerProps } from './card-focus'
import { useSkim } from './use-skim'

type WallCardProps = {
  cardId: string
  label: string
  openLabel: string
  videoUrl: string
  width: number
  /** 已知的画幅（宽 / 高）；不给时等封面读出来再定。 */
  ratio?: number
  seconds: number | null
  shots: readonly LibraryShot[]
  /** 搜索命中的那一镜：封面换成它，点开从它播起。 */
  hit?: number | null
  /** 不划看时封面取哪一秒。 */
  coverAt?: number
  /** 没有逐镜描述的视频，悬停时画面底部写的说明。 */
  note?: ReactNode
  /** 这一条底下还有别的版本，封面后面露出两层边。 */
  stacked?: boolean
  badges?: ReactNode
  /** 悬停时右上角的操作，用 `WallAction`。 */
  actions?: ReactNode
  /** `startAt` 是要从哪一秒播起；不指定时是 null。 */
  onOpen: (startAt: number | null) => void
  children: ReactNode
}

/** 资料库瀑布流里的一张视频卡：封面，悬停按镜头划看，下面是标题与署名。 */
export function WallCard({
  cardId,
  label,
  openLabel,
  videoUrl,
  width,
  ratio,
  seconds,
  shots,
  hit = null,
  coverAt = 0,
  note,
  stacked = false,
  badges,
  actions,
  onOpen,
  children,
}: WallCardProps) {
  const { active, barsRef, handlers, index, videoHandlers, videoRef, videoShown } = useSkim(
    seconds,
    shots,
  )
  const [measured, setMeasured] = useState(() => measuredRatioOf(videoUrl))
  const [posterState, setPosterState] = useState<'loading' | 'loaded' | 'failed'>('loading')

  const hitShot = hit === null ? undefined : shots[hit]
  const skimmedShot = active ? shots[index] : undefined
  const poster =
    width > 0
      ? videoSnapshotUrl(
          videoUrl,
          snapshotWidthFor(width, window.devicePixelRatio || 1),
          (videoShown ? undefined : skimmedShot?.frameAt) ?? hitShot?.frameAt ?? coverAt,
        )
      : null

  return (
    <article aria-label={label} className="library-card flex flex-col">
      <div className={cn('relative', stacked && 'library-card-stack')}>
        <div
          className="library-card-media"
          data-skimming={active || undefined}
          style={{ aspectRatio: ratio ?? measured ?? PLACEHOLDER_VIDEO_RATIO }}
          {...handlers}
        >
          {poster === null ? null : poster === undefined || posterState === 'failed' ? (
            <span className="absolute inset-0 grid place-items-center text-on-surface-faint">
              <Icon decorative name="video" size="xl" />
            </span>
          ) : (
            <img
              alt=""
              className={cn(
                'library-card-poster absolute inset-0 size-full object-cover',
                posterState === 'loaded' && 'library-card-poster-loaded',
              )}
              decoding="async"
              draggable={false}
              loading="lazy"
              onError={() => {
                if (posterState === 'loading') setPosterState('failed')
              }}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (ratio === undefined && naturalWidth > 0 && naturalHeight > 0) {
                  rememberRatio(videoUrl, naturalWidth / naturalHeight)
                  setMeasured(naturalWidth / naturalHeight)
                }
                setPosterState('loaded')
              }}
              src={poster}
            />
          )}
          {active ? (
            <SkimVideo
              {...videoHandlers}
              className={cn('absolute inset-0 size-full object-cover', !videoShown && 'opacity-0')}
              src={videoUrl}
              videoRef={videoRef}
            />
          ) : null}
          <button
            aria-label={openLabel}
            className="absolute inset-0 cursor-pointer rounded-sm ui-focus"
            {...cardOpenerProps(cardId)}
            onClick={() => onOpen(hitShot?.start ?? null)}
            type="button"
          />
          <div className="library-card-veil">
            <div className="library-card-note">{shots[index]?.text || note}</div>
            {shots.length === 0 ? null : (
              // 只给鼠标用的捷径；键盘和读屏在详情的镜头列表里选
              <button
                aria-label={`从镜头 ${index + 1} 播放`}
                className="library-card-shots"
                onClick={() => onOpen(skimmedShot?.start ?? null)}
                tabIndex={-1}
                type="button"
              >
                <span className="flex w-full gap-0.5" ref={barsRef}>
                  {shots.map((shot) => (
                    <span
                      className="library-card-shot"
                      key={shot.start}
                      style={{ flexGrow: shot.end - shot.start }}
                    />
                  ))}
                </span>
              </button>
            )}
          </div>
          {badges === undefined ? null : (
            <div className="pointer-events-none absolute top-2 left-2 flex gap-1.5">{badges}</div>
          )}
          {actions === undefined ? null : <div className="library-card-actions">{actions}</div>}
        </div>
      </div>
      <div className="pt-2.5">{children}</div>
    </article>
  )
}

function SkimVideo({
  videoRef,
  ...props
}: ComponentPropsWithoutRef<'video'> & { videoRef: RefObject<HTMLVideoElement | null> }) {
  // 卸载时放掉地址，浏览器才会停止下载
  useEffect(() => {
    const video = videoRef.current
    return () => {
      if (video === null) return
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [videoRef])

  return (
    <video
      aria-hidden="true"
      loop
      muted
      playsInline
      preload="auto"
      ref={videoRef}
      tabIndex={-1}
      {...props}
    />
  )
}

type WallActionProps = Omit<ComponentPropsWithoutRef<'button'>, 'aria-label' | 'children'> & {
  icon: IconName
  label: string
  /** 写在图标后面的字；卡片窄时收起，只留图标。 */
  text?: string
}

/** 封面右上角悬停才出现的小按钮。 */
export function WallAction({ icon, label, text, ...props }: WallActionProps) {
  return (
    <button
      aria-label={label}
      className="library-card-action"
      title={label}
      type="button"
      {...props}
    >
      <Icon decorative name={icon} size="sm" />
      {text === undefined ? null : <span className="library-card-action-text">{text}</span>}
    </button>
  )
}
