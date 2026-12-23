import { useRef, type CSSProperties } from 'react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import { ANY_COLOR, sameColor, toggleColor, type StyleForm } from '../task-form'
import type { StyleInfo } from './style-catalog'
import { FieldError, ReadFailureNote } from './task-field-controls'
import { StyleTile } from './task-style-tile'
import { tileColumns } from './tile-columns'
import type { StyleSelection } from './use-style-selection'

type StyleColorsProps = {
  style: StyleForm
  info: StyleInfo
  selection: StyleSelection
  /** 商品总数已到上限，不能再多选颜色。 */
  full: boolean
  invalid: boolean
  onChange: (style: StyleForm) => void
  onRetry: () => void
}

/**
 * 一款的颜色，可多选：商品库里有的点选，名称用它的原值；没有的填进输入框（可一次多个），按回车成为一格，
 * 取消后移除。颜色读不到时照样能填。
 */
export function StyleColors({
  full,
  info,
  invalid,
  onChange,
  onRetry,
  selection,
  style,
}: StyleColorsProps) {
  const { colorError, colorText, takeColors, typeColor } = selection
  const scrollRef = useRef<HTMLDivElement>(null)
  const failure = info.error ?? info.colorsError
  const reading = info.colors === null && failure === null
  const options = info.colors ?? []
  const order = options.map((option) => option.color)
  const isChosen = (color: string) => style.colors.some((each) => sameColor(each, color))
  const typedOf = ({ colors }: StyleForm) =>
    colors.filter((color) => color !== ANY_COLOR && order.every((each) => !sameColor(each, color)))
  const typed = typedOf(style)
  const count = reading ? 0 : options.length + typed.length
  const any = isChosen(ANY_COLOR)
  const tile = (color: string, url: string | null) => ({
    'aria-checked': isChosen(color),
    'aria-label': color,
    disabled: full && !isChosen(color) && !any && style.colors.length > 0,
    label: color,
    onClick: () => onChange(toggleColor(style, color, order)),
    role: 'checkbox',
    url,
  })
  const add = () => {
    const added = takeColors()?.find(({ styleNo }) => styleNo === style.styleNo)
    if (added === undefined || typedOf(added).length === typed.length) return
    // 新加的格子排在最后，等画出来再滚到那里
    requestAnimationFrame(() => {
      const scroll = scrollRef.current
      if (scroll !== null) scroll.scrollTop = scroll.scrollHeight
    })
  }
  return (
    <div
      aria-label={`${style.styleNo} 的颜色，可多选`}
      className="flex min-h-0 flex-1 flex-col gap-3"
      role="group"
    >
      {failure === null ? null : <ReadFailureNote message={failure} onRetry={onRetry} />}
      <div className="flex shrink-0 flex-col gap-1" data-field={count === 0 ? 'colors' : undefined}>
        <div className="flex items-center gap-2.5">
          <Input
            aria-invalid={colorError !== null || (invalid && count === 0) || undefined}
            aria-label="颜色"
            autoComplete="off"
            flat
            onChange={(event) => typeColor(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              // 组合键回车是提交整张表单
              if (event.metaKey || event.ctrlKey) return
              event.preventDefault()
              add()
            }}
            placeholder={count === 0 ? '填写颜色，可一次多个' : '填写其他颜色，可一次多个'}
            spellCheck={false}
            trailingAction={
              colorText.trim() === '' ? null : (
                <span className="shrink-0 text-label text-on-surface-muted">按回车添加</span>
              )
            }
            value={colorText}
            wrapperClassName="min-w-0 flex-1"
          />
          <Button
            aria-pressed={any}
            className="shrink-0 rounded-md font-normal text-on-surface-variant aria-pressed:border-2 aria-pressed:border-action-neutral aria-pressed:font-semibold aria-pressed:text-on-surface"
            onClick={() => {
              // 改选「不限颜色」时，还没加上的颜色不要了
              if (!any) typeColor('')
              onChange(toggleColor(style, ANY_COLOR, order))
            }}
            size="md"
            variant="outlined"
          >
            {ANY_COLOR}
          </Button>
        </div>
        <FieldError message={colorError ?? undefined} />
      </div>
      {reading ? (
        <div aria-label="正在读取颜色" className="task-style-scroll" role="status">
          <div className="task-style-grid" style={{ '--columns': 2 } as CSSProperties}>
            {[0, 1, 2, 3].map((index) => (
              <span
                className="rounded-md bg-surface-container-low motion-safe:animate-pulse"
                key={index}
              />
            ))}
          </div>
        </div>
      ) : count === 0 ? null : (
        <div className="task-style-scroll" ref={scrollRef}>
          <div
            className="task-style-grid"
            data-field="colors"
            data-invalid={invalid ? '' : undefined}
            style={{ '--columns': tileColumns(count, 2) } as CSSProperties}
          >
            {options.map(({ color, url }) => (
              <StyleTile key={color} {...tile(color, url)} />
            ))}
            {typed.map((color) => (
              <StyleTile key={color} {...tile(color, null)} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
