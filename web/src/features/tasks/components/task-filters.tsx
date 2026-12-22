import { useState, type ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import {
  FilterBarRoot,
  FilterPopup,
  MultiPickerList,
  useFilterBar,
  type FilterOption,
} from '@/shared/ui/filter-bar'
import { BUSINESS_LINE_LABELS } from '../task-labels'
import {
  mayHoldAccepted,
  TASK_BUSINESS_LINES,
  useTaskFilterOptions,
  type TaskFilterOptions,
  type TaskListQuery,
} from '../tasks.api'
import { TaskAcceptedFilter } from './task-accepted-filter'

type FilterProps = {
  list: TaskListQuery
  onChange: (next: TaskListQuery) => void
}

// 业务线小块与下拉按钮同一副样子：没选描细线，选中描边加深、垫浅底
const FILTER_CLASS =
  'h-(--control-height-sm) rounded-sm border border-chip-border bg-transparent px-3 text-ui font-normal text-on-surface-variant'
const FILTER_ON_CLASS = 'border-on-surface bg-state-active font-semibold text-on-surface'

const FILTER_KINDS = ['brand', 'ct'] as const
type FilterKind = (typeof FILTER_KINDS)[number]
const FILTER_NAMES = { brand: '品牌', ct: 'CT' } satisfies Record<FilterKind, string>

const selectedOf = (list: TaskListQuery, kind: FilterKind): readonly string[] => {
  switch (kind) {
    case 'brand':
      return list.brandIds.map(String)
    case 'ct':
      return list.ctCodes
  }
}

const withSelected = (
  list: TaskListQuery,
  kind: FilterKind,
  ids: readonly string[],
): TaskListQuery => {
  switch (kind) {
    case 'brand':
      return { ...list, brandIds: ids.map(Number) }
    case 'ct':
      return { ...list, ctCodes: [...ids] }
  }
}

/** 表格上面的一行：筛选直接摆出来，右侧是 `children`。 */
export function TaskFilters({ children, list, onChange }: FilterProps & { children: ReactNode }) {
  const selected =
    list.accepted !== null ||
    list.businessLines.length > 0 ||
    FILTER_KINDS.some((kind) => selectedOf(list, kind).length > 0)
  return (
    <div className="task-filters flex items-start justify-between gap-4 py-3">
      <FilterBarRoot className="task-filter-bar min-w-0 gap-1.5">
        <ChipGroup
          aria-label="业务线"
          className="task-filter-lines gap-1.5"
          onValueChange={(lines: string[]) =>
            onChange({
              ...list,
              businessLines: TASK_BUSINESS_LINES.filter((line) => lines.includes(line)),
            })
          }
          type="multiple"
          value={[...list.businessLines]}
        >
          {TASK_BUSINESS_LINES.map((line) => (
            <FilterChip
              className={cn(
                FILTER_CLASS,
                list.businessLines.includes(line) &&
                  cn(FILTER_ON_CLASS, 'data-[state=on]:border-on-surface'),
              )}
              key={line}
              value={line}
            >
              {BUSINESS_LINE_LABELS[line]}
            </FilterChip>
          ))}
        </ChipGroup>
        <span aria-hidden className="task-filter-rule mx-1.5 h-4.5 w-px bg-hairline" />
        <FilterPickers list={list} onChange={onChange} />
        {mayHoldAccepted(list.scope) ? (
          <TaskAcceptedFilter
            className={cn(FILTER_CLASS, list.accepted !== null && FILTER_ON_CLASS)}
            onChange={(accepted) => onChange({ ...list, accepted })}
            value={list.accepted}
          />
        ) : null}
        {selected ? (
          <Button
            className="h-(--control-height-sm) px-3 text-ui"
            onClick={() =>
              onChange({ ...list, accepted: null, brandIds: [], businessLines: [], ctCodes: [] })
            }
            size="md"
            variant="ghost"
          >
            清空
          </Button>
        ) : null}
      </FilterBarRoot>
      <div className="task-filter-actions flex shrink-0 items-center gap-1">{children}</div>
    </div>
  )
}

/**
 * 品牌、CT 各一个下拉，多选，选了立即生效。各项条数是后端给的分面计数；已选的项即使因别的条件不在返回里
 * 也照样列出（条数按 0），免得取消不了。
 */
function FilterPickers({ list, onChange }: FilterProps) {
  const { openFilter } = useFilterBar()
  // 选中的品牌在地址里只有编号，按钮上要写名字，也得读
  const options = useTaskFilterOptions(list, openFilter !== null || list.brandIds.length > 0)
  const { data } = options
  // 见过的品牌名记着：已选的品牌被别的条件筛掉后仍写得出名字
  const [brandNames, setBrandNames] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [seen, setSeen] = useState<TaskFilterOptions | undefined>(undefined)
  if (data !== undefined && data !== seen) {
    setSeen(data)
    setBrandNames(
      new Map([...brandNames, ...data.brands.map((each) => [String(each.id), each.name] as const)]),
    )
  }

  const labelOf = (kind: FilterKind, id: string): string => {
    switch (kind) {
      case 'brand':
        return brandNames.get(id) ?? '已选品牌'
      case 'ct':
        return id
    }
  }
  const choicesOf = (kind: FilterKind): FilterOption[] => {
    const selected = selectedOf(list, kind)
    const returned: FilterOption[] =
      kind === 'brand'
        ? (data?.brands ?? []).map(({ count, id, name }) => ({
            count,
            id: String(id),
            label: name,
          }))
        : (data?.cts ?? []).map(({ code, count, name }) => ({
            count,
            id: code,
            label: `${code} · ${name}`,
          }))
    const missing = selected
      .filter((id) => !returned.some((option) => option.id === id))
      .map((id) => ({ count: 0, id, label: labelOf(kind, id) }))
    return [...missing, ...returned]
  }

  return FILTER_KINDS.map((kind) => {
    const selected = selectedOf(list, kind)
    const [first] = selected
    const name = FILTER_NAMES[kind]
    return (
      <FilterPopup
        className={cn(FILTER_CLASS, first !== undefined && FILTER_ON_CLASS)}
        id={kind}
        key={kind}
        label={
          first === undefined
            ? name
            : `${name} · ${selected.length === 1 ? labelOf(kind, first) : selected.length}`
        }
        popupLabel={`按${name}筛选`}
        selected={first !== undefined}
        width="w-64"
      >
        <MultiPickerList
          error={options.isError ? errorMessageOf(options.error, '读取筛选项失败') : undefined}
          isPending={options.isPending}
          noun={name}
          onRetry={() => void options.refetch()}
          onToggle={(id) =>
            onChange(
              withSelected(
                list,
                kind,
                selected.includes(id) ? selected.filter((each) => each !== id) : [...selected, id],
              ),
            )
          }
          options={choicesOf(kind)}
          searchable
          value={selected}
        />
      </FilterPopup>
    )
  })
}
