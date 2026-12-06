import { useState } from 'react'
import { ICON_NAMES, Icon, type IconName } from '@/shared/icons'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { Input, Select, Textarea } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { MenuItem, MenuRoot, MenuSeparator, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { Slider } from '@/shared/ui/slider'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Switch } from '@/shared/ui/switch'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { Tag } from '@/shared/ui/tag'
import { toast } from '@/shared/ui/toast'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'

const BUTTON_VARIANTS = ['primary', 'inverted', 'tonal', 'outlined', 'ghost', 'danger'] as const
const ICON_BTN_VARIANTS = ['standard', 'tonal', 'outlined', 'selected'] as const
const TAG_VARIANTS = ['solid', 'soft', 'success', 'running', 'error'] as const

export function ComponentSections() {
  const [chipValue, setChipValue] = useState('all')
  const [segValue, setSegValue] = useState('storyboard')
  const [tabValue, setTabValue] = useState('overview')
  const [switchOn, setSwitchOn] = useState(true)
  const [sliderValue, setSliderValue] = useState(50)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [iconQuery, setIconQuery] = useState('')

  const filteredIcons = ICON_NAMES.filter((name) =>
    name.toLowerCase().includes(iconQuery.trim().toLowerCase()),
  )

  const handleCopyIcon = (name: IconName) => {
    void navigator.clipboard?.writeText(name)
    toast.success(`已复制图标名称：${name}`)
  }

  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-4" id="buttons">
        <h2 className="text-title-lg font-medium text-on-surface">按钮与图标按钮</h2>
        <div className="flex flex-col gap-4 rounded-md border border-hairline bg-card p-5 shadow-card">
          <div className="flex flex-wrap items-center gap-3">
            {BUTTON_VARIANTS.map((variant) => (
              <Button key={variant} variant={variant}>
                {variant}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button leadingIcon="sparkles" size="lg" variant="primary">
              大号主按钮
            </Button>
            <Button leadingIcon="add" size="md" variant="inverted">
              中号中性动作
            </Button>
            <Button size="compact" variant="outlined">
              紧凑按钮
            </Button>
            <Button loading variant="primary">
              处理中
            </Button>
            <Button disabled variant="tonal">
              已禁用
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            {ICON_BTN_VARIANTS.map((variant) => (
              <IconButton
                key={variant}
                label={`图标按钮 ${variant}`}
                name="settings"
                tooltip={`变体：${variant}`}
                variant={variant}
              />
            ))}
            <IconButton label="大号图标按钮" name="play" size="lg" variant="tonal" />
            <IconButton label="小号图标按钮" name="search" size="sm" variant="outlined" />
            <IconButton label="极小图标按钮" name="close" size="xs" variant="standard" />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-4" id="fields">
        <h2 className="text-title-lg font-medium text-on-surface">表单控件与选择原语</h2>
        <div className="grid grid-cols-1 gap-4 rounded-md border border-hairline bg-card p-5 shadow-card md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <Input aria-label="常规输入框" leadingIcon="search" placeholder="请输入检索关键词" />
            <Input
              aria-invalid="true"
              aria-label="错误态输入框"
              defaultValue="格式不合规内容"
              placeholder="校验失败示例"
            />
            <Input aria-label="禁用输入框" disabled placeholder="当前状态不可编辑" />
            <Select aria-label="模型选择器" defaultValue="v1">
              <option value="v1">标准生成模型</option>
              <option value="v2">高精度渲染模型</option>
            </Select>
            <Textarea aria-label="多行文本域" placeholder="请输入分镜描述内容" rows={3} />
          </div>

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <span className="text-label text-on-surface-muted">筛选胶囊与分段切换</span>
              <ChipGroup onValueChange={setChipValue} type="single" value={chipValue}>
                <FilterChip value="all">全部</FilterChip>
                <FilterChip value="image">图片</FilterChip>
                <FilterChip value="video">视频</FilterChip>
              </ChipGroup>
              <ChipGroup
                onValueChange={setSegValue}
                type="single"
                value={segValue}
                variant="segmented"
              >
                <FilterChip value="storyboard">分镜</FilterChip>
                <FilterChip value="final-cut">成片</FilterChip>
              </ChipGroup>
            </div>

            <TabsRoot onValueChange={setTabValue} value={tabValue}>
              <TabsList variant="underline">
                <TabsTrigger value="overview">概览</TabsTrigger>
                <TabsTrigger value="params">参数</TabsTrigger>
              </TabsList>
              <TabsContent className="pt-2 text-body-sm text-on-surface-variant" value="overview">
                当前展示概览页签内容。
              </TabsContent>
              <TabsContent className="pt-2 text-body-sm text-on-surface-variant" value="params">
                当前展示参数页签内容。
              </TabsContent>
            </TabsRoot>

            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <Switch
                  aria-label="自动保存开关"
                  checked={switchOn}
                  onCheckedChange={setSwitchOn}
                />
                <span className="text-ui text-on-surface">自动保存</span>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  aria-label="受阻开关示例"
                  blockedReason="当前任务运行中，无法切换该选项"
                  checked={false}
                  onCheckedChange={() => undefined}
                />
                <span className="text-ui text-on-surface-muted">受阻开关</span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-label text-on-surface-muted">
                <span>音量增益</span>
                <span className="font-mono">{sliderValue}%</span>
              </div>
              <Slider
                label="音量增益"
                mark={50}
                max={100}
                min={0}
                onChange={setSliderValue}
                value={sliderValue}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-4" id="feedback">
        <h2 className="text-title-lg font-medium text-on-surface">反馈、状态徽标与浮层</h2>
        <div className="flex flex-col gap-4 rounded-md border border-hairline bg-card p-5 shadow-card">
          <div className="flex flex-wrap items-center gap-3">
            {TAG_VARIANTS.map((variant) => (
              <Tag key={variant} variant={variant}>
                Tag {variant}
              </Tag>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge appearance="label" kind="conversation" status="running" />
            <StatusBadge appearance="label" kind="conversation" status="approval" />
            <StatusBadge appearance="label" kind="conversation" status="completed" />
            <StatusBadge appearance="label" kind="conversation" status="failed" />
            <StatusBadge appearance="icon" kind="video" status="running" />
            <StatusBadge appearance="icon" kind="image" status="completed" />
          </div>
          <InlineAlert
            action={{
              label: '重试保存',
              onClick: () => toast.success('已触发重试操作'),
            }}
            message="分镜保存失败，请重试保存"
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => setDialogOpen(true)} variant="outlined">
              打开弹窗
            </Button>
            <PopupRoot>
              <PopupTrigger asChild>
                <Button variant="outlined">打开浮层</Button>
              </PopupTrigger>
              <PopupSurface className="w-64 p-3 text-body-sm text-on-surface">
                真实 PopupSurface 浮层面板内容。
              </PopupSurface>
            </PopupRoot>
            <MenuRoot>
              <MenuTrigger asChild>
                <Button trailingIcon="expand" variant="outlined">
                  下拉菜单
                </Button>
              </MenuTrigger>
              <MenuSurface>
                <MenuItem icon="copy" onSelect={() => toast.success('已复制配置')}>
                  复制配置
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  destructive
                  icon="delete"
                  onSelect={() => toast.error('已触发危险项演示')}
                >
                  删除条目
                </MenuItem>
              </MenuSurface>
            </MenuRoot>
            <TooltipRoot>
              <TooltipTrigger asChild>
                <Button variant="ghost">悬停提示</Button>
              </TooltipTrigger>
              <TooltipContent>来自 TooltipProvider 的真实提示框</TooltipContent>
            </TooltipRoot>
            <Button onClick={() => toast.success('已保存当前修改')} variant="tonal">
              触发成功提示
            </Button>
          </div>
        </div>

        <DialogRoot onOpenChange={setDialogOpen} open={dialogOpen}>
          <DialogSurface>
            <DialogHeader closeLabel="关闭弹窗" title="设计系统弹窗示例" />
            <DialogBody className="text-body text-on-surface-variant">
              该弹窗直接使用共享 DialogSurface 原语渲染，包含遮罩、焦点接管与动效。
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
      </section>

      <section className="flex flex-col gap-4" id="icons">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-title-lg font-medium text-on-surface">共享图标库</h2>
            <Tag variant="soft">
              {filteredIcons.length} / {ICON_NAMES.length}
            </Tag>
          </div>
          <Input
            aria-label="筛选图标名称"
            leadingIcon="search"
            onChange={(event) => setIconQuery(event.target.value)}
            placeholder="输入图标名过滤"
            value={iconQuery}
            wrapperClassName="w-64"
          />
        </div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
          {filteredIcons.map((name) => (
            <button
              className="flex ui-state cursor-pointer flex-col items-center gap-1.5 rounded-md border border-hairline bg-card p-2.5 text-on-surface ui-focus"
              key={name}
              onClick={() => handleCopyIcon(name)}
              type="button"
            >
              <Icon decorative name={name} size="md" />
              <span className="w-full truncate text-center font-mono text-caption text-on-surface-muted">
                {name}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
