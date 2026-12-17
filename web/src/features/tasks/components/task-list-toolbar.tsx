import { IconButton } from '@/shared/ui/button'
import { FilterBarRoot } from '@/shared/ui/filter-bar'
import { MenuRadioGroup, MenuRadioItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { TASK_SORT_LABELS } from '../task-labels'
import { TASK_SORTS, type TaskListQuery } from '../tasks.api'
import { TaskFilter } from './task-filter-panel'
import { TaskSearchBox } from './task-search-box'

type ToolbarProps = {
  list: TaskListQuery
  onChange: (next: TaskListQuery) => void
}

/** 列表右上角：搜索、筛选面板与排序。窄时搜索框撑满一行。 */
export function TaskListToolbar({ list, onChange }: ToolbarProps) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="min-w-0 flex-1 @4xl/page:w-60 @4xl/page:flex-none">
        <TaskSearchBox onSearch={(q) => onChange({ ...list, q })} value={list.q} />
      </div>
      <FilterBarRoot className="shrink-0">
        <TaskFilter list={list} onChange={onChange} />
      </FilterBarRoot>
      <SortMenu onChange={(sort) => onChange({ ...list, sort })} value={list.sort} />
    </div>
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
