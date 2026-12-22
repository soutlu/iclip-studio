import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { formatLocalDate, parseLocalDate } from '@/shared/lib/date-range'
import { useBusinessToday } from '@/shared/lib/date-time'
import { cn } from '@/shared/lib/utils'
import { RangeCalendar } from '@/shared/ui/date-range-picker'
import { FilterOptionContent, FilterPopup, useFilterBar } from '@/shared/ui/filter-bar'
import { SEARCH_OPTION_CLASS } from '@/shared/ui/search-list'
import { shortDate } from '../task-dates'
import { acceptedDatesOf, TASK_ACCEPTED_DAYS, type TaskAccepted } from '../tasks.api'

type TaskAcceptedFilterProps = {
  value: TaskAccepted | null
  onChange: (value: TaskAccepted | null) => void
  className?: string
}

/** `12/09 – 12/20`，同一天只写一次。 */
const datesLabel = ({ from, to }: { from: string; to: string }): string =>
  from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`

const daysLabel = (days: number): string => `近 ${days} 天`

/** 按验收日筛的下拉，单选：点一项立即生效并关上，再点选中的那项清空。 */
export function TaskAcceptedFilter({ className, onChange, value }: TaskAcceptedFilterProps) {
  const label =
    value === null
      ? '验收时间'
      : `验收时间 · ${'days' in value ? daysLabel(value.days) : datesLabel(value)}`
  return (
    <FilterPopup
      className={className}
      id="accepted"
      label={label}
      popupLabel="按验收时间筛选"
      selected={value !== null}
      width="w-max max-w-[calc(100vw-24px)]"
    >
      <AcceptedPicker onChange={onChange} value={value} />
    </FilterPopup>
  )
}

function AcceptedPicker({ onChange, value }: Omit<TaskAcceptedFilterProps, 'className'>) {
  const { close } = useFilterBar()
  const today = useBusinessToday()
  const [picking, setPicking] = useState(false)
  const apply = (next: TaskAccepted | null) => {
    close()
    onChange(next)
  }
  const dates = value === null || 'days' in value ? null : value
  if (picking) return <AcceptedCalendar dates={dates} onPick={apply} today={today} />

  return (
    <div
      aria-label="验收时间"
      className="w-60 p-1.5"
      onKeyDown={moveBetweenOptions}
      role="radiogroup"
      tabIndex={-1}
    >
      {TASK_ACCEPTED_DAYS.map((days, index) => {
        const selected = value !== null && 'days' in value && value.days === days
        return (
          <AcceptedOption
            // 弹层打开时焦点落在选中的那项，没选时落在第一项
            entry={selected || (value === null && index === 0)}
            key={days}
            label={daysLabel(days)}
            note={datesLabel(acceptedDatesOf({ days }, today))}
            onSelect={() => apply(selected ? null : { days })}
            selected={selected}
          />
        )
      })}
      <div aria-hidden className="mx-3 my-1.5 h-px bg-hairline" />
      <AcceptedOption
        entry={dates !== null}
        label="自定义日期"
        note={dates === null ? <Icon decorative name="disclosure" size="sm" /> : datesLabel(dates)}
        onSelect={() => setPicking(true)}
        selected={dates !== null}
      />
    </div>
  )
}

function AcceptedOption({
  entry,
  label,
  note,
  onSelect,
  selected,
}: {
  entry: boolean
  label: string
  note: ReactNode
  onSelect: () => void
  selected: boolean
}) {
  return (
    <button
      aria-checked={selected}
      className={cn(SEARCH_OPTION_CLASS, selected && 'bg-state-active')}
      onClick={onSelect}
      role="radio"
      tabIndex={entry ? 0 : -1}
      type="button"
    >
      <FilterOptionContent option={{ id: label, label, note }} selected={selected} />
    </button>
  )
}

const moveBetweenOptions = (event: KeyboardEvent<HTMLDivElement>) => {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step === 0) return
  event.preventDefault()
  const options = [...event.currentTarget.querySelectorAll('button')]
  const at = options.findIndex((option) => option === document.activeElement)
  options[(at + step + options.length) % options.length]?.focus()
}

const dayName = (date: Date) => `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`

/** 单月日历，点两天选一段，选满就生效；今天以后不可选。 */
function AcceptedCalendar({
  dates,
  onPick,
  today,
}: {
  dates: { from: string; to: string } | null
  onPick: (dates: { from: string; to: string }) => void
  today: string
}) {
  const [start, setStart] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rootRef.current?.querySelector<HTMLButtonElement>('td button[tabindex="0"]')?.focus()
  }, [])
  const [lastDay] = useState(() => parseLocalDate(today) ?? new Date())
  const from = parseLocalDate(start ?? dates?.from ?? '')
  const to = start === null ? parseLocalDate(dates?.to ?? '') : null
  const range = from !== null && to !== null ? { from, to } : undefined
  const pick = (day: string) => {
    if (start === null) setStart(day)
    else onPick(day < start ? { from: day, to: start } : { from: start, to: day })
  }
  return (
    <div className="p-3" ref={rootRef}>
      <RangeCalendar
        defaultMonth={to ?? lastDay}
        disabled={{ after: lastDay }}
        endMonth={lastDay}
        footer={
          start !== null
            ? `${shortDate(start)} 起，请选择结束日期`
            : dates !== null
              ? datesLabel(dates)
              : '请选择开始日期'
        }
        labelDay={dayName}
        modifiers={{
          endpoint: [from, to].filter((day) => day !== null),
          inRange: range,
          rangeEnd: range?.to,
          rangeStart: range?.from,
          selected: range ?? from ?? undefined,
        }}
        onDayClick={(day, modifiers) => {
          if (modifiers['disabled'] !== true) pick(formatLocalDate(day))
        }}
        today={lastDay}
      />
    </div>
  )
}
