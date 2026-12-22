import { useState, type ReactNode } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { SEGMENTED_ITEM, SEGMENTED_TRACK } from '@/shared/ui/segmented'

/** 一行选项：左边名称，右边一条或两条分段槽；每行分几格、哪几格更宽按 `field` 写在样式表里。 */
export function OptionRow({
  children,
  field,
  invalid = false,
  label,
}: {
  children: ReactNode
  /** 哪一项；校验不过时也按它定位。 */
  field: 'businessLine' | 'country' | 'deadline' | 'duration' | 'platform' | 'type'
  invalid?: boolean
  label: string
}) {
  return (
    <div className="task-option" data-field={field} data-invalid={invalid ? '' : undefined}>
      <span aria-hidden className="task-option-label text-body-sm text-on-surface-variant">
        {label}
      </span>
      <div className="task-option-tracks">{children}</div>
    </div>
  )
}

/** 一条分段槽，里面依次放 `OptionChoices` 与「更多」「自选」这类格子。 */
export function OptionTrack({ children }: { children: ReactNode }) {
  return <div className={cn('task-option-track', SEGMENTED_TRACK)}>{children}</div>
}

export type OptionChoice<T extends string> = {
  value: T
  label: string
  icon?: IconName | undefined
  title?: string
}

type OptionChoicesProps<T extends string> = {
  choices: readonly OptionChoice<T>[]
  /** 整组的名字，给读屏用。 */
  label: string
  value: string | null
  onChange: (value: T) => void
  /** 再点一下选中的那一格时调；不给就保持选中。 */
  onClear?: () => void
  invalid?: boolean
}

/** 槽里直接摆出来的单选项。 */
export function OptionChoices<T extends string>({
  choices,
  invalid = false,
  label,
  onChange,
  onClear,
  value,
}: OptionChoicesProps<T>) {
  return (
    <ChipGroup
      aria-invalid={invalid || undefined}
      aria-label={label}
      className="contents"
      onValueChange={(next) => {
        const picked = choices.find((choice) => choice.value === next)
        if (picked !== undefined) onChange(picked.value)
        else onClear?.()
      }}
      type="single"
      // 空串表示未选；给 undefined 会让 Radix 转为不受控
      value={choices.some((choice) => choice.value === value) ? (value ?? '') : ''}
    >
      {choices.map((choice) => (
        <FilterChip
          className="task-option-cell"
          key={choice.value}
          {...(choice.icon === undefined ? {} : { leadingIcon: choice.icon })}
          title={choice.title}
          value={choice.value}
          variant="segmented"
        >
          <span className="truncate">{choice.label}</span>
        </FilterChip>
      ))}
    </ChipGroup>
  )
}

const CURRENT_CELL =
  'bg-card font-semibold text-on-surface shadow-[var(--shadow-pill),var(--shadow-specular)] dark:bg-surface-container-high'

type OptionPopupCellProps = {
  /** 弹层里的内容；`close` 收起弹层。 */
  children: (close: () => void) => ReactNode
  /** 带边框的自选入口，比旁边的格子醒目。 */
  framed?: boolean
  /** 读屏用的名字，也是弹层的名字，如「更多平台」。 */
  label: string
  /** 选中的是弹层里的值时，格子上写它；没选时为 null。 */
  current: { label: string; hint?: string; icon?: IconName } | null
  /** 没选弹层里的值时格子上的内容。 */
  idle: ReactNode
  popupClassName?: string
}

/** 槽里点开弹层的一格；选中的值不在直接摆出来的几项里时，由它写出并亮起。 */
export function OptionPopupCell({
  children,
  current,
  framed = false,
  idle,
  label,
  popupClassName,
}: OptionPopupCellProps) {
  const [open, setOpen] = useState(false)
  return (
    <PopupRoot onOpenChange={setOpen} open={open}>
      <PopupTrigger asChild>
        <button
          aria-label={current === null ? label : `${label}：${current.label}`}
          className={cn(
            'task-option-cell inline-flex min-w-0 cursor-pointer items-center justify-center gap-1.5 ui-focus-row px-2 whitespace-nowrap ui-focus',
            SEGMENTED_ITEM,
            current !== null && CURRENT_CELL,
          )}
          data-current={current === null ? undefined : ''}
          data-framed={framed ? '' : undefined}
          type="button"
        >
          {current === null ? (
            idle
          ) : (
            <>
              {current.icon === undefined ? null : (
                <Icon decorative name={current.icon} size="sm" />
              )}
              <span className="truncate">{current.label}</span>
              {current.hint === undefined ? null : (
                <span className="font-normal text-on-surface-muted">{current.hint}</span>
              )}
            </>
          )}
        </button>
      </PopupTrigger>
      <PopupSurface
        align="end"
        aria-label={label}
        className={cn('text-on-surface', popupClassName)}
        collisionPadding={12}
        side="top"
        sideOffset={8}
      >
        {children(() => setOpen(false))}
      </PopupSurface>
    </PopupRoot>
  )
}

