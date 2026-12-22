import { useId, useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { formatLocalDate, parseLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { RangeCalendar } from '@/shared/ui/date-range-picker'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'

// 不是文字框的槽（日期、发布账号）照共用 Select 的写法挂输入槽材质
export const FIELD_BUTTON =
  'field-well ui-state ui-focus ui-focus-inline flex h-(--control-height-xl) w-full cursor-pointer items-center gap-2 rounded-lg px-3.5 text-left text-body text-on-surface'

/** 字段上方的名称，必填的带红色星号。 */
export function FieldLabel({
  children,
  htmlFor,
  required = false,
}: {
  children: ReactNode
  htmlFor?: string | undefined
  required?: boolean
}) {
  const Tag = htmlFor === undefined ? 'span' : 'label'
  return (
    <Tag className="text-body-sm font-medium text-on-surface" htmlFor={htmlFor}>
      {children}
      {required ? (
        <span aria-hidden className="ml-1 text-error">
          *
        </span>
      ) : null}
    </Tag>
  )
}

export function FieldError({ message }: { message: string | undefined }) {
  return message === undefined ? null : <p className="text-caption text-error">{message}</p>
}

/** 一行红字说明；放不下时截断，悬停看全文。 */
export function ErrorNote({ id, message }: { id?: string | undefined; message: string }) {
  return (
    <span className="truncate text-caption text-error" id={id} role="alert" title={message}>
      {message}
    </span>
  )
}

/** 一处资料读不到：原因与重新读取的办法。 */
export type ReadFailure = { message: string; onRetry: () => void }

/** 资料读不到时的红字原因与「重试」；放不下时原因截断，按钮不缩。 */
export function ReadFailureNote({ message, onRetry }: ReadFailure) {
  const messageId = useId()
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ErrorNote id={messageId} message={message} />
      <Button
        aria-describedby={messageId}
        className="shrink-0"
        onClick={onRetry}
        size="compact"
        variant="outlined"
      >
        重试
      </Button>
    </span>
  )
}

const dayName = (date: Date) => `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`

type DateFieldProps = {
  id?: string
  label: string
  value: string | null
  onChange: (value: string) => void
  /** 今天，`YYYY-MM-DD`，按哪个时区算由调用方定；更早的日期不可选。 */
  today: string
  invalid: boolean
}

/** 单日期日历，`today` 之前的不可选。 */
export function DayCalendar({
  onPick,
  today,
  value,
}: {
  value: string | null
  onPick: (value: string) => void
  today: string
}) {
  const selected = value === null ? null : parseLocalDate(value)
  const [todayDate] = useState(() => parseLocalDate(today) ?? new Date())
  return (
    <RangeCalendar
      defaultMonth={selected ?? todayDate}
      disabled={{ before: todayDate }}
      labelDay={dayName}
      modifiers={{ endpoint: selected === null ? [] : [selected] }}
      onDayClick={(day, modifiers) => {
        if (modifiers['disabled'] !== true) onPick(formatLocalDate(day))
      }}
      size="sm"
      today={todayDate}
    />
  )
}

/**
 * 单日期选择：日期槽加一个日历弹层，选中即关。槽按 combobox 标注（弹出日历的日期选择），
 * 这样才能带 aria-invalid 画出错线。
 */
export function DateField({ id, invalid, label, onChange, today, value }: DateFieldProps) {
  const [open, setOpen] = useState(false)
  const calendarId = useId()
  return (
    <PopupRoot onOpenChange={setOpen} open={open}>
      <PopupTrigger asChild>
        <button
          aria-controls={calendarId}
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          className={FIELD_BUTTON}
          id={id}
          role="combobox"
          type="button"
        >
          <span
            className={cn('min-w-0 flex-1 truncate', value === null && 'text-on-surface-faint')}
          >
            {value === null ? '选择日期' : value.replaceAll('-', '/')}
          </span>
          <Icon className="shrink-0 text-on-surface-variant" decorative name="calendar" />
        </button>
      </PopupTrigger>
      <PopupSurface
        align="end"
        aria-label={label}
        className="p-4"
        collisionPadding={12}
        id={calendarId}
      >
        <DayCalendar
          onPick={(day) => {
            onChange(day)
            setOpen(false)
          }}
          today={today}
          value={value}
        />
      </PopupSurface>
    </PopupRoot>
  )
}
