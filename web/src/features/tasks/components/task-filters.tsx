import { useState, type ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import {
  FilterBarRoot,
  FilterPopup,
  MultiPickerList,
  useFilterBar,
  type FilterOption,
} from '@/shared/ui/filter-bar'
import { MenuRadioGroup, MenuRadioItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { BUSINESS_LINE_LABELS, TASK_SORT_LABELS, TASK_STAGE_LABELS } from '../task-labels'
import {
  filtersByStageAndUser,
  TASK_BUSINESS_LINES,
  TASK_FILTER_STAGES,
  TASK_SORTS,
  useTaskFilterOptions,
  type TaskFilterOptions,
  type TaskListQuery,
} from '../tasks.api'

type FilterProps = {
  list: TaskListQuery
  onChange: (next: TaskListQuery) => void
}

// 业务线小块与下拉按钮同一副样子：没选描细线，选中描边加深、垫浅底
const FILTER_CLASS =
  'h-(--control-height-sm) rounded-sm border border-chip-border bg-transparent px-3 text-ui font-normal text-on-surface-variant'
const FILTER_ON_CLASS = 'border-on-surface bg-state-active font-semibold text-on-surface'

type FilterKind = 'stage' | 'brand' | 'ct'
const FILTER_NAMES = { stage: '状态', brand: '品牌', ct: 'CT' } satisfies Record<FilterKind, string>

const selectedOf = (list: TaskListQuery, kind: FilterKind): readonly string[] => {
  switch (kind) {
    case 'stage':
      return list.stages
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
    case 'stage':
      return { ...list, stages: TASK_FILTER_STAGES.filter((stage) => ids.includes(stage)) }
    case 'brand':
      return { ...list, brandIds: ids.map(Number) }
    case 'ct':
      return { ...list, ctCodes: [...ids] }
  }
}

/** 表格上面的一行：筛选直接摆出来，右侧是排序和 `children`。 */
export function TaskFilters({ children, list, onChange }: FilterProps & { children: ReactNode }) {
  const kinds: readonly FilterKind[] = filtersByStageAndUser(list.scope)
    ? ['stage', 'brand', 'ct']
    : ['brand', 'ct']
  const selected =
    list.businessLines.length > 0 || kinds.some((kind) => selectedOf(list, kind).length > 0)
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <FilterBarRoot className="min-w-0 gap-1.5">
        <ChipGroup
          aria-label="业务线"
          className="gap-1.5"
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
        <span aria-hidden className="mx-1.5 h-4.5 w-px bg-hairline" />
        <FilterPickers kinds={kinds} list={list} onChange={onChange} />
        {selected ? (
          <Button
            className="h-(--control-height-sm) px-3 text-ui"
            onClick={() =>
              onChange({ ...list, brandIds: [], businessLines: [], ctCodes: [], stages: [] })
            }
            size="md"
            variant="ghost"
          >
            清空
          </Button>
        ) : null}
      </FilterBarRoot>
      <div className="flex shrink-0 items-center gap-1">
        <SortMenu onChange={(sort) => onChange({ ...list, sort })} value={list.sort} />
        {children}
      </div>
    </div>
  )
}

/**
 * 状态、品牌、CT 各一个下拉，多选，选了立即生效。各项条数是后端给的分面计数；已选的项即使因别的条件不在返回里
 * 也照样列出（条数按 0），免得取消不了。
 */
function FilterPickers({ kinds, list, onChange }: FilterProps & { kinds: readonly FilterKind[] }) {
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
      case 'stage':
        return TASK_STAGE_LABELS[TASK_FILTER_STAGES.find((stage) => stage === id) ?? 'submitted']
      case 'brand':
        return brandNames.get(id) ?? '已选品牌'
      case 'ct':
        return id
    }
  }
  const choicesOf = (kind: FilterKind): FilterOption[] => {
    const selected = selectedOf(list, kind)
    if (kind === 'stage') {
      return TASK_FILTER_STAGES.map((stage) => ({
        count: data?.stages.find((each) => each.stage === stage)?.count ?? 0,
        id: stage,
        label: TASK_STAGE_LABELS[stage],
      })).filter((option) => option.count > 0 || selected.includes(option.id))
    }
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

  return kinds.map((kind) => {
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
        width={kind === 'stage' ? 'w-52' : 'w-64'}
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
          // 品牌与 CT 项多，带搜索；按名字搜，CT 的名字里含代码
          searchable={kind !== 'stage'}
          value={selected}
        />
      </FilterPopup>
    )
  })
}

function SortMenu({
  value,
  onChange,
}: {
  value: TaskListQuery['sort']
  onChange: (sort: TaskListQuery['sort']) => void
}) {
  return (
    <MenuRoot modal={false}>
      <MenuTrigger asChild>
        <IconButton
          className="shrink-0 data-[state=open]:bg-state-active"
          label={`排序：${TASK_SORT_LABELS[value]}`}
          name="filter"
          size="sm"
          variant={value === 'new' ? 'standard' : 'tonal'}
        />
      </MenuTrigger>
      <MenuSurface align="end" sideOffset={6}>
        <MenuRadioGroup
          onValueChange={(next) => {
            const sort = TASK_SORTS.find((each) => each === next)
            if (sort !== undefined) onChange(sort)
          }}
          value={value}
        >
          {TASK_SORTS.map((sort) => (
            <MenuRadioItem className="gap-6 whitespace-nowrap" key={sort} value={sort}>
              {TASK_SORT_LABELS[sort]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSurface>
    </MenuRoot>
  )
}
