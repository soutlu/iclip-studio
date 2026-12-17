import { useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { useFilterBar } from '@/shared/ui/filter-bar'
import { FilterPopup } from '@/shared/ui/filter-bar/filter-bar'
import {
  FILTER_ROW_CLASS,
  FilterOptionContent,
  type FilterOption,
} from '@/shared/ui/filter-bar/filter-option'
import {
  SearchListInput,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
} from '@/shared/ui/search-list'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { TASK_STAGE_LABELS } from '../task-labels'
import {
  TASK_FILTER_STAGES,
  TASK_FILTERS_OF_SCOPE,
  taskFilterCount,
  useTaskFilterOptions,
  type TaskFilterCategory,
  type TaskFilterOptions,
  type TaskListQuery,
} from '../tasks.api'

const FILTER_ID = 'tasks'

const CATEGORY_LABELS = {
  stage: '状态',
  brand: '品牌',
  ct: 'CT',
  requester: '下单人',
} as const satisfies Record<TaskFilterCategory, string>

// 已选的项因别的条件不在返回里、又没在本页见过时的名字；CT 的代码本身就是名字
const FALLBACK_LABELS = { brand: '已选品牌', requester: '已选下单人' } as const

type Props = {
  list: TaskListQuery
  onChange: (next: TaskListQuery) => void
}

const selectedOf = (list: TaskListQuery, category: TaskFilterCategory): readonly string[] => {
  switch (category) {
    case 'stage':
      return list.stages
    case 'brand':
      return list.brandIds.map(String)
    case 'ct':
      return list.ctCodes
    case 'requester':
      return list.requesters
  }
}

const withSelected = (
  list: TaskListQuery,
  category: TaskFilterCategory,
  ids: readonly string[],
): TaskListQuery => {
  switch (category) {
    case 'stage':
      return { ...list, stages: TASK_FILTER_STAGES.filter((stage) => ids.includes(stage)) }
    case 'brand':
      return { ...list, brandIds: ids.map(Number) }
    case 'ct':
      return { ...list, ctCodes: [...ids] }
    case 'requester':
      return { ...list, requesters: [...ids] }
  }
}

const labelEntries = (data: TaskFilterOptions): [string, string][] => [
  ...data.brands.map((brand): [string, string] => [`brand:${brand.id}`, brand.name]),
  ...data.requesters.map((user): [string, string] => [`requester:${user.id}`, user.name]),
]

/**
 * 「筛选」按钮与面板：状态、品牌、CT、下单人四类，各自多选，选了立即生效。各项条数是后端给的分面计数；
 * 已选的项即使因别的条件不在返回里也照样列出（条数按 0），免得取消不了。
 */
export function TaskFilter({ list, onChange }: Props) {
  const { openFilter } = useFilterBar()
  const options = useTaskFilterOptions(list, openFilter === FILTER_ID)
  // 见过的品牌与下单人的名字记着：已选的项被别的条件筛掉后仍能写出名字
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [seen, setSeen] = useState<TaskFilterOptions | undefined>(undefined)
  if (options.data !== undefined && options.data !== seen) {
    setSeen(options.data)
    setLabels(new Map([...labels, ...labelEntries(options.data)]))
  }
  const count = taskFilterCount(list)

  return (
    <FilterPopup
      align="end"
      className="h-(--control-height-sm) rounded-sm px-2.5"
      id={FILTER_ID}
      label={count === 0 ? '筛选' : `筛选 · ${count}`}
      popupLabel="筛选需求单"
      selected={count > 0}
      triggerLabel={count === 0 ? '筛选' : `筛选：已选 ${count} 项`}
      width="w-80"
    >
      <FilterPanel labels={labels} list={list} onChange={onChange} options={options} />
    </FilterPopup>
  )
}

function FilterPanel({
  list,
  onChange,
  options,
  labels,
}: Props & {
  options: ReturnType<typeof useTaskFilterOptions>
  labels: ReadonlyMap<string, string>
}) {
  const categories = TASK_FILTERS_OF_SCOPE[list.scope]
  const [category, setCategory] = useState<TaskFilterCategory>(categories[0])
  const { data } = options
  const error = options.isError ? errorMessageOf(options.error, '读取筛选项失败') : undefined

  const choicesOf = (kind: TaskFilterCategory): FilterOption[] => {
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
        ? (data?.brands ?? []).map((brand) => ({
            count: brand.count,
            id: String(brand.id),
            label: brand.name,
          }))
        : kind === 'ct'
          ? (data?.cts ?? []).map((ct) => ({
              count: ct.count,
              id: ct.code,
              label: `${ct.code} · ${ct.name}`,
            }))
          : (data?.requesters ?? []).map((user) => ({
              count: user.count,
              id: user.id,
              label: user.name,
            }))
    const missing = selected
      .filter((id) => !returned.some((option) => option.id === id))
      .map((id) => ({
        count: 0,
        id,
        label: kind === 'ct' ? id : (labels.get(`${kind}:${id}`) ?? FALLBACK_LABELS[kind]),
      }))
    return [...missing, ...returned]
  }

  const toggle = (kind: TaskFilterCategory, id: string) => {
    const selected = selectedOf(list, kind)
    onChange(
      withSelected(
        list,
        kind,
        selected.includes(id) ? selected.filter((each) => each !== id) : [...selected, id],
      ),
    )
  }
  const count = taskFilterCount(list)

  return (
    <div className="flex flex-col">
      <TabsRoot
        onValueChange={(value) => {
          const next = categories.find((each) => each === value)
          if (next !== undefined) setCategory(next)
        }}
        value={category}
      >
        <TabsList aria-label="筛选类别" className="h-10 gap-4 border-b border-hairline px-3">
          {categories.map((kind) => (
            <TabsTrigger
              className="shrink-0 px-0 after:inset-x-0"
              key={kind}
              trailing={
                selectedOf(list, kind).length === 0 ? null : (
                  <span
                    aria-label="有已选"
                    className="ml-1 size-1.5 rounded-full bg-on-surface-variant"
                    role="img"
                  />
                )
              }
              value={kind}
            >
              {CATEGORY_LABELS[kind]}
            </TabsTrigger>
          ))}
        </TabsList>
        {categories.map((kind) => (
          <TabsContent key={kind} value={kind}>
            {kind === 'brand' || kind === 'ct' ? (
              <SearchableChoices
                error={error}
                noun={CATEGORY_LABELS[kind]}
                onRetry={() => void options.refetch()}
                onToggle={(id) => toggle(kind, id)}
                options={choicesOf(kind)}
                pending={options.isPending}
                value={selectedOf(list, kind)}
              />
            ) : (
              <CheckChoices
                error={error}
                noun={CATEGORY_LABELS[kind]}
                onRetry={() => void options.refetch()}
                onToggle={(id) => toggle(kind, id)}
                options={choicesOf(kind)}
                pending={options.isPending}
                value={selectedOf(list, kind)}
              />
            )}
          </TabsContent>
        ))}
      </TabsRoot>
      <footer className="flex items-center justify-between gap-3 border-t border-hairline py-2 pr-2 pl-3">
        <span className="text-label text-on-surface-variant tabular-nums" role="status">
          {data === undefined ? null : `${data.total} 条需求`}
        </span>
        <Button
          disabled={count === 0}
          onClick={() =>
            onChange({ ...list, stages: [], brandIds: [], ctCodes: [], requesters: [] })
          }
          size="compact"
          variant="ghost"
        >
          重置
        </Button>
      </footer>
    </div>
  )
}

type ChoicesProps = {
  noun: string
  options: readonly FilterOption[]
  value: readonly string[]
  onToggle: (id: string) => void
  pending: boolean
  error: string | undefined
  onRetry: () => void
}

/** 品牌与 CT 项多，带搜索；按名字搜，CT 的名字里含代码。 */
function SearchableChoices({
  noun,
  options,
  value,
  onToggle,
  pending,
  error,
  onRetry,
}: ChoicesProps) {
  return (
    <SearchListRoot
      className="p-1.5"
      error={error}
      onSelect={onToggle}
      options={options}
      pending={pending}
      value={value}
    >
      <SearchListInput label={`搜索${noun}`} />
      <SearchListOptions
        className="max-h-[min(320px,45vh)]"
        label={noun}
        renderOption={(option, { selected }) => (
          <FilterOptionContent
            option={options.find((each) => each.id === option.id) ?? option}
            selected={selected}
          />
        )}
      />
      <SearchListStatus label={noun} onRetry={onRetry} />
    </SearchListRoot>
  )
}

function CheckChoices({ noun, options, value, onToggle, pending, error, onRetry }: ChoicesProps) {
  const status = pending
    ? `正在加载${noun}…`
    : (error ?? (options.length === 0 ? `暂无可选${noun}` : null))
  return (
    <div
      aria-label={noun}
      className="flex max-h-[min(360px,50vh)] flex-col overflow-y-auto overscroll-contain p-1.5"
      role="group"
    >
      {options.map((option) => {
        const selected = value.includes(option.id)
        return (
          <button
            aria-checked={selected}
            className={cn(FILTER_ROW_CLASS, selected && 'bg-state-active')}
            key={option.id}
            onClick={() => onToggle(option.id)}
            role="checkbox"
            type="button"
          >
            <FilterOptionContent option={option} selected={selected} />
          </button>
        )
      })}
      {status === null ? null : (
        <div className="px-3 py-5 text-center text-body-sm" role="status">
          <p className={error === undefined ? 'text-on-surface-variant' : 'text-error'}>{status}</p>
          {error === undefined ? null : (
            <Button className="mt-2" onClick={onRetry} size="md" variant="ghost">
              重新加载
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
