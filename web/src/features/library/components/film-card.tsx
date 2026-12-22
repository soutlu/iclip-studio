import { Icon } from '@/shared/icons'
import { compactCount, countText } from '@/shared/publications'
import { filmTitleOf, type WholeFilm } from '../whole-films.api'
import { CardByline } from './card-byline'
import { PlaceholderRatioCard } from './placeholder-ratio-card'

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

/** 成片卡，成片与爆款素材共用。 */
export function FilmCard({ film, width, showMultiple, onOpen, onAuthor }: FilmCardProps) {
  const title = filmTitleOf(film)
  const views = film.performance?.views
  const multiple = film.performance?.multiple ?? null
  return (
    <PlaceholderRatioCard
      badges={
        <div className="pointer-events-none absolute top-2 left-2 flex gap-1.5">
          {showMultiple && multiple !== null ? (
            <span className="library-card-badge">{multipleText(multiple)}</span>
          ) : null}
          <span className="library-card-badge">
            #{film.taskNumber} · V{film.version}
          </span>
        </div>
      }
      cardId={film.taskId}
      label={title}
      onOpen={onOpen}
      openLabel={`查看成片：${title}`}
      videoUrl={film.url}
      width={width}
    >
      <h3 className="line-clamp-2 text-body font-medium">{title}</h3>
      <p className="mt-0.5 truncate text-body-sm text-on-surface-variant" title={film.fileName}>
        {film.fileName}
      </p>
      <CardByline
        at={film.deliveredAt}
        author={film.userName}
        itemNoun="成片"
        onAuthor={onAuthor}
        trailing={
          views === undefined ? undefined : (
            <span
              aria-label={`播放 ${countText(views)}`}
              className="ml-auto inline-flex shrink-0 items-center gap-1 tabular-nums"
              title={`播放 ${countText(views)}`}
            >
              <Icon decorative name="play" size="xs" />
              {compactCount(views)}
            </span>
          )
        }
      />
    </PlaceholderRatioCard>
  )
}
