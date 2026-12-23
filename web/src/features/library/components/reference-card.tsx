import { useNavigate } from '@tanstack/react-router'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { formatDuration } from '@/shared/lib/duration'
import { PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import { hitShotOf, referenceShotsOf } from '../library-shots'
import type { TagIndex } from '../library-tags'
import { referenceProgressOf, referenceTitleOf, type ReferenceProgress } from '../reference-labels'
import type { PendingUpload } from '../reference-upload'
import type { ReferenceItem, TestVideoStatus } from '../references.api'
import { WallAction, WallCard } from './wall-card'
import { WallByline, WallHitLine, WallTitle } from './wall-caption'

type ReferenceCardProps = {
  item: ReferenceItem
  tags: TagIndex
  /** 当前搜索词，用来找出命中的镜头。 */
  q: string
  width: number
  onOpen: (id: string, startAt: number | null) => void
  onAuthor: (userName: string) => void
}

export function ReferenceCard({ item, tags, q, width, onOpen, onAuthor }: ReferenceCardProps) {
  const navigate = useNavigate()
  const title = referenceTitleOf(item, tags)
  const progress = referenceProgressOf(item)
  const shots = referenceShotsOf(item)
  const hit = hitShotOf(shots, q)
  const hitShot = hit === null ? undefined : shots[hit]
  const seconds = shots.at(-1)?.end ?? null
  // 有标签名时进度写在行尾，没有时占标题的位置
  const progressAsTitle = progress !== null && title.kind !== 'tags'

  return (
    <WallCard
      actions={
        item.breakdownStatus === 'completed' ? (
          <WallAction
            icon="edit-image"
            label="做同款"
            onClick={() => void navigate({ search: { reference: item.id }, to: '/' })}
            text="做同款"
          />
        ) : undefined
      }
      badges={
        item.testVideoStatus === null ? undefined : <TestBadge status={item.testVideoStatus} />
      }
      cardId={item.id}
      coverAt={shots[0]?.frameAt ?? 0}
      hit={hit}
      label={title.text}
      onOpen={(startAt) => onOpen(item.id, startAt)}
      openLabel={`查看详情：${title.text}`}
      seconds={seconds}
      shots={shots}
      videoUrl={item.videoUrl}
      width={width}
    >
      {progressAsTitle ? (
        <h3 className="flex h-4.5 items-center text-ui font-medium">
          <Progress progress={progress} />
        </h3>
      ) : (
        <WallTitle faint={title.kind === 'untagged'}>{title.text}</WallTitle>
      )}
      {hitShot === undefined ? (
        <WallByline
          at={item.createdAt}
          author={item.userName}
          itemNoun="参考视频"
          onAuthor={onAuthor}
          trailing={
            progress !== null && !progressAsTitle ? (
              <Progress progress={progress} />
            ) : seconds === null ? undefined : (
              formatDuration(seconds)
            )
          }
        />
      ) : (
        <WallHitLine q={q} shot={hitShot} />
      )}
    </WallCard>
  )
}

const TEST_BADGES: Record<TestVideoStatus, { icon: IconName; text: string }> = {
  completed: { icon: 'video', text: '试生成' },
  failed: { icon: 'alert', text: '试生成失败' },
  running: { icon: 'spinner', text: '试生成中' },
}

function TestBadge({ status }: { status: TestVideoStatus }) {
  const { icon, text } = TEST_BADGES[status]
  return (
    <span aria-label={text} className="library-card-badge" role="img">
      <Icon
        className={cn(status === 'running' && 'animate-spin')}
        decorative
        name={icon}
        size="xs"
      />
      <span className="library-card-badge-text">{text}</span>
    </span>
  )
}

function Progress({ progress: { label, tone } }: { progress: ReferenceProgress }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5',
        tone === 'failed' ? 'text-error' : 'text-on-surface-variant',
      )}
    >
      {tone === 'busy' ? (
        <Icon className="animate-spin" decorative name="spinner" size="xs" />
      ) : null}
      {label}
    </span>
  )
}

export function UploadingCard({ upload }: { upload: PendingUpload }) {
  const percent = Math.round(upload.progress * 100)
  return (
    <article aria-label={`正在上传：${upload.name}`} className="library-card flex flex-col">
      <div className="library-card-media" style={{ aspectRatio: PLACEHOLDER_VIDEO_RATIO }}>
        <span className="absolute inset-0 grid place-items-center text-on-surface-faint">
          <Icon decorative name="video" size="xl" />
        </span>
        <div
          aria-label={`${upload.name} 上传进度`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          className="absolute inset-x-2.5 bottom-2.5 h-[3px] overflow-hidden rounded-full bg-hairline"
          role="progressbar"
        >
          <div className="h-full bg-on-surface ui-motion-s" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="pt-2.5">
        <h3 className="text-ui font-medium text-on-surface-variant tabular-nums">
          上传中 {percent}%
        </h3>
        <p className="mt-0.5 truncate text-body-sm text-on-surface-faint" title={upload.name}>
          {upload.name}
        </p>
      </div>
    </article>
  )
}
