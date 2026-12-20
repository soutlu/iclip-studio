import { IconButton } from '@/shared/ui/button'

type PagerProps = {
  /** 本页第一条之前的条数，第一页是 0；大于 0 时有上一页。 */
  offset: number
  /** 本页的条数。 */
  count: number
  /** 只有一页时写「N 条」或「N 张」的量词。 */
  unit: string
  hasNext: boolean
  onPrevious: () => void
  onNext: () => void
  /** 正在读取时两个方向都不可用。 */
  disabled: boolean
}

/**
 * 放在卡片标题旁的翻页条：「‹ 21–26 ›」，范围按本页实际条数写，不写总数；本页没有单时只留两个方向。
 * 只有一页时不翻页，只写「N 条」（量词由 `unit` 给）。
 */
export function Pager({ count, disabled, hasNext, offset, onNext, onPrevious, unit }: PagerProps) {
  const hasPrevious = offset > 0
  if (!hasPrevious && !hasNext) {
    return (
      <span className="text-label text-on-surface-muted tabular-nums">
        {count} {unit}
      </span>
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
      {count === 0 ? null : (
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
