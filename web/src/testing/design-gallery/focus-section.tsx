import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input } from '@/shared/ui/field'
import { GalleryCard, SectionBlock } from './layout-primitives'

// 与 agent-config 的「新分类」按钮同一套类
const DASHED_ADD_CLASS =
  'inline-flex h-(--control-height-compact) ui-state cursor-pointer items-center gap-1 rounded-sm border ui-focus-dashed border-dashed border-border px-2.5 text-body-sm whitespace-nowrap text-on-surface-variant ui-focus aria-disabled:cursor-not-allowed aria-disabled:text-disabled-text'

// 与筛选弹层里的一行同一套类
const ROW_CLASS =
  'flex w-full ui-state cursor-pointer items-start gap-2.5 rounded-sm px-2.5 py-2 text-left text-body-sm text-on-surface ui-focus ui-focus-row'

function FocusCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <GalleryCard className="flex flex-col gap-4 p-5">
      <span className="text-caption text-on-surface-muted">{label}</span>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </GalleryCard>
  )
}

export function FocusSection() {
  const [segValue, setSegValue] = useState('day')

  return (
    <SectionBlock meta="按 Tab 依次查看" title="焦点">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <FocusCard label="常规：1px 环加光晕">
          <Button variant="outlined">取消</Button>
          <IconButton label="设置" name="settings" variant="outlined" />
        </FocusCard>

        <FocusCard label="实心：环外留 2px 缝">
          <Button variant="primary">生成</Button>
          <Button variant="inverted">保存</Button>
        </FocusCard>

        <FocusCard label="虚线：聚焦时收成实线">
          <button className={DASHED_ADD_CLASS} type="button">
            <Icon decorative name="add" size="xs" />
            新分类
          </button>
        </FocusCard>

        <FocusCard label="内描边：列表行、分段、输入槽">
          <ChipGroup
            aria-label="时间范围"
            onValueChange={(v) => {
              if (v) setSegValue(v)
            }}
            size="compact"
            type="single"
            value={segValue}
            variant="segmented"
          >
            <FilterChip value="day" variant="segmented">
              今天
            </FilterChip>
            <FilterChip value="week" variant="segmented">
              本周
            </FilterChip>
          </ChipGroup>
          <Input aria-label="名称" className="w-40" placeholder="名称" />
          <button className={ROW_CLASS} type="button">
            列表中的一行
          </button>
        </FocusCard>
      </div>
    </SectionBlock>
  )
}
