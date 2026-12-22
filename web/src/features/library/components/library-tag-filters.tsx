import { cn } from '@/shared/lib/utils'
import { MultiPickerFilter } from '@/shared/ui/filter-bar'
import {
  dimensionEntriesOf,
  replaceDimensionTags,
  TAG_SEARCHABLE_FROM,
  tagOptionsOf,
  type TagIndex,
} from '../library-tags'

type LibraryTagFiltersProps = {
  index: TagIndex
  value: readonly string[]
  onChange: (tags: string[]) => void
  className: string
}

export function LibraryTagFilters({ index, value, onChange, className }: LibraryTagFiltersProps) {
  return index.dimensions.map((dimension) => {
    if (dimension.children.length === 0) return null
    const options = tagOptionsOf(dimension)
    const nested = options.some((option) => option.group)
    return (
      <MultiPickerFilter
        className={className}
        icon="tag"
        id={`tag-${dimension.id}`}
        key={dimension.id}
        noun={dimension.name}
        onChange={(ids) => onChange(replaceDimensionTags(index, value, dimension.id, ids))}
        options={options}
        searchable={options.length >= TAG_SEARCHABLE_FROM}
        value={dimensionEntriesOf(index, dimension.id, value).map((entry) => entry.id)}
        width={cn(nested ? 'w-80' : 'w-65', 'max-w-[calc(100vw-24px)]')}
      />
    )
  })
}
