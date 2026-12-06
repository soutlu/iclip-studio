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
import { SectionHeader, SpecimenCard } from './specimen-chrome'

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
  const [iconQuery, setIconQuery] = useState('')
  const [iconSize, setIconSize] = useState<'sm' | 'md' | 'lg'>('md')

  const filteredIcons = ICON_NAMES.filter((name) =>
    name.toLowerCase().includes(iconQuery.trim().toLowerCase()),
  )

  const handleCopyIcon = (name: IconName) => {
    void navigator.clipboard?.writeText(name)
    toast.success(`已复制图标名称：${name}`)
  }

  return (
    <>
      <section className="flex scroll-mt-20 flex-col gap-6" id="buttons">
        <SectionHeader
          description="通过标本顶栏实时切换加载与禁用态，直接验证生产 Button 与 IconButton 表现。"
          eyebrow="Actions"
          index="04"
          title="按钮与图标按钮"
        />

        <SpecimenCard
          dotGrid
          importPath="@/shared/ui/button"
          title="Button 全变体与尺寸矩阵"
          toolbar={
            <>
              <div className="flex items-center gap-2 text-label text-on-surface-variant">
                <Switch
                  aria-label="切换加载中状态"
                  checked={btnLoading}
                  onCheckedChange={setBtnLoading}
                />
                <span>加载态</span>
              </div>
              <div className="flex items-center gap-2 text-label text-on-surface-variant">
                <Switch
                  aria-label="切换禁用状态"
                  checked={btnDisabled}
                  onCheckedChange={setBtnDisabled}
                />
                <span>禁用态</span>
              </div>
            </>
          }
        >
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-3">
              {BUTTON_VARIANTS.map((variant) => (
                <Button disabled={btnDisabled} key={variant} loading={btnLoading} variant={variant}>
                  {variant}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
              <Button
                disabled={btnDisabled}
                leadingIcon="sparkles"
                loading={btnLoading}
                size="lg"
                variant="primary"
              >
                大号主交付
              </Button>
              <Button
                disabled={btnDisabled}
                leadingIcon="add"
                loading={btnLoading}
                size="md"
                variant="inverted"
              >
                中号中性动作
              </Button>
              <Button disabled={btnDisabled} loading={btnLoading} size="compact" variant="outlined">
                紧凑工具栏按钮
              </Button>
              <div className="h-5 w-px bg-hairline" />
              {ICON_BTN_VARIANTS.map((variant) => (
                <IconButton
                  disabled={btnDisabled}
                  key={variant}
                  label={`图标按钮 ${variant}`}
                  name="settings"
                  tooltip={`变体：${variant}`}
                  variant={variant}
                />
              ))}
              <IconButton
                disabled={btnDisabled}
                label="大号图标按钮"
                name="play"
                size="lg"
                variant="tonal"
              />
              <IconButton
                disabled={btnDisabled}
                label="小号图标按钮"
                name="search"
                size="sm"
                variant="outlined"
              />
              <IconButton
                disabled={btnDisabled}
                label="极小图标按钮"
                name="close"
                size="xs"
                variant="standard"
              />
            </div>
          </div>
        </SpecimenCard>
      </section>

      <section className="flex scroll-mt-20 flex-col gap-6" id="fields">
        <SectionHeader
          description="业务目录严禁手写原生输入框，统一使用契约表单与选择原语。"
          eyebrow="Inputs & Controls"
          index="05"
          title="表单控件与选择原语"
        />

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <SpecimenCard importPath="@/shared/ui/field" title="文本输入、选择器与校验态">
            <div className="flex flex-col gap-3.5">
              <div className="flex flex-col gap-1.5">
                <span className="text-label text-on-surface-muted">带图标输入框</span>
                <Input
                  aria-label="常规输入框"
                  leadingIcon="search"
                  placeholder="请输入检索关键词"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <span className="text-label text-error">校验失败（aria-invalid）</span>
                  <Input
                    aria-invalid="true"
                    aria-label="错误态输入框"
                    defaultValue="格式不合规内容"
                    placeholder="校验失败示例"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-label text-on-surface-muted">禁用态</span>
                  <Input aria-label="禁用输入框" disabled placeholder="当前状态不可编辑" />
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-label text-on-surface-muted">下拉选择与文本域</span>
                <Select aria-label="模型选择器" defaultValue="v1">
                  <option value="v1">标准生成模型</option>
                  <option value="v2">高精度渲染模型</option>
                </Select>
                <Textarea aria-label="多行文本域" placeholder="请输入分镜描述内容" rows={3} />
              </div>
            </div>
          </SpecimenCard>

          <SpecimenCard
            importPath="@/shared/ui/{chip,tabs,switch,slider}"
            title="筛选胶囊、页签、开关与滑杆"
          >
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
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
                <TabsContent
                  className="pt-2.5 text-body-sm text-on-surface-variant"
                  value="overview"
                >
                  当前展示概览页签内容，遵循下划线高亮约定。
                </TabsContent>
                <TabsContent className="pt-2.5 text-body-sm text-on-surface-variant" value="params">
                  当前展示参数页签内容，切换状态由 Radix Tabs 托管。
                </TabsContent>
              </TabsRoot>

              <div className="flex flex-wrap items-center gap-6 border-t border-hairline pt-4">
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
                  <span className="text-ui text-on-surface-muted">受阻态（悬停说明）</span>
                </div>
              </div>

              <div className="flex flex-col gap-1.5 border-t border-hairline pt-4">
                <div className="flex items-center justify-between text-label text-on-surface-muted">
                  <span>音量增益（含中性刻度）</span>
                  <span className="font-mono tabular-nums">{sliderValue}%</span>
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
          </SpecimenCard>
        </div>
      </section>

      <section className="flex scroll-mt-20 flex-col gap-6" id="feedback">
        <SectionHeader
          description="统一语义徽标、标签、错误横幅与模态浮层原语，全站共用同一套焦点与动效契约。"
          eyebrow="Feedback & Overlays"
          index="06"
          title="状态反馈与浮层原语"
        />

        <SpecimenCard
          dotGrid
          importPath="@/shared/ui/{tag,status-badge,dialog,menu,popup}"
          title="状态标签与真实浮层交互"
        >
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2.5">
              {TAG_VARIANTS.map((variant) => (
                <Tag key={variant} variant={variant}>
                  Tag · {variant}
                </Tag>
              ))}
              <div className="h-4 w-px bg-hairline" />
              <StatusBadge appearance="label" kind="conversation" status="running" />
              <StatusBadge appearance="label" kind="conversation" status="approval" />
              <StatusBadge appearance="label" kind="conversation" status="completed" />
              <StatusBadge appearance="label" kind="conversation" status="failed" />
              <StatusBadge appearance="icon" kind="video" status="running" />
              <StatusBadge appearance="icon" kind="image" status="completed" />
            </div>

            <div className="rounded-md border border-hairline bg-card p-3.5">
              <InlineAlert
                action={{
                  label: '重试保存',
                  onClick: () => toast.success('已触发重试操作'),
                }}
                message="分镜保存失败，请重试保存"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => setDialogOpen(true)} variant="outlined">
                打开模态弹窗
              </Button>
              <PopupRoot>
                <PopupTrigger asChild>
                  <Button variant="outlined">打开浮层面板</Button>
                </PopupTrigger>
                <PopupSurface className="w-64 p-3.5 text-body-sm text-on-surface">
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
                触发 Toast 提示
              </Button>
            </div>
          </div>
        </SpecimenCard>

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

      <section className="flex scroll-mt-20 flex-col gap-6" id="icons">
        <SectionHeader
          description="从 @/shared/icons 动态读取全量注册表，点击任意图标直接复制名称。"
          eyebrow="Iconography"
          index="07"
          title={`共享图标库（${filteredIcons.length} / ${ICON_NAMES.length}）`}
        />

        <SpecimenCard
          importPath="@/shared/icons"
          title="全量图标检索"
          toolbar={
            <>
              <ChipGroup
                onValueChange={(value) => {
                  if (value === 'sm' || value === 'md' || value === 'lg') setIconSize(value)
                }}
                size="compact"
                type="single"
                value={iconSize}
                variant="segmented"
              >
                <FilterChip value="sm">sm</FilterChip>
                <FilterChip value="md">md</FilterChip>
                <FilterChip value="lg">lg</FilterChip>
              </ChipGroup>
              <Input
                aria-label="筛选图标名称"
                leadingIcon="search"
                onChange={(event) => setIconQuery(event.target.value)}
                placeholder="搜索图标名"
                value={iconQuery}
                wrapperClassName="w-52"
              />
            </>
          }
        >
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 xl:grid-cols-8">
            {filteredIcons.map((name) => (
              <button
                className="flex ui-state cursor-pointer flex-col items-center gap-2 rounded-md border border-hairline bg-surface p-3 text-on-surface ui-focus"
                key={name}
                onClick={() => handleCopyIcon(name)}
                type="button"
              >
                <Icon decorative name={name} size={iconSize} />
                <span className="w-full truncate text-center font-mono text-caption text-on-surface-muted">
                  {name}
                </span>
              </button>
            ))}
          </div>
        </SpecimenCard>
      </section>
    </>
  )
}
