import type { ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { TASK_SORT_LABELS } from '../task-labels'
import type { TaskSort } from '../tasks.api'

type SortProps = {
  sort: TaskSort
  onChange: (sort: TaskSort) => void
}

/** 按编号排：没按编号排时先从新到旧，再点一次反过来。 */
const byNumber = (sort: TaskSort): { icon: IconName; label: string; next: TaskSort } =>
  sort === 'due'
    ? { icon: 'dropdown', label: '按编号排序', next: 'new' }
    : {
        icon: sort === 'new' ? 'move-down' : 'move-up',
        label: TASK_SORT_LABELS[sort],
        next: sort === 'new' ? 'old' : 'new',
      }

/** 表头「需求」：点一下在编号从新到旧、从旧到新之间切换。 */
export function NumberSortHead({ onChange, sort }: SortProps) {
  const { icon, label, next } = byNumber(sort)
  return (
    <SortHead active={sort !== 'due'} icon={icon} label={label} onClick={() => onChange(next)}>
      需求
    </SortHead>
  )
}

/** 表头「期望交付」：点一下按从近到远排，再点一次回到按编号。 */
export function DueSortHead({ onChange, sort }: SortProps) {
  const active = sort === 'due'
  return (
    <SortHead
      active={active}
      icon={active ? 'move-up' : 'dropdown'}
      label={active ? TASK_SORT_LABELS.due : '按期望交付排序'}
      onClick={() => onChange(active ? 'new' : 'due')}
    >
      期望交付
    </SortHead>
  )
}

/** 列表窄到没有表头时，放在筛选行里的按编号排序。 */
export function NarrowNumberSort({ onChange, sort }: SortProps) {
  const { icon, label, next } = byNumber(sort)
  return (
    <Button
      aria-label={label}
      className="task-sort-narrow h-(--control-height-sm) gap-1 px-2.5 text-ui"
      onClick={() => onChange(next)}
      size="md"
      title={label}
      trailingIcon={icon}
      variant="ghost"
    >
      编号
    </Button>
  )
}

function SortHead({
  active,
  children,
  icon,
  label,
  onClick,
}: {
  active: boolean
  children: ReactNode
  icon: IconName
  label: string
  onClick: () => void
}) {
  return (
    <button
      aria-label={label}
      className={cn(
        '-mx-1.5 inline-flex h-7 ui-state cursor-pointer items-center gap-0.5 justify-self-start rounded-xs px-1.5 ui-focus',
        active && 'font-medium text-on-surface',
      )}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
      <Icon className={cn(!active && 'opacity-50')} decorative name={icon} size="xs" />
    </button>
  )
}
