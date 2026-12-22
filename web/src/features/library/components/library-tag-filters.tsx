import { cn } from '@/shared/lib/utils'
import { MultiPickerFilter } from '@/shared/ui/filter-bar'
import {
  dimensionEntriesOf,
  replaceDimensionTags,
  TAG_SEARCHABLE_FROM,
  tagOptionsOf,
  type LibraryTag,
  type TagIndex,
} from '../library-tags'

type LibraryTagFilterProps = {
  index: TagIndex
  dimension: LibraryTag
  value: readonly string[]
  onChange: (tags: string[]) => void
}

/** 一个标签维度的多选筛选；要放在 `FilterBarRoot` 里。 */
export function LibraryTagFilter({ index, dimension, value, onChange }: LibraryTagFilterProps) {
  const options = tagOptionsOf(dimension)
  const nested = options.some((option) => option.group)
  return (
    <MultiPickerFilter
      icon="tag"
      id={`tag-${dimension.id}`}
      noun={dimension.name}
      onChange={(ids) => onChange(replaceDimensionTags(index, value, dimension.id, ids))}
      options={options}
      searchable={options.length >= TAG_SEARCHABLE_FROM}
      value={dimensionEntriesOf(index, dimension.id, value).map((entry) => entry.id)}
      width={cn(nested ? 'w-80' : 'w-65', 'max-w-[calc(100vw-24px)]')}
    />
  )
}
