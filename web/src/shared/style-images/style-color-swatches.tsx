import { useState } from 'react'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'

/** 一种颜色：接口给的颜色名原值，和这个颜色下第一张图的预览地址。 */
export type StyleColorOption = {
  readonly color: string
  readonly url: string
}

type StyleColorSwatchesProps = {
  options: readonly StyleColorOption[]
  value: string
  onValueChange: (color: string) => void
}

// 接口给的颜色名多是全大写，显示时按空格或连字符分词、首字母大写：DARK BROWN → Dark Brown
const displayName = (color: string) =>
  color.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (head) => head.toUpperCase())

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
        const name = displayName(color)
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
