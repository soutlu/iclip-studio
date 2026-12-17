import { useState } from 'react'
import { colorDisplayName, type StyleColorOption } from '@/shared/style-images'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { ANY_COLOR, MAX_COLOR_CHARS, sameColor } from '../task-form'
import { FieldError } from './task-field-controls'

type ProductColorFieldProps = {
  /** 读屏用的名字，如「第 1 款商品的颜色」。 */
  label: string
  value: string
  onChange: (color: string) => void
  /** 该款在商品图库里的颜色；`null` 表示还在查。查不到（空数组）时退化为输入框。 */
  options: readonly StyleColorOption[] | null
  error?: string | undefined
}

/**
 * 一款商品的颜色。图库里有颜色时平铺成单选小标签（各颜色加「不限颜色」），色样用该颜色的第一张商品图；
 * 已存的颜色和某个选项只差大小写时算选中那一项（存的值不变），完全对不上的作为额外一项显示为选中。
 */
export function ProductColorField({
  error,
  label,
  onChange,
  options,
  value,
}: ProductColorFieldProps) {
  const invalid = error !== undefined || undefined
  if (options === null) {
    return (
      <div
        aria-hidden
        className="h-(--control-height-sm) w-44 rounded-full bg-surface-container-low motion-safe:animate-pulse"
      />
    )
  }
  if (options.length === 0) {
    return (
      <div className="flex flex-col gap-1">
        <Input
          aria-invalid={invalid}
          aria-label={label}
          autoComplete="off"
          className="h-(--control-height-md) w-48 max-w-full rounded-md px-3 text-body-sm"
          maxLength={MAX_COLOR_CHARS}
          onChange={(event) => onChange(event.target.value)}
          placeholder="填写颜色"
          value={value}
        />
        <FieldError message={error} />
      </div>
    )
  }

  const stored = value.trim()
  const matched = options.find((option) => sameColor(option.color, stored))
  const extra = stored !== '' && matched === undefined && !sameColor(stored, ANY_COLOR)
  const selected = matched?.color ?? (sameColor(stored, ANY_COLOR) ? ANY_COLOR : stored)

  return (
    <div className="flex flex-col gap-1">
      <ChipGroup
        aria-invalid={invalid}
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
        {extra ? <FilterChip value={stored}>{stored}</FilterChip> : null}
        <FilterChip value={ANY_COLOR}>{ANY_COLOR}</FilterChip>
      </ChipGroup>
      <FieldError message={error} />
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
