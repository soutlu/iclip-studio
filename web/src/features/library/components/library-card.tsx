import { aspectValueOf } from '@/shared/lib/aspect-ratio'
import { formatDuration } from '@/shared/lib/duration'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import type { LibraryVideo } from '../library.api'
import { cardTitleOf, durationSecondsOf } from '../library-media'
import { hitShotOf, takeShotsOf } from '../library-shots'
import { WallAction, WallCard } from './wall-card'
import { WallByline, WallHitLine, WallTitle } from './wall-caption'

type LibraryCardProps = {
  video: LibraryVideo
  /** 当前搜索词，用来找出命中的镜头。 */
  q: string
  width: number
  onAuthor: (userName: string) => void
  onOpen: (id: string, startAt: number | null) => void
}

export function LibraryCard({ video, q, width, onAuthor, onOpen }: LibraryCardProps) {
  const { face, take, groupCount, versionCount } = video
  const seconds = durationSecondsOf(face.durationMs, take)
  const shots = takeShotsOf(take, seconds)
  const hit = hitShotOf(shots, q)
  const hitShot = hit === null ? undefined : shots[hit]
  const title = cardTitleOf(video)
  const { copied, copy } = useCopyFeedback()
  const counts = [
    ...(groupCount > 1 ? [`${groupCount} 组`] : []),
    ...(versionCount > 1 ? [`${versionCount} 版`] : []),
  ].join(' · ')

  return (
    <WallCard
      actions={
        <WallAction
          icon={copied ? 'check' : 'copy'}
          label={copied ? '已复制完整提示词' : '复制完整提示词'}
          onClick={() => void copy(take.prompt)}
        />
      }
      badges={
        <>
          {face.kind === 'composite' ? <span className="library-card-badge">合成</span> : null}
          {counts === '' ? null : (
            <span className="library-card-badge library-card-on-hover">{counts}</span>
          )}
        </>
      }
      cardId={video.id}
      hit={hit}
      label={title}
      onOpen={(startAt) => onOpen(video.id, startAt)}
      openLabel={`查看详情：${title}`}
      ratio={aspectValueOf(take.aspectRatio)}
      seconds={seconds}
      shots={shots}
      stacked={counts !== ''}
      videoUrl={face.outputUrl}
      width={width}
    >
      <WallTitle>{title}</WallTitle>
      {hitShot === undefined ? (
        <WallByline
          at={face.finishedAt}
          author={video.userName}
          itemNoun="视频"
          onAuthor={onAuthor}
          trailing={seconds === null ? undefined : formatDuration(seconds)}
        />
      ) : (
        <WallHitLine q={q} shot={hitShot} />
      )}
    </WallCard>
  )
}
