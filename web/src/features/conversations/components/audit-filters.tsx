import { dateRangeLabel } from '@/shared/lib/date-range'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { DateRangeFilter, FilterBarRoot, PickerFilter, useFilterBar } from '@/shared/ui/filter-bar'
import type { PickerSource } from '@/shared/ui/search-picker'
import { auditDeletedSchema, type AuditFilters } from '../audit.api'
import { conversationListStateSchema } from '../conversations.api'

type AuditFiltersBarProps = {
  filters: AuditFilters
  onChange: (next: AuditFilters) => void
  users: PickerSource
  tasks: PickerSource | null
  totals: { runningTotal: number; total: number } | undefined
}

const STATUS_LABELS = {
  all: '全部',
  open: '未完成',
  done: '已完成',
  running: '进行中',
} satisfies Record<AuditFilters['state'], string>

const DELETED_LABELS = {
  live: '未删除',
  deleted: '已删除',
  all: '不限',
} satisfies Record<AuditFilters['deleted'], string>

const createdRangeLabel = (filters: AuditFilters): string =>
  filters.range === 'all' ? '建立时间' : `建立时间：${dateRangeLabel(filters)}`

export function AuditFiltersBar(props: AuditFiltersBarProps) {
  return (
    <FilterBarRoot className="gap-x-1 gap-y-2">
      <ConversationFilters {...props} />
    </FilterBarRoot>
  )
}

function ConversationFilters({ filters, onChange, users, tasks, totals }: AuditFiltersBarProps) {
  const { close } = useFilterBar()

  const apply = (patch: Partial<AuditFilters>) => {
    close()
    onChange({ ...filters, ...patch })
  }

  return (
    <>
      <PickerFilter
        fallbackLabel="已选用户"
        icon="user"
        id="user"
        noun="用户"
        onChange={(ownerUserId) => apply({ ownerUserId })}
        source={users}
        value={filters.ownerUserId}
        width="w-60"
        withAvatars
      />

      <PickerFilter
        disabledTitle="当前账号没有查看需求单权限"
        fallbackLabel="已选需求单"
        icon="task"
        id="task"
        noun="需求单"
        onChange={(taskId) => apply({ taskId })}
        source={tasks}
        value={filters.taskId}
        width="w-72"
      />

      <DateRangeFilter
        align="end"
        label={createdRangeLabel(filters)}
        onChange={apply}
        popupLabel="选择建立时间范围"
        value={filters}
      />

      <span aria-hidden className="mx-1.5 hidden h-4.5 w-px bg-hairline md:block" />

      <ChipGroup
        aria-label="任务状态"
        className="w-full md:w-auto"
        onValueChange={(value) => {
          const state = conversationListStateSchema.safeParse(value)
          if (state.success) apply({ state: state.data })
        }}
        type="single"
        value={filters.state}
        variant="segmented"
      >
        {Object.entries(STATUS_LABELS).map(([value, label]) => (
          <FilterChip key={value} value={value} variant="segmented">
            {label}
          </FilterChip>
        ))}
      </ChipGroup>

      <ChipGroup
        aria-label="删除状态"
        className="md:ml-2"
        onValueChange={(value) => {
          const deleted = auditDeletedSchema.safeParse(value)
          if (deleted.success) apply({ deleted: deleted.data })
        }}
        type="single"
        value={filters.deleted}
        variant="segmented"
      >
        {Object.entries(DELETED_LABELS).map(([value, label]) => (
          <FilterChip key={value} value={value} variant="segmented">
            {label}
          </FilterChip>
        ))}
      </ChipGroup>

      {totals === undefined ? null : (
        <p
          aria-label="任务总数"
          className="ml-auto flex shrink-0 items-center gap-1.5 text-label whitespace-nowrap text-on-surface-muted tabular-nums"
          role="status"
        >
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          {totals.runningTotal} 进行中
          <span aria-hidden>·</span>
          {totals.total} 个
        </p>
      )}
    </>
  )
}
