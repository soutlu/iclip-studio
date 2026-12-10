import { Fragment, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import {
  MenuRadioGroup,
  MenuRadioItem,
  MenuRoot,
  MenuSeparator,
  MenuSurface,
  MenuTrigger,
} from '@/shared/ui/menu'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'

export type GenerationPickerOption = {
  value: string
  label?: string
  leading?: ReactNode
  disabled?: boolean
  hint?: string | undefined
  /** 第二行说明；给了就排成两行（粗体名在上，说明在下），不再显示 leading 与 hint。 */
  detail?: string
  title?: string
  /** 在这一项前画分隔线。 */
  separatorBefore?: boolean
}

const SIZED_TEXT_CLASS = 'col-start-1 row-start-1 max-w-full truncate'

type GenerationPickerProps = {
  label: string
  value: string
  text: string
  leading?: ReactNode
  /** 键上可能显示的全部文字：键宽取其中最宽的一个，换选项时后面的控件不挪位。 */
  sizingTexts?: readonly string[]
  options: readonly GenerationPickerOption[]
  disabled: boolean
  onChange: (value: string) => void
  className?: string
  description?: string
}

export function GenerationPicker({
  className,
  description,
  disabled,
  label,
  leading,
  onChange,
  options,
  sizingTexts,
  text,
  value,
}: GenerationPickerProps) {
  const trigger = (
    <MenuTrigger asChild disabled={disabled}>
      <button
        aria-label={label}
        className={cn('storyboard-bar-control storyboard-bar-picker ui-state ui-focus', className)}
        title={description === undefined ? text : undefined}
        type="button"
      >
        {leading}
        {sizingTexts === undefined ? (
          <span className="storyboard-bar-picker-text">{text}</span>
        ) : (
          // 所有文字叠在同一格里撑出键宽，只露出当前的一个，靠左排
          <span className="storyboard-bar-picker-text grid justify-items-start">
            <span className={SIZED_TEXT_CLASS}>{text}</span>
            {sizingTexts
              .filter((sizing) => sizing !== text)
              .map((sizing) => (
                <span aria-hidden className={cn(SIZED_TEXT_CLASS, 'invisible')} key={sizing}>
                  {sizing}
                </span>
              ))}
          </span>
        )}
        <Icon className="storyboard-bar-picker-chevron" decorative name="expand" size="xs" />
      </button>
    </MenuTrigger>
  )
  return (
    <MenuRoot>
      {description === undefined ? (
        trigger
      ) : (
        <TooltipRoot>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side="top">{description}</TooltipContent>
        </TooltipRoot>
      )}
      <MenuSurface
        align="start"
        aria-label={label}
        aria-labelledby={undefined}
        className="storyboard-bar-menu"
        collisionPadding={16}
        side="top"
        sideOffset={8}
      >
        <MenuRadioGroup onValueChange={onChange} value={value}>
          {options.map((option) => {
            const optionLabel = option.label ?? option.value
            return (
              <Fragment key={option.value}>
                {option.separatorBefore === true ? <MenuSeparator /> : null}
                <MenuRadioItem
                  className={option.detail === undefined ? undefined : 'storyboard-menu-row'}
                  disabled={option.disabled === true}
                  textValue={optionLabel}
                  title={option.title}
                  value={option.value}
                >
                  {option.detail === undefined ? (
                    <span className="storyboard-bar-option">
                      {option.leading === undefined ? null : (
                        <span className="storyboard-bar-option-leading">{option.leading}</span>
                      )}
                      <span className="storyboard-bar-option-label">{optionLabel}</span>
                      {option.hint === undefined ? null : (
                        <small className="storyboard-bar-option-hint">{option.hint}</small>
                      )}
                    </span>
                  ) : (
                    <span className="storyboard-menu-row-copy">
                      <span className="storyboard-menu-row-title">
                        <strong>{optionLabel}</strong>
                      </span>
                      <span className="storyboard-menu-row-detail">{option.detail}</span>
                    </span>
                  )}
                </MenuRadioItem>
              </Fragment>
            )
          })}
        </MenuRadioGroup>
      </MenuSurface>
    </MenuRoot>
  )
}
