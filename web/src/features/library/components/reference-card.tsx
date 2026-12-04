import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import type { TagIndex } from '../library-tags'
import { referenceProgressOf, referenceTitleOf } from '../reference-labels'
import type { PendingUpload } from '../reference-upload'
import type { ReferenceItem } from '../references.api'
import { AuthorAvatar } from './author-avatar'
import { CardByline } from './card-byline'
import { PlaceholderRatioCard } from './placeholder-ratio-card'

type ReferenceCardProps = {
  item: ReferenceItem
  tags: TagIndex
  width: number
  onOpen: (id: string) => void
  onAuthor: (userName: string) => void
}

export function ReferenceCard({ item, tags, width, onOpen, onAuthor }: ReferenceCardProps) {
  const title = referenceTitleOf(item, tags)
  return (
    <PlaceholderRatioCard
      badges={<StatusBadge item={item} />}
      cardId={item.id}
      label={title.text}
      onOpen={() => onOpen(item.id)}
      openLabel={`查看详情：${title.text}`}
      videoUrl={item.videoUrl}
      width={width}
    >
      {title.kind === 'waiting' ? (
        <TitleSkeleton />
      ) : (
        <h3
          className={cn(
            'truncate text-body',
            title.kind === 'untagged' ? 'text-on-surface-faint' : 'font-medium text-on-surface',
          )}
        >
          {title.text}
        </h3>
      )}
      <CardByline
        at={item.createdAt}
        author={item.userName}
        itemNoun="参考视频"
        onAuthor={onAuthor}
      />
    </PlaceholderRatioCard>
  )
}

function StatusBadge({ item }: { item: Pick<ReferenceItem, 'breakdownStatus' | 'tagStatus'> }) {
  const progress = referenceProgressOf(item)
  if (progress === null) return null
  return (
    <span className="library-card-badge pointer-events-none absolute top-2 left-2">
      {progress.tone === 'busy' ? (
        <Icon className="animate-spin" decorative name="spinner" size="xs" />
      ) : progress.tone === 'failed' ? (
        // 角标玻璃明暗都是深色；深色主题的 error-container 是暗红，换成同为浅红的 on-error-container
        <Icon
          className="text-error-container dark:text-on-error-container"
          decorative
          name="alert"
          size="xs"
        />
      ) : null}
      {progress.label}
    </span>
  )
}

/** 标题位的骨架条，占一行标题的高度，标签出来时卡片不跳。 */
function TitleSkeleton() {
  return (
    <div aria-hidden className="flex h-5 items-center">
      <span className="h-2 w-3/5 rounded-xs bg-surface-container motion-safe:animate-pulse" />
    </div>
  )
}

export function UploadingCard({
  upload,
  myUserName,
}: {
  upload: PendingUpload
  myUserName: string | null
}) {
  const percent = Math.round(upload.progress * 100)
  return (
    <article aria-label={`正在上传：${upload.name}`} className="library-card flex flex-col">
      <div
        className="library-card-media relative overflow-hidden rounded-md bg-surface-container-low"
        style={{ aspectRatio: PLACEHOLDER_VIDEO_RATIO }}
      >
        <span className="absolute inset-0 grid place-items-center text-on-surface-faint">
          <Icon decorative name="video" size="xl" />
        </span>
        <span className="library-card-badge pointer-events-none absolute top-2 left-2">
          上传中 {percent}%
        </span>
        <p className="absolute inset-x-3 bottom-4 truncate text-center text-caption text-on-surface-variant">
          {upload.name}
        </p>
        <div
          aria-label={`${upload.name} 上传进度`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          className="absolute inset-x-0 bottom-0 h-1 bg-surface-container-high"
          role="progressbar"
        >
          <div className="h-full bg-on-surface ui-motion-s" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="px-0.5 pt-2.5">
        <TitleSkeleton />
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-body-sm text-on-surface-variant">
          {myUserName === null ? null : (
            <span className="inline-flex min-w-0 items-center gap-1.5 py-0.5 pr-1.5">
              <AuthorAvatar className="size-4.5 text-caption" name={myUserName} />
              <span className="truncate">{myUserName}</span>
            </span>
          )}
          <span className="shrink-0 text-on-surface-faint">刚刚</span>
        </div>
      </div>
    </article>
  )
}
