import { useId, useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { ListError, ListPending } from '@/shared/ui/list-state'
import { toast } from '@/shared/ui/toast'
import { useAllUsers } from '../users.api'
import {
  DEFAULT_VIDEO_GROUP,
  useSaveVideoModelGroups,
  useVideoModelGroups,
  videoGroupLabel,
  type VideoAllocation,
  type VideoModelGroup,
} from '../video-model-groups.api'
import type { VideoModelsDraft } from '../video-models-draft'
import { SECTION_CARD_CLASS, SECTION_FOOTER_CLASS } from './settings-surface'
import { VideoGroupSettings } from './video-group-settings'

const allocationOf = ({
  defaultModel,
  enhanceModel,
  models,
}: VideoAllocation): VideoAllocation => ({
  defaultModel,
  enhanceModel,
  models,
})

const sameAllocation = (a: VideoAllocation, b: VideoAllocation) =>
  a.defaultModel === b.defaultModel &&
  a.enhanceModel === b.enhanceModel &&
  a.models.join('\n') === b.models.join('\n')

type VideoModelsSectionProps = {
  /** 由弹窗持有，切换「用户」分区再切回时改动仍在，关闭弹窗即丢弃。 */
  draft: VideoModelsDraft
  onDraftChange: Dispatch<SetStateAction<VideoModelsDraft>>
}

/**
 * 「视频模型」设置分区：卡片左侧为组列表（竖排页签），右侧为选中组的分配；改动先留在本地，
 * 底栏「保存」逐组提交改过的组，保存失败的组保留改动并提示服务端原因。
 */
export function VideoModelsSection({ draft, onDraftChange }: VideoModelsSectionProps) {
  const groups = useVideoModelGroups()
  const users = useAllUsers()
  const save = useSaveVideoModelGroups()
  const summaryId = useId()
  const tabsId = useId()
  const panelId = useId()

  if (groups.isPending || users.isPending || groups.isError || users.isError) {
    return (
      <section className="flex min-h-0 flex-1 flex-col gap-3.5">
        <div className={SECTION_CARD_CLASS}>
          <div className="m-auto">
            {groups.isPending || users.isPending ? (
              <ListPending label="正在读取视频模型…" />
            ) : (
              <ListError
                message={errorMessageOf(groups.error ?? users.error, '读取视频模型分配失败')}
                onRetry={() => {
                  if (groups.isError) void groups.refetch()
                  if (users.isError) void users.refetch()
                }}
              />
            )}
          </div>
        </div>
        <footer className={cn(SECTION_FOOTER_CLASS, 'min-h-(--control-height-compact)')} />
      </section>
    )
  }

  const { enhanceModels, models } = groups.data
  const saved = groups.data.groups
  const current = (group: VideoModelGroup) => draft.edits[group.group] ?? group
  // 后台重新读取可能让服务端追上本地改动，只算仍有差异的组
  const changed = saved.filter((group) => !sameAllocation(current(group), group))
  const missingDefault = changed.filter((group) => {
    const allocation = current(group)
    return allocation.models.length > 0 && allocation.defaultModel === null
  })
  const selectedIndex = Math.max(
    0,
    saved.findIndex((group) => group.group === draft.selected),
  )
  const selected = saved[selectedIndex]
  const tabIdOf = (index: number) => `${tabsId}-${index}`
  const members = new Map<string, number>()
  for (const user of users.data) {
    const group = user.modelGroup ?? DEFAULT_VIDEO_GROUP
    members.set(group, (members.get(group) ?? 0) + 1)
  }

  const edit = (group: VideoModelGroup, allocation: VideoAllocation) =>
    onDraftChange((state) => {
      const { [group.group]: _previous, ...others } = state.edits
      return {
        ...state,
        edits: sameAllocation(allocation, group)
          ? others
          : { ...others, [group.group]: allocationOf(allocation) },
      }
    })

  const saveChanges = async () => {
    const outcomes = await save.mutateAsync(
      changed.map((group) => ({ group: group.group, ...allocationOf(current(group)) })),
    )
    const done = new Set(outcomes.flatMap((outcome) => ('saved' in outcome ? [outcome.group] : [])))
    onDraftChange((state) => ({
      ...state,
      edits: Object.fromEntries(Object.entries(state.edits).filter(([group]) => !done.has(group))),
    }))
    for (const outcome of outcomes) {
      if ('error' in outcome)
        toast.error(
          errorMessageOf(outcome.error, `${videoGroupLabel(outcome.group)}的视频模型保存失败`),
        )
    }
  }

  const blocked = missingDefault.length > 0
  const summary = blocked
    ? `${missingDefault.map((group) => videoGroupLabel(group.group)).join('、')} 还没选默认模型`
    : [
        `${saved.length} 个组`,
        `${models.length} 个出片模型`,
        enhanceModels.length > 0 ? `${enhanceModels.length} 个视频超分模型` : '',
      ]
        .filter(Boolean)
        .join(' · ')

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3.5">
      <div className={SECTION_CARD_CLASS}>
        <GroupTabs
          groups={saved}
          idOf={tabIdOf}
          members={members}
          onSelect={(group) => onDraftChange((state) => ({ ...state, selected: group }))}
          panelId={panelId}
          selectedIndex={selectedIndex}
          unassigned={(group) => current(group).models.length === 0}
        />
        {selected === undefined ? null : (
          <div
            aria-labelledby={tabIdOf(selectedIndex)}
            className="flex min-w-0 flex-1 flex-col overflow-y-auto"
            id={panelId}
            role="tabpanel"
          >
            <VideoGroupSettings
              allocation={current(selected)}
              disabled={save.isPending}
              enhanceModels={enhanceModels}
              label={videoGroupLabel(selected.group)}
              models={models}
              onChange={(allocation) => edit(selected, allocation)}
            />
          </div>
        )}
      </div>
      <footer className={cn(SECTION_FOOTER_CLASS, 'min-h-(--control-height-compact)')}>
        {blocked ? (
          <p className="truncate text-error" id={summaryId} role="alert">
            {summary}
          </p>
        ) : (
          <span id={summaryId}>{summary}</span>
        )}
        {changed.length === 0 ? null : (
          <Button
            aria-describedby={blocked ? summaryId : undefined}
            aria-disabled={blocked ? true : undefined}
            loading={save.isPending}
            onClick={() => {
              if (!blocked) void saveChanges()
            }}
            size="compact"
            variant="primary"
          >
            保存
          </Button>
        )}
      </footer>
    </section>
  )
}

