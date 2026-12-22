import { useMediaDownload } from '@/shared/api/media-download'
import { Icon } from '@/shared/icons'
import { formatDuration } from '@/shared/lib/duration'
import { compactCount, countText } from '@/shared/publications'
import { filmTitleOf, type WholeFilm } from '../whole-films.api'
import { WallAction, WallCard } from './wall-card'
import { WallByline, WallTitle } from './wall-caption'

/** 10 倍及以上取整，以下保留一位小数。 */
const multipleText = (multiple: number) => {
  const rounded = multiple.toFixed(1)
  return `${Number(rounded) >= 10 ? Math.round(multiple) : rounded} 倍`
}

type FilmCardProps = {
  film: WholeFilm
  width: number
  /** 封面左上角显示播放是账号平时的多少倍；算不出倍数的不显示。 */
  showMultiple: boolean
  onOpen: () => void
  onAuthor: (userName: string) => void
}

/** 成片卡，成片与爆款素材共用；悬停时画面底部写需求单编号、版本与文件名。 */
export function FilmCard({ film, width, showMultiple, onOpen, onAuthor }: FilmCardProps) {
  const { download, downloading } = useMediaDownload()
  const title = filmTitleOf(film)
  const views = film.performance?.views
  const multiple = film.performance?.multiple ?? null
  const seconds = film.durationMs === null ? null : film.durationMs / 1000
  return (
    <WallCard
      actions={
        <WallAction
          aria-busy={downloading}
          disabled={downloading}
          icon={downloading ? 'loading' : 'download'}
          label={downloading ? '正在准备下载…' : '下载视频'}
          onClick={() => void download(film.url, film.fileName, film.fileName)}
        />
      }
      badges={
        showMultiple && multiple !== null ? (
          <span className="library-card-badge" title="播放是该账号平时的倍数">
            {multipleText(multiple)}
          </span>
        ) : undefined
      }
      cardId={film.taskId}
      label={title}
      note={
        <>
          <p>
            #{film.taskNumber} · V{film.version}
          </p>
          <p className="break-all">{film.fileName}</p>
        </>
      }
      onOpen={onOpen}
      openLabel={`查看成片：${title}`}
      seconds={seconds}
      shots={[]}
      videoUrl={film.url}
      width={width}
    >
      <WallTitle twoLines>{title}</WallTitle>
      <WallByline
        at={film.deliveredAt}
        author={film.userName}
        itemNoun="成片"
        onAuthor={onAuthor}
        trailing={
          views === undefined ? (
            seconds === null ? undefined : (
              formatDuration(seconds)
            )
          ) : (
            <span
              aria-label={`播放 ${countText(views)}`}
              className="inline-flex items-center gap-1 font-medium text-on-surface"
              role="img"
              title={`播放 ${countText(views)}`}
            >
              <Icon decorative name="play" size="xs" />
              {compactCount(views)}
            </span>
          )
        }
      />
    </WallCard>
  )
}
