import { useState, type ReactNode } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { DialogRoot, DialogSurface, DialogTitle } from '@/shared/ui/dialog'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { PeopleGlyph } from './people-glyph'
import { RAISE_ON_HOVER_CLASS, RAISED_CLASS, TRAY_SURFACE_CLASS } from './settings-surface'
import { UsersSection } from './users-section'
import { VideoGlyph } from './video-glyph'
import { INITIAL_VIDEO_MODELS_DRAFT } from '../video-models-draft'
import { VideoModelsSection } from './video-models-section'

type SettingsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type Section = 'users' | 'video'

const SECTIONS = {
  users: {
    glyph: PeopleGlyph,
    label: '用户',
    subtitle: '为成员设置角色和配置组，修改后立即生效',
  },
  video: {
    glyph: VideoGlyph,
    label: '视频模型',
    subtitle: '为每个组分配出片模型、默认模型和视频超分模型，保存后立即生效',
  },
} as const

const SECTION_PANEL_CLASS = 'flex min-h-0 flex-1 flex-col'

/** 「设置」弹窗：固定高度托盘容器，头部右上角的分段页签在「用户」与「视频模型」两个分区间切换。 */
export function SettingsDialog({ onOpenChange, open }: SettingsDialogProps) {
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface
        aria-describedby={undefined}
        bare
        className={cn(
          TRAY_SURFACE_CLASS,
          'h-[min(560px,84vh)] max-w-[720px] gap-3.5 overflow-hidden rounded-xl p-4 shadow-[var(--shadow-3),0_0_0_1px_var(--color-panel-line),var(--shadow-specular)] max-sm:h-[88vh] max-sm:rounded-b-none',
        )}
      >
        <SettingsContent onClose={() => onOpenChange(false)} open={open} />
      </DialogSurface>
    </DialogRoot>
  )
}

/**
 * 弹窗内容。「视频模型」分区需 `model:manage`，没有该权限时不显示页签，只有「用户」分区。
 * 选中的分区与视频模型未保存的改动存在这里：切换分区时保留，弹窗关闭后随内容卸载丢弃。
 */
function SettingsContent({ onClose, open }: { onClose: () => void; open: boolean }) {
  const canManageVideoModels = hasPermission(useUser().data, PERMISSION.modelManage)
  const [section, setSection] = useState<Section>('users')
  const [videoDraft, setVideoDraft] = useState(INITIAL_VIDEO_MODELS_DRAFT)

  if (!canManageVideoModels)
    return (
      <>
        <SettingsHeader onClose={onClose} section="users" />
        {open ? <UsersSection /> : null}
      </>
    )

  return (
    <TabsRoot
      className="flex min-h-0 flex-1 flex-col gap-3.5"
      onValueChange={(value) => setSection(value === 'video' ? 'video' : 'users')}
      value={section}
    >
      <SettingsHeader
        onClose={onClose}
        section={section}
        tabs={
          <TabsList aria-label="设置分区" className="shrink-0" variant="segmented">
            {(['users', 'video'] as const).map((key) => (
              <TabsTrigger key={key} value={key}>
                {SECTIONS[key].label}
              </TabsTrigger>
            ))}
          </TabsList>
        }
      />
      {open ? (
        <>
          <TabsContent className={SECTION_PANEL_CLASS} value="users">
            <UsersSection />
          </TabsContent>
          <TabsContent className={SECTION_PANEL_CLASS} value="video">
            <VideoModelsSection draft={videoDraft} onDraftChange={setVideoDraft} />
          </TabsContent>
        </>
      ) : null}
    </TabsRoot>
  )
}

function SettingsHeader({
  onClose,
  section,
  tabs,
}: {
  onClose: () => void
  section: Section
  tabs?: ReactNode
}) {
  const { glyph: Glyph, subtitle } = SECTIONS[section]
  return (
    <header className="flex shrink-0 items-center gap-3">
      <span className={cn(RAISED_CLASS, 'grid size-9.5 shrink-0 place-items-center rounded-md')}>
        <Glyph aria-hidden className="size-4.75 [--icon-fill-color:var(--color-tone-slate)]" />
      </span>
      <div className="min-w-0 flex-1">
        <DialogTitle className="text-title font-semibold">设置</DialogTitle>
        <p className="truncate text-body-sm text-on-surface-faint">{subtitle}</p>
      </div>
      {tabs}
      {/* 公共 Dialog 未导出 Radix Close 原语；此处为受控弹窗，直接调用回调关闭 */}
      <IconButton
        className={cn(
          RAISE_ON_HOVER_CLASS,
          'size-8 shrink-0 text-on-surface-variant hover:text-on-surface',
        )}
        label="关闭设置"
        name="close"
        onClick={onClose}
        size="sm"
      />
    </header>
  )
}
