import type { CSSProperties } from 'react'
import { ANY_COLOR, sameColor, toggleColor, type StyleForm } from '../task-form'
import type { StyleInfo } from './style-catalog'
import { ReadFailureNote } from './task-field-controls'
import { StyleTile } from './task-style-tile'
import { tileColumns } from './tile-columns'

type StyleColorsProps = {
  style: StyleForm
  info: StyleInfo
  /** 商品总数已到上限，不能再多选颜色。 */
  full: boolean
  invalid: boolean
  onChange: (style: StyleForm) => void
  onRetry: () => void
}

/**
 * 一款的颜色，可多选，名称用商品库的原值。已存的颜色商品库里没有时也列出来，只能取消；颜色读不到时仍可选
 * 「不限颜色」。
 */
export function StyleColors({ full, info, invalid, onChange, onRetry, style }: StyleColorsProps) {
  const failure = info.error ?? info.colorsError
  if (info.colors === null && failure === null) {
    return (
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
    )
  }
  const options = info.colors ?? []
  const order = options.map((option) => option.color)
  const isChosen = (color: string) => style.colors.some((each) => sameColor(each, color))
  const unknown = style.colors.filter(
    (color) => color !== ANY_COLOR && order.every((each) => !sameColor(each, color)),
  )
  const tiles = [...options, ...unknown.map((color) => ({ color, url: null }))]
  const columns = tileColumns(tiles.length + 1, 2)
  const anySpan = columns - (tiles.length % columns)
  const toggle = (color: string) => onChange(toggleColor(style, color, order))
  // 换成「不限颜色」只会变少，不受上限影响
  const locked = (color: string) =>
    full &&
    !isChosen(color) &&
    color !== ANY_COLOR &&
    !isChosen(ANY_COLOR) &&
    style.colors.length > 0
  return (
    <>
      {failure === null ? null : <ReadFailureNote message={failure} onRetry={onRetry} />}
      <div className="task-style-scroll">
        <div
          aria-label={`${style.styleNo} 的颜色，可多选`}
          className="task-style-grid"
          data-field="colors"
          data-invalid={invalid ? '' : undefined}
          role="group"
          style={{ '--columns': columns } as CSSProperties}
        >
          {tiles.map(({ color, url }) => (
            <StyleTile
              aria-checked={isChosen(color)}
              aria-label={color}
              disabled={locked(color)}
              key={color}
              label={color}
              onClick={() => toggle(color)}
              role="checkbox"
              url={url}
            />
          ))}
          <StyleTile
            aria-checked={isChosen(ANY_COLOR)}
            aria-label={ANY_COLOR}
            className="task-style-tile-any"
            label={ANY_COLOR}
            onClick={() => toggle(ANY_COLOR)}
            role="checkbox"
            style={{ gridColumn: `span ${anySpan}` }}
            url={null}
          />
        </div>
      </div>
    </>
  )
}
