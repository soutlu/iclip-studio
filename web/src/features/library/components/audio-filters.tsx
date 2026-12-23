import {
  AUDIO_FILTER_VALUES,
  AUDIO_KIND_FILTERS,
  AUDIO_KINDS,
  type AudioFilterKey,
} from '@/shared/api/reference-audios'
import { AUDIO_FILTER_LABELS, AUDIO_KIND_LABELS, audioFilterOptions } from '@/shared/ui/audition'
import { ChipGroup, FILTER_BUTTON_CLASS, FilterChip } from '@/shared/ui/chip'
import { FilterBarRoot, MultiPickerFilter } from '@/shared/ui/filter-bar'
import {
  useReferenceAudioFilters,
  type ReferenceAudioScope,
  type ReferenceAudioTab,
} from '../reference-audios.api'

const TABS: readonly ReferenceAudioTab[] = [...AUDIO_KINDS, 'all']

const TAB_LABELS: Readonly<Record<ReferenceAudioTab, string>> = {
  ...AUDIO_KIND_LABELS,
  all: '全部',
}

type AudioFiltersProps = {
  scope: ReferenceAudioScope
  onScopeChange: (next: ReferenceAudioScope) => void
  /** 清掉关键词和属性筛选；没有筛选时不给，按钮随之不显示。 */
  onClear: (() => void) | undefined
}

/** 音频库的筛选行：子类切换（带条数）和当前子类的属性，每项可多选；第一项直接铺开，其余收进下拉。 */
export function AudioFilters({ scope, onScopeChange, onClear }: AudioFiltersProps) {
  const filters = useReferenceAudioFilters()
  const countOf = (tab: ReferenceAudioTab) => {
    const kinds = filters.data?.audioKinds
    if (kinds === undefined) return undefined
    return kinds
      .filter((each) => tab === 'all' || each.audioKind === tab)
      .reduce((sum, each) => sum + each.count, 0)
  }
  const keys: readonly AudioFilterKey[] = scope.kind === 'all' ? [] : AUDIO_KIND_FILTERS[scope.kind]
  const [first, ...rest] = keys
  const pick = (key: AudioFilterKey, picked: readonly string[]) =>
    onScopeChange({
      ...scope,
      traits: {
        ...scope.traits,
        [key]: AUDIO_FILTER_VALUES[key].filter((value) => picked.includes(value)),
      },
    })

  return (
    <FilterBarRoot className="audio-filters gap-1">
      <ChipGroup
        aria-label="音频类型"
        className="mr-2"
        onValueChange={(value) => {
          const kind = TABS.find((each) => each === value)
          // 切换子类时清掉属性筛选，关键词留着
          if (kind !== undefined) onScopeChange({ kind, q: scope.q, traits: {} })
        }}
        type="single"
        value={scope.kind}
        variant="segmented"
      >
        {TABS.map((tab) => {
          const count = countOf(tab)
          return (
            <FilterChip key={tab} value={tab} variant="segmented">
              {TAB_LABELS[tab]}
              {count === undefined ? null : (
                <span className="font-normal text-on-surface-faint tabular-nums">{count}</span>
              )}
            </FilterChip>
          )
        })}
      </ChipGroup>
      {first === undefined ? null : (
        <ChipGroup
          aria-label={AUDIO_FILTER_LABELS[first].name}
          className="mr-2"
          onValueChange={(picked) => pick(first, picked)}
          type="multiple"
          value={[...(scope.traits[first] ?? [])]}
        >
          {audioFilterOptions(first).map((option) => (
            <FilterChip key={option.id} value={option.id}>
              {option.label}
            </FilterChip>
          ))}
        </ChipGroup>
      )}
      {rest.map((key) => (
        <MultiPickerFilter
          id={key}
          key={key}
          noun={AUDIO_FILTER_LABELS[key].name}
          onChange={(picked) => pick(key, picked)}
          options={audioFilterOptions(key)}
          value={scope.traits[key] ?? []}
          width="w-48"
        />
      ))}
      {onClear === undefined ? null : (
        <button className={FILTER_BUTTON_CLASS} onClick={onClear} type="button">
          清除
        </button>
      )}
    </FilterBarRoot>
  )
}