type OptionNumberCellProps = {
  /** 读屏用的名字。 */
  label: string
  /** 没填时格子上的字，如「自定义 3–50」。 */
  idle: string
  /** 数字后面的单位。 */
  unit: string
  /** 填的是别处摆出来的值时为空串。 */
  value: string
  maxLength: number
  invalid: boolean
  onChange: (value: string) => void
}

/** 槽里直接输入数字的一格，点了就地变成输入框。 */
export function OptionNumberCell({
  idle,
  invalid,
  label,
  maxLength,
  onChange,
  unit,
  value,
}: OptionNumberCellProps) {
  // 输入途中恰好等于旁边某一格的值时，仍留着正在输入的字
  const [typing, setTyping] = useState<string | null>(null)
  const chosen = value !== ''
  return (
    <label
      className={cn(
        'task-option-cell inline-flex min-w-0 cursor-text items-center justify-center gap-1 px-2 whitespace-nowrap',
        SEGMENTED_ITEM,
        chosen && CURRENT_CELL,
      )}
      data-current={chosen ? '' : undefined}
      data-framed=""
      data-invalid={invalid ? '' : undefined}
    >
      <Icon className="task-option-number-idle" decorative name="edit" size="xs" />
      <span className="task-option-number-idle">{idle}</span>
      <Input
        aria-invalid={invalid || undefined}
        aria-label={label}
        autoComplete="off"
        className="task-option-number text-label"
        inputMode="numeric"
        maxLength={maxLength}
        onBlur={() => setTyping(null)}
        onChange={(event) => {
          const digits = event.target.value.replace(/\D/g, '')
          setTyping(digits)
          onChange(digits)
        }}
        value={typing ?? value}
      />
      {unit}
    </label>
  )
}

type MoreChoicesProps = {
  choices: readonly OptionChoice<string>[]
  value: string
  /** 弹层里排几列。 */
  columns: number
  onChange: (value: string) => void
  onClose: () => void
  /** 列表里没有的自己填：`accept` 把输入的字变成值，还不完整时为 null。 */
  other: {
    label: string
    /** 现在的值是自己填的时写在框里，否则为空串。 */
    value: string
    maxLength: number
    accept: (raw: string) => string | null
  }
}

/** 「更多」弹层：其余的常用项，最后一格自己填。 */
export function MoreChoices({
  choices,
  columns,
  onChange,
  onClose,
  other,
  value,
}: MoreChoicesProps) {
  const [text, setText] = useState(other.value)
  return (
    <div className="flex flex-col gap-1 p-1">
      <div
        className="grid gap-0.5"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {choices.map((choice) => (
          <button
            aria-pressed={choice.value === value}
            className="flex h-9 ui-state cursor-pointer items-center gap-2 rounded-sm ui-focus-row px-2.5 text-body-sm text-on-surface ui-focus aria-pressed:bg-state-active aria-pressed:font-semibold"
            key={choice.value}
            onClick={() => {
              onChange(choice.value)
              onClose()
            }}
            type="button"
          >
            {choice.icon === undefined ? null : <Icon decorative name={choice.icon} size="sm" />}
            {choice.label}
          </button>
        ))}
      </div>
      <Input
        aria-label={other.label}
        autoComplete="off"
        className="h-9 rounded-sm px-2.5 text-body-sm"
        maxLength={other.maxLength}
        onChange={(event) => {
          setText(event.target.value)
          const accepted = other.accept(event.target.value)
          if (accepted !== null) onChange(accepted)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (other.accept(text) !== null) onClose()
        }}
        placeholder={other.label}
        spellCheck={false}
        value={text}
      />
    </div>
  )
}
