import { useState } from 'react'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { colorDisplayName } from './color-name'
import type { StyleColorOption } from './style-images.api'

type StyleColorSwatchesProps = {
  options: readonly StyleColorOption[]
  value: string
  onValueChange: (color: string) => void
}

/**
 * 按颜色单选的一排色卡：每个颜色一张代表图，颜色名只在提示和读屏里出现。
 * 整组一个 Tab 停靠点，方向键挪焦点，空格或回车选中；再点当前项不取消。
 */
export function StyleColorSwatches({ onValueChange, options, value }: StyleColorSwatchesProps) {
  return (
    <ChipGroup
      aria-label="颜色"
      // 负边距抵掉色卡的内边距，让图的外沿和款号输入框对齐
      className="-mx-1 shrink-0"
      onValueChange={(next) => {
        if (next !== '') onValueChange(next)
      }}
      type="single"
      value={value}
      variant="swatch"
    >
      {options.map(({ color, url }) => {
        const name = colorDisplayName(color)
        return (
          <TooltipRoot key={color}>
            <TooltipTrigger asChild>
              <FilterChip aria-label={name} value={color} variant="swatch">
                <SwatchImage key={url} url={url} />
              </FilterChip>
            </TooltipTrigger>
            {/* 上方是款号输入框，提示往下弹免得盖住它 */}
            <TooltipContent side="bottom">{name}</TooltipContent>
          </TooltipRoot>
        )
      })}
    </ChipGroup>
  )
}

// 「全部」在多选组里也是一项，按下它就是清空所选颜色
const ALL = '\u0000all'

type StyleColorFilterProps = {
  options: readonly StyleColorOption[]
  /** 选中的颜色（接口原值）；空数组即不按颜色筛。 */
  value: readonly string[]
  onValueChange: (colors: string[]) => void
}

/**
 * 按颜色多选筛图的一排色卡，最前面是「全部」：没选颜色时「全部」亮着，选了颜色再点「全部」回到不筛。
 * 色卡长相同 `StyleColorSwatches`，颜色名在提示和读屏里。
 */
export function StyleColorFilter({ onValueChange, options, value }: StyleColorFilterProps) {
  return (
    <ChipGroup
      aria-label="按颜色筛选"
      className="-mx-1 shrink-0"
      onValueChange={(next) => {
        const picked = next.filter((color) => color !== ALL)
        onValueChange(next.includes(ALL) && value.length > 0 ? [] : picked)
      }}
      type="multiple"
      value={value.length === 0 ? [ALL] : [...value]}
      variant="swatch"
    >
      {/* 多选时 Radix 标的是 aria-pressed，色卡的选中底色要另外跟上 */}
      <FilterChip
        className="text-caption aria-pressed:bg-state-active aria-pressed:text-on-surface"
        value={ALL}
        variant="swatch"
      >
        全部
      </FilterChip>
      {options.map(({ color, url }) => {
        const name = colorDisplayName(color)
        return (
          <TooltipRoot key={color}>
            <TooltipTrigger asChild>
              <FilterChip
                aria-label={name}
                className="aria-pressed:bg-state-active"
                value={color}
                variant="swatch"
              >
                <SwatchImage key={url} url={url} />
              </FilterChip>
            </TooltipTrigger>
            <TooltipContent side="bottom">{name}</TooltipContent>
          </TooltipRoot>
        )
      })}
    </ChipGroup>
  )
}

/** 色卡里的图：整张显示不裁切；读不到就只留空方块。按地址给 key，换了图失败状态跟着重置。 */
function SwatchImage({ url }: { url: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="block size-8 overflow-hidden rounded-xs border-[0.5px] border-border bg-surface-container">
      {failed ? null : (
        <img
          alt=""
          className="size-full object-contain"
          onError={() => setFailed(true)}
          src={url}
        />
      )}
    </span>
  )
}
