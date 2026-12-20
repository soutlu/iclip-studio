import { IconButton } from '@/shared/ui/button'

type PagerProps = {
  /** 本页第一条之前已经翻过的条数，第一页是 0；不知道本页排在第几条时为 null（出卡调用自带游标）。 */
  offset: number | null
  /** 本页的条数。 */
  count: number
  hasPrevious: boolean
  hasNext: boolean
  onPrevious: () => void
  onNext: () => void
  /** 正在读取时两个方向都不可用。 */
  disabled: boolean
}

/**
 * 放在卡片标题旁的翻页条：「‹ 21–26 ›」，范围按本页实际条数写，不写总数；不知道本页排在第几条时只留两个方向。
 * 只有一页时不翻页，只写「N 条」。
 */
export function Pager({
  count,
  disabled,
  hasNext,
  hasPrevious,
  offset,
  onNext,
  onPrevious,
}: PagerProps) {
  if (!hasPrevious && !hasNext) {
    return offset === null ? null : (
      <span className="text-label text-on-surface-muted tabular-nums">{count} 条</span>
    )
  }
  return (
    <nav aria-label="翻页" className="flex items-center gap-1">
      {/* 图标库里只有向下的折角，转个方向当左右 */}
      <IconButton
        className="rotate-90"
        disabled={disabled || !hasPrevious}
        label="上一页"
        name="expand"
        onClick={onPrevious}
        size="xs"
      />
      {offset === null ? null : (
        <span className="min-w-12 text-center text-label text-on-surface-variant tabular-nums">
          {offset + 1}–{offset + count}
        </span>
      )}
      <IconButton
        className="-rotate-90"
        disabled={disabled || !hasNext}
        label="下一页"
        name="expand"
        onClick={onNext}
        size="xs"
      />
    </nav>
  )
}
