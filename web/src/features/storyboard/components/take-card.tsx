import { useRef } from 'react'
import { Icon } from '@/shared/icons'
import { formatShortTime } from '@/shared/lib/date-time'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { videoModelShortName } from '@/shared/lib/video-model-support'
import { formatDuration } from '@/shared/ui/media-preview'
import { qualityLabelOf, type Take } from '../takes'
import { DRAFT_LABEL } from '../video-generation-options'
import { useElapsed } from '@/shared/ui/media-preview'
import { useScrollFade } from './use-scroll-fade'

const POSTER_WIDTH = 640

const STATE_TEXT = { completed: '', failed: '，生成失败', running: '，生成中' } as const

type TakeCardProps = {
  take: Take
  size: { width: number; height: number }
  now: Date
  selected: boolean
  onSelect: () => void
  onHover: (hovered: boolean) => void
}

export function TakeCard({ now, onHover, onSelect, selected, size, take }: TakeCardProps) {
  const { job } = take
  const time = formatShortTime(job.createdAt, now)
  const label = take.model === undefined ? qualityLabelOf(take) : videoModelShortName(take.model)
  return (
    <li className="storyboard-take-item">
      <button
        aria-label={`${time} 的素材片${STATE_TEXT[take.state]}`}
        aria-pressed={selected}
        className="storyboard-take ui-focus"
        data-state={take.state}
        onClick={onSelect}
        onPointerEnter={() => onHover(true)}
        onPointerLeave={() => onHover(false)}
        style={{ height: size.height, width: size.width }}
        type="button"
      >
        {take.state === 'running' ? (
          <RunningFace since={job.createdAt} />
        ) : take.state === 'failed' ? (
          <span className="storyboard-take-center text-error">
            <Icon decorative name="alert" size="md" />
          </span>
        ) : (
          <CompletedFace url={take.outputUrl} />
        )}
        {label === undefined ? null : <TakeLabel text={label} />}
        {take.editCount > 0 ? (
          <span
            aria-label={`编辑过 ${take.editCount} 次`}
            className="storyboard-take-pill storyboard-take-edits"
            role="img"
          >
            <Icon decorative name="edit-video" size="xs" />
            {take.editCount}
          </span>
        ) : take.draft ? (
          <span className="storyboard-take-pill storyboard-take-draft">{DRAFT_LABEL}</span>
        ) : null}
        {take.durationSeconds === undefined ? null : (
          <span className="storyboard-take-pill storyboard-take-duration">
            {formatDuration(take.durationSeconds)}
          </span>
        )}
      </button>
      <time className="storyboard-take-time" dateTime={job.createdAt}>
        {time}
      </time>
    </li>
  )
}

/** 左上角标：模型短名或画质；不认识的长 id 放不下时右端渐隐。 */
function TakeLabel({ text }: { text: string }) {
  const textRef = useRef<HTMLSpanElement | null>(null)
  const { fade } = useScrollFade(textRef)
  return (
    <span className="storyboard-take-pill storyboard-take-label">
      <span
        className="storyboard-take-label-text storyboard-scroll-fade"
        data-fade={fade}
        ref={textRef}
      >
        {text}
      </span>
    </span>
  )
}

function CompletedFace({ url }: { url: string | undefined }) {
  const poster = url === undefined ? undefined : videoSnapshotUrl(url, POSTER_WIDTH)
  return (
    <>
      {poster === undefined ? null : (
        <img
          alt="生成的视频封面"
          className="absolute inset-0 size-full object-contain"
          decoding="async"
          loading="lazy"
          src={poster}
        />
      )}
      <span className="storyboard-take-veil" />
    </>
  )
}

function RunningFace({ since }: { since: string }) {
  const elapsed = useElapsed(since)
  return (
    <>
      <span className="storyboard-take-shine" />
      <span className="storyboard-take-center">
        <Icon className="animate-spin" decorative name="spinner" size="md" />
        {elapsed}
      </span>
    </>
  )
}
