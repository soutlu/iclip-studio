import { useState } from 'react'
import { colorDisplayName, type StyleColorOption } from '@/shared/style-images'
import { Button } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { ANY_COLOR, sameColor } from '../task-form'
import { FieldError } from './task-field-controls'

/** 这一款可选的颜色：还在查、查到了（可能为空），或读不到（原因与重试）。 */
export type ColorChoices =
  | { status: 'pending' }
  | { status: 'ready'; options: readonly StyleColorOption[]; note?: string }
  | { status: 'failed'; message: string; onRetry: () => void }

type ProductColorFieldProps = {
  /** 读屏用的名字，如「第 1 款商品的颜色」。 */
  label: string
  value: string
  onChange: (color: string) => void
  choices: ColorChoices
  error?: string | undefined
}

/**
 * 一款商品的颜色，只能从这款商品图上的颜色和「不限颜色」里单选，不能手填。色样用该颜色的第一张商品图；
 * 已存的颜色和某个选项只差大小写时算选中那一项（存的值不变）。已存的颜色对不上任何选项（旧草稿、复制来的单）
 * 时不显示为选中，并提示重新选择；还在查或读不到时不提示。读不到时仍可选「不限颜色」。
 */
export function ProductColorField({
  choices,
  error,
  label,
  onChange,
  value,
}: ProductColorFieldProps) {
  if (choices.status === 'pending') {
    return (
      <div
        aria-hidden
        className="h-(--control-height-sm) w-44 rounded-full bg-surface-container-low motion-safe:animate-pulse"
      />
    )
  }

  const options = choices.status === 'ready' ? choices.options : []
  const stored = value.trim()
  const selected = sameColor(stored, ANY_COLOR)
    ? ANY_COLOR
    : (options.find((option) => sameColor(option.color, stored))?.color ?? '')
  const stale = choices.status === 'ready' && stored !== '' && selected === ''
  const message = error ?? (stale ? '请重新选择颜色' : undefined)

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <ChipGroup
          aria-invalid={message === undefined ? undefined : true}
          aria-label={label}
          className="gap-1.5"
          onValueChange={(next) => {
            // 再点当前项会报空值；点回已匹配的那一项也不改存的写法
            if (next === '' || next === selected) return
            onChange(next)
          }}
          type="single"
          value={selected}
        >
          {options.map((option) => (
            <FilterChip className="pl-1.5" key={option.color} value={option.color}>
              <Swatch key={option.url} url={option.url} />
              {colorDisplayName(option.color)}
            </FilterChip>
          ))}
          <FilterChip value={ANY_COLOR}>{ANY_COLOR}</FilterChip>
        </ChipGroup>
        {choices.status === 'failed' ? (
          <span className="flex items-center gap-2">
            <span className="text-caption text-error" role="alert">
              {choices.message}
            </span>
            <Button onClick={choices.onRetry} size="compact" variant="outlined">
              重试
            </Button>
          </span>
        ) : choices.note === undefined ? null : (
          <span className="text-caption text-on-surface-variant">{choices.note}</span>
        )}
      </div>
      <FieldError message={message} />
    </div>
  )
}

/** 色样：这个颜色的第一张商品图，读不到就留空圆。 */
function Swatch({ url }: { url: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="block size-5 shrink-0 overflow-hidden rounded-full border-[0.5px] border-border bg-surface-container">
      {failed ? null : (
        <img alt="" className="size-full object-cover" onError={() => setFailed(true)} src={url} />
      )}
    </span>
  )
}

/** 只读的颜色：一个静态的小标签。 */
export function ProductColorText({ value }: { value: string }) {
  return (
    <span className="inline-flex h-(--control-height-sm) items-center self-start rounded-full border border-chip-border px-3 text-body-sm text-on-surface-variant">
      {value.trim() === '' ? '未指定颜色' : value}
    </span>
  )
}