type GroupTabsProps = {
  groups: readonly VideoModelGroup[]
  selectedIndex: number
  members: ReadonlyMap<string, number>
  unassigned: (group: VideoModelGroup) => boolean
  onSelect: (group: string) => void
  /** 第 `index` 个页签的 id，供面板 `aria-labelledby` 引用。 */
  idOf: (index: number) => string
  panelId: string
}

/** 竖排组列表（`tablist`）：每项两行，组名与成员数（没开任何出片模型时追加「未分配」）；上下方向键切换。 */
function GroupTabs({
  groups,
  idOf,
  members,
  onSelect,
  panelId,
  selectedIndex,
  unassigned,
}: GroupTabsProps) {
  const listRef = useRef<HTMLDivElement>(null)

  const navigate = (event: KeyboardEvent, index: number) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const next = Math.min(
      Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0),
      groups.length - 1,
    )
    const group = groups[next]
    if (group === undefined) return
    onSelect(group.group)
    listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
  }

  return (
    <div
      aria-label="配置组"
      aria-orientation="vertical"
      className="flex w-42 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-panel-line p-1.5"
      ref={listRef}
      role="tablist"
    >
      {groups.map((group, index) => {
        const isSelected = index === selectedIndex
        return (
          <button
            aria-controls={isSelected ? panelId : undefined}
            aria-selected={isSelected}
            className="flex ui-state cursor-pointer flex-col items-start gap-0.5 rounded-sm px-2.5 py-2 text-left ui-focus aria-selected:bg-state-active"
            id={idOf(index)}
            key={group.group}
            onClick={() => onSelect(group.group)}
            onKeyDown={(event) => navigate(event, index)}
            role="tab"
            tabIndex={isSelected ? 0 : -1}
            type="button"
          >
            <span
              className={cn(
                'max-w-full truncate text-ui text-on-surface',
                isSelected && 'font-medium',
              )}
            >
              {videoGroupLabel(group.group)}
            </span>
            <span className="max-w-full truncate text-label text-on-surface-faint tabular-nums">
              {members.get(group.group) ?? 0} 位成员
              {unassigned(group) ? (
                <>
                  {' · '}
                  <span className="text-warning">未分配</span>
                </>
              ) : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}
