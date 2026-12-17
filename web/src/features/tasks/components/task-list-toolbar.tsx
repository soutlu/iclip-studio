import { errorMessageOf } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { FilterBarRoot, PickerFilter, SelectFilter, useFilterBar } from '@/shared/ui/filter-bar'
import { MenuRadioGroup, MenuRadioItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { TASK_SORT_LABELS, TASK_STATUS_LABELS } from '../task-labels'
import {
  TASK_SORTS,
  useTaskFilterOptions,
  type TaskListedStatus,
  type TaskListQuery,
  type TaskScope,
} from '../tasks.api'

const TRIGGER_CLASS = 'h-8 rounded-sm px-2.5'

/** 各页签能按哪些字段筛：我提交的都是自己下的单，不按下单人；待认领都没开工，不按状态。 */
const FILTERS_OF_SCOPE: Partial<
  Record<TaskScope, { requester: boolean; statuses: readonly TaskListedStatus[] }>
> = {
  all: {
    requester: true,
    statuses: ['submitted', 'producing', 'delivered', 'accepted', 'withdrawn'],
  },
  mine: {
    requester: false,
    statuses: ['submitted', 'producing', 'delivered', 'accepted', 'withdrawn'],
  },
  claimed: { requester: true, statuses: ['producing', 'delivered', 'accepted'] },
  queue: { requester: true, statuses: [] },
}

type ToolbarProps = {
  list: TaskListQuery
  onChange: (next: TaskListQuery) => void
}

export function TaskListToolbar({ list, onChange }: ToolbarProps) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      {FILTERS_OF_SCOPE[list.scope] === undefined ? null : (
        <FilterBarRoot className="min-w-0 flex-1 gap-x-1 gap-y-1">
          <TaskFilters list={list} onChange={onChange} />
        </FilterBarRoot>
      )}
      <SortMenu onChange={(sort) => onChange({ ...list, sort })} value={list.sort} />
    </div>
  )
}

function TaskFilters({ list, onChange }: ToolbarProps) {
  const { close } = useFilterBar()
  const options = useTaskFilterOptions(list.scope, true)
  const available = FILTERS_OF_SCOPE[list.scope]
  if (available === undefined) return null
  const apply = (patch: Partial<TaskListQuery>) => {
    close()
    onChange({ ...list, ...patch })
  }

  return (
    <>
      <SelectFilter
        className={TRIGGER_CLASS}
        id="brand"
        noun="品牌"
        onChange={(id) => apply({ brandId: id === undefined ? null : Number(id) })}
        options={(options.data?.brands ?? []).map((brand) => ({
          id: String(brand.id),
          label: brand.name,
        }))}
        value={list.brandId === null ? undefined : String(list.brandId)}
        width="w-60"
      />
      <SelectFilter
        className={TRIGGER_CLASS}
        id="ct"
        noun="CT"
        onChange={(ctCode) => apply({ ctCode: ctCode ?? null })}
        options={(options.data?.cts ?? []).map((ct) => ({
          description: ct.code,
          id: ct.code,
          label: ct.name,
        }))}
        value={list.ctCode ?? undefined}
        width="w-60"
      />
      {available.requester ? (
        <PickerFilter
          // 绿色只给「生成」：选中后照旧用正文色，与另外几个筛选一致
          className={cn(TRIGGER_CLASS, 'text-on-surface')}
          fallbackLabel="已选下单人"
          icon="user"
          id="requester"
          noun="下单人"
          onChange={(requester) => apply({ requester })}
          source={{
            error: options.isError ? errorMessageOf(options.error, '读取筛选项失败') : undefined,
            isPending: options.isPending,
            onRetry: () => void options.refetch(),
            options: (options.data?.requesters ?? []).map((user) => ({
              id: user.id,
              label: user.name,
            })),
          }}
          value={list.requester}
          width="w-60"
          withAvatars
        />
      ) : null}
      {available.statuses.length === 0 ? null : (
        <SelectFilter
          className={TRIGGER_CLASS}
          id="status"
          noun="状态"
          onChange={(picked) =>
            apply({ status: available.statuses.find((status) => status === picked) ?? null })
          }
          options={available.statuses.map((status) => ({
            id: status,
            label: TASK_STATUS_LABELS[status],
          }))}
          value={list.status ?? undefined}
          width="w-40"
        />
      )}
    </>
  )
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
          className="ml-auto data-[state=open]:bg-state-active"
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
