import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { formatClock } from '@/shared/lib/duration'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { hitExcerptOf, type LibraryShot } from '../library-shots'

type WallTitleProps = {
  children: string
  /** 没有标题可写时的占位说法，用弱化色。 */
  faint?: boolean
  /** 像文件名那样前半截都一样的长标题，写两行才分得清。 */
  twoLines?: boolean
}

export function WallTitle({ children, faint = false, twoLines = false }: WallTitleProps) {
  return (
    <h3
      className={cn(
        'text-ui font-medium',
        twoLines ? 'line-clamp-2 break-all' : 'truncate',
        faint && 'font-normal text-on-surface-faint',
      )}
      title={children}
    >
      {children}
    </h3>
  )
}

type WallBylineProps = {
  author: string | null
  /** 条目的叫法，用在「仅显示某人的…」里。 */
  itemNoun: string
  onAuthor?: ((userName: string) => void) | undefined
  at: string
  /** 行尾靠右的一项：时长、播放数或进度。 */
  trailing?: ReactNode
}

export function WallByline({ author, itemNoun, onAuthor, at, trailing }: WallBylineProps) {
  return (
    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-body-sm whitespace-nowrap text-on-surface-faint">
      {author === null ? null : onAuthor === undefined ? (
        <span className="truncate">{author}</span>
      ) : (
        <button
          className="min-w-0 cursor-pointer truncate rounded-xs underline-offset-2 ui-focus hover:text-on-surface hover:underline"
          onClick={() => onAuthor(author)}
          title={`仅显示 ${author} 的${itemNoun}`}
          type="button"
        >
          {author}
        </button>
      )}
      <span className="library-card-time shrink-0">{formatRelativeTime(at)}</span>
      {trailing === undefined ? null : (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 tabular-nums">
          {trailing}
        </span>
      )}
    </div>
  )
}

/** 搜索命中的一镜：时刻加命中处的一段描述，占两行。 */
export function WallHitLine({ shot, q }: { shot: LibraryShot; q: string }) {
  const { before, match, after } = hitExcerptOf(shot.text, q)
  return (
    <p className="mt-0.5 line-clamp-2 min-h-8 text-body-sm text-on-surface-variant">
      <time className="mr-1.5 text-on-surface-faint tabular-nums">{formatClock(shot.start)}</time>
      {before}
      <mark className="bg-transparent font-medium text-on-surface">{match}</mark>
      {after}
    </p>
  )
}
