import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { ANY_COLOR, MAX_PRODUCTS, productCountOf, sameColor, type StyleForm } from '../task-form'
import type { StyleCatalog } from './style-catalog'
import { TaskCover } from './task-cover'
import type { StyleSelection } from './use-style-selection'

/** 第一个颜色的图；还没选颜色或「不限颜色」时是这款的第一张图。 */
const coverOf = (
  { colors, imageUrls }: StyleForm,
  options: readonly { color: string; url: string }[],
) => {
  const [color = ''] = colors
  const shown =
    color === '' || color === ANY_COLOR
      ? options[0]
      : options.find((option) => sameColor(option.color, color))
  const url = imageUrls[color]?.[0] ?? shown?.url ?? ''
  return url === '' ? null : url
}

type StyleTabsProps = {
  styles: readonly StyleForm[]
  catalog: StyleCatalog
  selection: StyleSelection
}

/** 已选的各款：正在看的一款写出款号与颜色，带「换一款」和「移除」；其余只留小图。 */
export function StyleTabs({ catalog, selection, styles }: StyleTabsProps) {
  const { busy, current, picking, pickNew, pickOther, remove, show } = selection
  if (styles.length === 0) return null
  return (
    <div aria-label="商品" className="flex shrink-0 flex-wrap items-center gap-1" role="group">
      {styles.map((style) => {
        const { styleNo } = style
        const active = style === current
        const options = catalog.infoOf(styleNo).colors ?? []
        const colors = style.colors
          .map((color) => options.find((option) => sameColor(option.color, color))?.color ?? color)
          .join('、')
        return (
          <div
            className={cn(
              'flex min-w-0 items-center rounded-md',
              active && 'bg-state-active pr-1.5',
            )}
            key={styleNo}
          >
            <button
              aria-label={colors === '' ? styleNo : `${styleNo} ${colors}`}
              aria-pressed={active}
              className={cn(
                'flex h-12 min-w-0 ui-state cursor-pointer items-center gap-2.5 rounded-md text-left ui-focus',
                active ? 'pr-2 pl-1.5' : 'px-1',
              )}
              disabled={busy}
              onClick={() => show(styleNo)}
              title={colors === '' ? styleNo : `${styleNo} ${colors}`}
              type="button"
            >
              <TaskCover className="size-9 rounded-sm" url={coverOf(style, options)} />
              {active ? (
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-body-sm font-semibold">{styleNo}</span>
                  <span className="truncate text-caption text-on-surface-muted">
                    {colors !== '' ? colors : options.length > 0 ? '选择颜色' : '填写颜色'}
                  </span>
                </span>
              ) : null}
            </button>
            {active ? (
              <>
                {picking ? null : (
                  <IconButton label="换一款" name="edit" onClick={pickOther} size="sm" />
                )}
                {styles.length > 1 ? (
                  <IconButton
                    disabled={busy}
                    label={`移除 ${styleNo}`}
                    name="close"
                    onClick={() => remove(styleNo)}
                    size="sm"
                  />
                ) : null}
              </>
            ) : null}
          </div>
        )
      })}
      {current === null || productCountOf(styles) >= MAX_PRODUCTS ? null : (
        <IconButton
          className="size-12 rounded-md inset-ring inset-ring-hairline"
          disabled={busy}
          label="再加一款"
          name="add"
          onClick={pickNew}
        />
      )}
    </div>
  )
}
