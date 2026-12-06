import { useState } from 'react'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { Input, Textarea } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { MenuItem, MenuRoot, MenuSeparator, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { Slider } from '@/shared/ui/slider'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Switch } from '@/shared/ui/switch'
import { TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { Tag } from '@/shared/ui/tag'
import { toast } from '@/shared/ui/toast'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { GalleryCard, SectionBlock } from './layout-primitives'

const BUTTON_VARIANTS = ['primary', 'inverted', 'tonal', 'outlined', 'ghost', 'danger'] as const
const ICON_BTN_VARIANTS = ['standard', 'tonal', 'outlined', 'selected'] as const
const TAG_VARIANTS = ['solid', 'soft', 'success', 'running', 'error'] as const

export function ComponentSections() {
  const [btnLoading, setBtnLoading] = useState(false)
  const [btnDisabled, setBtnDisabled] = useState(false)
  const [chipValue, setChipValue] = useState('all')
  const [segValue, setSegValue] = useState('storyboard')
  const [tabValue, setTabValue] = useState('overview')
  const [switchOn, setSwitchOn] = useState(true)
  const [sliderValue, setSliderValue] = useState(50)
  const [dialogOpen, setDialogOpen] = useState(false)

  return (
    <SectionBlock
      action={
        <>
          <IconButton
            label="切换按钮加载态"
            name="spinner"
            onClick={() => setBtnLoading((v) => !v)}
            size="sm"
            tooltip="切换按钮加载态"
            variant={btnLoading ? 'selected' : 'outlined'}
          />
          <IconButton
            label="切换按钮禁用态"
            name="blocked"
            onClick={() => setBtnDisabled((v) => !v)}
            size="sm"
            tooltip="切换按钮禁用态"
            variant={btnDisabled ? 'selected' : 'outlined'}
          />
        </>
      }
      title="组件"
    >
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <GalleryCard className="flex flex-col justify-between gap-4 p-5">
          <div className="flex flex-wrap items-center gap-2.5">
            {BUTTON_VARIANTS.map((variant) => (
              <Button disabled={btnDisabled} key={variant} loading={btnLoading} variant={variant}>
                {variant}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
            <Button
              disabled={btnDisabled}
              leadingIcon="sparkles"
              loading={btnLoading}
              size="lg"
              variant="primary"
            >
              lg
            </Button>
            <Button
              disabled={btnDisabled}
              leadingIcon="add"
              loading={btnLoading}
              size="md"
              variant="inverted"
            >
              md
            </Button>
            <Button disabled={btnDisabled} loading={btnLoading} size="compact" variant="outlined">
              compact
            </Button>
            <div className="mx-1 h-5 w-px bg-hairline" />
            {ICON_BTN_VARIANTS.map((variant) => (
              <IconButton
                disabled={btnDisabled}
                key={variant}
                label={`图标按钮 ${variant}`}
                name="settings"
                size="sm"
                tooltip={variant}
                variant={variant}
              />
            ))}
          </div>
        </GalleryCard>

        <GalleryCard className="flex flex-col justify-between gap-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ChipGroup onValueChange={setChipValue} type="single" value={chipValue}>
              <FilterChip value="all">全部</FilterChip>
              <FilterChip value="image">图片</FilterChip>
              <FilterChip value="video">视频</FilterChip>
            </ChipGroup>
            <ChipGroup
              onValueChange={(v) => {
                if (v) setSegValue(v)
              }}
              size="compact"
              type="single"
              value={segValue}
              variant="segmented"
            >
              <FilterChip value="storyboard" variant="segmented">
                分镜
              </FilterChip>
              <FilterChip value="final-cut" variant="segmented">
                成片
              </FilterChip>
            </ChipGroup>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-hairline pt-3.5">
            <TabsRoot onValueChange={setTabValue} value={tabValue}>
              <TabsList variant="underline">
                <TabsTrigger value="overview">概览</TabsTrigger>
                <TabsTrigger value="params">参数</TabsTrigger>
              </TabsList>
            </TabsRoot>
            <div className="flex items-center gap-3">
              <Switch aria-label="开关示例" checked={switchOn} onCheckedChange={setSwitchOn} />
              <Switch
                aria-label="受阻开关"
                blockedReason="当前任务运行中，无法切换该选项"
                checked={false}
                onCheckedChange={() => undefined}
              />
            </div>
          </div>

          <div className="flex items-center gap-4 border-t border-hairline pt-3.5">
            <div className="flex-1">
              <Slider
                label="滑杆示例"
                mark={50}
                max={100}
                min={0}
                onChange={setSliderValue}
                value={sliderValue}
              />
            </div>
            <span className="w-9 text-right font-mono text-caption text-on-surface-muted tabular-nums">
              {sliderValue}
            </span>
          </div>
        </GalleryCard>

        <GalleryCard className="flex flex-col gap-3 p-5">
          <Input aria-label="检索输入" leadingIcon="search" placeholder="检索关键词" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              aria-invalid="true"
              aria-label="校验错误"
              defaultValue="格式不合规"
              placeholder="校验失败"
            />
            <Input aria-label="禁用输入" disabled placeholder="不可编辑" />
          </div>
          <Textarea aria-label="多行文本" placeholder="分镜描述" rows={2} />
        </GalleryCard>

        <GalleryCard className="flex flex-col justify-between gap-4 p-5">
          <div className="flex flex-wrap items-center gap-2">
            {TAG_VARIANTS.map((variant) => (
              <Tag key={variant} variant={variant}>
                {variant}
              </Tag>
            ))}
            <StatusBadge appearance="label" kind="conversation" status="running" />
            <StatusBadge appearance="label" kind="conversation" status="approval" />
            <StatusBadge appearance="icon" kind="video" status="running" />
            <StatusBadge appearance="icon" kind="image" status="completed" />
          </div>

          <InlineAlert
            action={{ label: '重试', onClick: () => toast.success('已触发重试') }}
            message="分镜保存失败"
          />

          <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-3.5">
            <Button onClick={() => setDialogOpen(true)} size="compact" variant="outlined">
              弹窗
            </Button>
            <PopupRoot>
              <PopupTrigger asChild>
                <Button size="compact" variant="outlined">
                  浮层
                </Button>
              </PopupTrigger>
              <PopupSurface className="w-56 p-3 text-body-sm text-on-surface">
                PopupSurface
              </PopupSurface>
            </PopupRoot>
            <MenuRoot>
              <MenuTrigger asChild>
                <Button size="compact" trailingIcon="expand" variant="outlined">
                  菜单
                </Button>
              </MenuTrigger>
              <MenuSurface>
                <MenuItem icon="copy" onSelect={() => toast.success('已复制')}>
                  复制
                </MenuItem>
                <MenuSeparator />
                <MenuItem destructive icon="delete" onSelect={() => toast.error('已删除')}>
                  删除
                </MenuItem>
              </MenuSurface>
            </MenuRoot>
            <TooltipRoot>
              <TooltipTrigger asChild>
                <Button size="compact" variant="ghost">
                  提示
                </Button>
              </TooltipTrigger>
              <TooltipContent>Tooltip</TooltipContent>
            </TooltipRoot>
            <Button onClick={() => toast.success('已保存')} size="compact" variant="tonal">
              Toast
            </Button>
          </div>
        </GalleryCard>
      </div>

      <DialogRoot onOpenChange={setDialogOpen} open={dialogOpen}>
        <DialogSurface>
          <DialogHeader closeLabel="关闭弹窗" title="弹窗示例" />
          <DialogBody className="text-body text-on-surface-variant">
            DialogSurface 原语。
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setDialogOpen(false)} variant="outlined">
              关闭
            </Button>
            <Button onClick={() => setDialogOpen(false)} variant="primary">
              确认
            </Button>
          </DialogFooter>
        </DialogSurface>
      </DialogRoot>
    </SectionBlock>
  )
}
