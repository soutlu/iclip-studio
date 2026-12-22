import { useCallback, useState } from 'react'
import { Icon } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { cn } from '@/shared/lib/utils'
import { FilterBarRoot } from '@/shared/ui/filter-bar'
import type { LibraryTag, TagIndex } from '../library-tags'
import { LibraryTagFilter } from './library-tag-filters'

const COVER_WIDTH = 120

type CategoryTilesProps = {
  index: TagIndex
  dimension: LibraryTag
  value: readonly string[]
  onChange: (tags: string[]) => void
}

/** 品类磁贴：按条数从多到少排，一行放得下几个就排几个，其余的在行尾的下拉里选。 */
export function CategoryTiles({ index, dimension, value, onChange }: CategoryTilesProps) {
  const tiles = dimension.children.filter((tag) => tag.count > 0).sort((a, b) => b.count - a.count)
  const [fitting, setFitting] = useState(tiles.length)
  const observeRow = useCallback((row: HTMLDivElement | null) => {
    if (row === null) return
    const observer = new ResizeObserver(() => {
      const fits = [...row.children].filter(
        (tile) =>
          tile instanceof HTMLElement && tile.offsetLeft + tile.offsetWidth <= row.clientWidth,
      )
      setFitting(fits.length)
    })
    observer.observe(row)
    return () => observer.disconnect()
  }, [])

  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((picked) => picked !== id) : [...value, id])

  return (
    <FilterBarRoot className="-mx-1.5 mb-5 flex-nowrap gap-1">
      <div
        aria-label={dimension.name}
        className="relative flex min-w-0 gap-1 overflow-hidden"
        // 磁贴变了就重新量一遍放得下几个
        key={tiles.map((tag) => `${tag.name}${tag.count}`).join()}
        ref={observeRow}
        role="group"
      >
        {tiles.map((tag, order) => (
          <CategoryTile
            hidden={order >= fitting}
            key={tag.id}
            onToggle={() => toggle(tag.id)}
            selected={value.includes(tag.id)}
            tag={tag}
          />
        ))}
      </div>
      <div className="shrink-0">
        <LibraryTagFilter dimension={dimension} index={index} onChange={onChange} value={value} />
      </div>
    </FilterBarRoot>
  )
}

function CategoryTile({
  tag,
  selected,
  hidden,
  onToggle,
}: {
  tag: LibraryTag
  selected: boolean
  hidden: boolean
  onToggle: () => void
}) {
  const cover =
    tag.latestVideoUrl === null ? undefined : videoSnapshotUrl(tag.latestVideoUrl, COVER_WIDTH)
  return (
    <button
      aria-pressed={selected}
      className={cn(
        'flex shrink-0 ui-state cursor-pointer items-center gap-2.5 rounded-md ui-focus-row p-1.5 pr-3 text-left ui-focus',
        selected && 'bg-state-active',
        hidden && 'invisible',
      )}
      onClick={onToggle}
      type="button"
    >
      <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-sm bg-surface-container text-on-surface-faint">
        {cover === undefined ? (
          <Icon decorative name="tag" size="md" />
        ) : (
          <img alt="" className="size-full object-cover" src={cover} />
        )}
      </span>
      <span>
        <span className="block text-ui font-medium whitespace-nowrap">{tag.name}</span>
        <span className="block text-body-sm text-on-surface-faint tabular-nums">{tag.count}</span>
      </span>
    </button>
  )
}
