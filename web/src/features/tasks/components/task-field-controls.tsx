import { useId, useState, type ComponentPropsWithRef, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { formatLocalDate, parseLocalDate } from '@/shared/lib/date-range'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { RangeCalendar } from '@/shared/ui/date-range-picker'
import { Input } from '@/shared/ui/field'
import { MenuItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import {
  SearchListInput,
  SearchListOptionContent,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
} from '@/shared/ui/search-list'
import { TASK_COUNTRIES } from '../task-labels'

// 不是文字框的槽（日期、国家、发布账号）照共用 Select 的写法挂输入槽材质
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

type TrailingInputProps = ComponentPropsWithRef<typeof Input> & {
  trailing: ReactNode
  /** 右侧留给 `trailing` 的宽度。 */
  reserve: string
}

/** 共用输入框右侧压一段内容（品牌、单位、下拉按钮）；输入框本身不变。 */
export function TrailingInput({ className, reserve, trailing, ...props }: TrailingInputProps) {
  return (
    <div className="relative min-w-0">
      <Input className={cn(reserve, className)} {...props} />
      <div className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center gap-1 *:pointer-events-auto">
        {trailing}
      </div>
    </div>
  )
}

type ComboInputProps = Omit<ComponentPropsWithRef<typeof Input>, 'onChange' | 'value'> & {
  value: string
  onChange: (value: string) => void
  options: readonly string[]
  /** 下拉按钮的名字，如「选择颜色」。 */
  menuLabel: string
}

/** 可以从常用项里选、也可以自己填的输入框：右侧下拉列出常用项，选中即填入。 */
export function ComboInput({ menuLabel, onChange, options, value, ...props }: ComboInputProps) {
  return (
    <TrailingInput
      {...props}
      autoComplete="off"
      onChange={(event) => onChange(event.target.value)}
      reserve="pr-11"
      trailing={
        options.length === 0 ? null : (
          <MenuRoot modal={false}>
            <MenuTrigger asChild>
              <IconButton label={menuLabel} name="dropdown" size="sm" />
            </MenuTrigger>
            <MenuSurface align="end" className="max-h-72 overflow-y-auto">
              {options.map((option) => (
                <MenuItem
                  key={option}
                  onSelect={() => onChange(option)}
                  trailing={
                    option === value ? <Icon decorative name="check" size="sm" /> : undefined
                  }
                >
                  {option}
                </MenuItem>
              ))}
            </MenuSurface>
          </MenuRoot>
        )
      }
      value={value}
    />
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

/**
 * 单日期选择：日期槽加一个日历弹层，选中即关。槽按 combobox 标注（弹出日历的日期选择），
 * 这样才能带 aria-invalid 画出错线。
 */
export function DateField({ id, invalid, label, onChange, today, value }: DateFieldProps) {
  const [open, setOpen] = useState(false)
  const selected = value === null ? null : parseLocalDate(value)
  const [todayDate] = useState(() => parseLocalDate(today) ?? new Date())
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
            className={cn('min-w-0 flex-1 truncate', selected === null && 'text-on-surface-faint')}
          >
            {selected === null ? '选择日期' : (value ?? '').replaceAll('-', '/')}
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
        <RangeCalendar
          defaultMonth={selected ?? todayDate}
          disabled={{ before: todayDate }}
          labelDay={dayName}
          modifiers={{ endpoint: selected === null ? [] : [selected] }}
          onDayClick={(day, modifiers) => {
            if (modifiers['disabled'] === true) return
            onChange(formatLocalDate(day))
            setOpen(false)
          }}
          size="sm"
          today={todayDate}
        />
      </PopupSurface>
    </PopupRoot>
  )
}

const COUNTRY_OPTIONS = Object.entries(TASK_COUNTRIES).map(([code, name]) => ({
  // 名称和代码都能搜到
  id: code,
  label: `${name} ${code}`,
}))

type CountryFieldProps = {
  id?: string
  value: string
  onChange: (code: string) => void
}

/** 目标国家：常用国家里搜索选择；列表里没有的输入两位代码直接用。 */
export function CountryField({ id, onChange, value }: CountryFieldProps) {
  const [open, setOpen] = useState(false)
  const pick = (code: string) => {
    onChange(code)
    setOpen(false)
  }
  return (
    <PopupRoot onOpenChange={setOpen} open={open}>
      <PopupTrigger asChild>
        <button className={FIELD_BUTTON} id={id} type="button">
          <span className="min-w-0 flex-1 truncate">{TASK_COUNTRIES[value] ?? value}</span>
          <span className="shrink-0 text-label text-on-surface-muted">{value}</span>
          <Icon className="shrink-0 text-on-surface-variant" decorative name="dropdown" />
        </button>
      </PopupTrigger>
      <PopupSurface
        align="start"
        aria-label="选择目标国家"
        className="w-60 max-w-[calc(100vw-32px)]"
        collisionPadding={12}
      >
        <SearchListRoot className="p-2" onSelect={pick} options={COUNTRY_OPTIONS} value={value}>
          <SearchListInput label="搜索国家或代码" />
          <SearchListOptions
            label="目标国家"
            renderOption={(option, { selected }) => (
              <SearchListOptionContent
                option={{ ...option, label: TASK_COUNTRIES[option.id] ?? option.id }}
                selected={selected}
                trailing={
                  <span className="shrink-0 text-label text-on-surface-muted">{option.id}</span>
                }
              />
            )}
          />
          <SearchListStatus
            label="国家"
            renderEmpty={(query) =>
              /^[a-z]{2}$/i.test(query) ? (
                <Button onClick={() => pick(query.toUpperCase())} size="md" variant="ghost">
                  使用国家代码 {query.toUpperCase()}
                </Button>
              ) : (
                '暂无匹配的国家，可输入两位国家代码'
              )
            }
          />
        </SearchListRoot>
      </PopupSurface>
    </PopupRoot>
  )
}
