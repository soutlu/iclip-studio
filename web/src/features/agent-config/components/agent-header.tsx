import type { RefObject } from 'react'
import { Icon } from '@/shared/icons'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import {
  MenuRadioGroup,
  MenuRadioItem,
  MenuRoot,
  MenuSeparator,
  MenuSurface,
  MenuTrigger,
} from '@/shared/ui/menu'
import type { Agent, AgentVersion } from '../agents.api'
import { AgentSwitcher } from './agent-switcher'

const DRAFT = 'draft'

function PublisherAvatar({ name }: { name: string | null }) {
  return (
    <span
      aria-hidden
      className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-container-high text-caption font-medium text-on-surface-variant"
    >
      {name === null ? '' : Array.from(name)[0]}
    </span>
  )
}

function DraftDot() {
  return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-on-surface-variant" />
}

type AgentHeaderProps = {
  agents: readonly Agent[]
  agentEntryRef: RefObject<HTMLButtonElement | null>
  current: { id: string; name: string; category: string | null; activeVersionId: string | null }
  onCreateAgent: () => void
  onSelectAgent: (id: string) => void
  metaOpen: boolean
  onToggleMeta: () => void
  metaToggleRef: RefObject<HTMLButtonElement | null>
  versions: readonly AgentVersion[] | undefined
  viewingVersionId: string | null
  onViewVersion: (versionId: string | null) => void
  unpublished: boolean
}

export function AgentHeader({
  agents,
  agentEntryRef,
  current,
  metaOpen,
  metaToggleRef,
  onCreateAgent,
  onSelectAgent,
  onToggleMeta,
  onViewVersion,
  unpublished,
  versions,
  viewingVersionId,
}: AgentHeaderProps) {
  const viewing = versions?.find((item) => item.id === viewingVersionId)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <AgentSwitcher
        agents={agents}
        current={current}
        onCreateAgent={onCreateAgent}
        onSelectAgent={onSelectAgent}
        triggerRef={agentEntryRef}
      />
      <IconButton
        aria-pressed={metaOpen}
        className={cn(metaOpen && 'bg-state-active text-on-surface')}
        disabled={viewingVersionId !== null}
        label="编辑名称与说明"
        name="edit"
        onClick={onToggleMeta}
        ref={metaToggleRef}
        size="sm"
      />
      <IconButton label="新建 Agent" name="add" onClick={onCreateAgent} size="sm" />
      <span className="min-w-0 flex-1" />
      <MenuRoot>
        <MenuTrigger
          aria-label={`查看版本，当前：${viewing === undefined ? '草稿' : `v${viewing.version}`}`}
          className="inline-flex h-8 shrink-0 ui-state cursor-pointer items-center gap-1.5 rounded-full pr-2 pl-3 text-body text-on-surface tabular-nums ring-1 ui-focus ring-border ring-inset data-[state=open]:bg-state-active"
        >
          {viewing === undefined ? (
            <>
              草稿
              {unpublished ? <DraftDot /> : null}
            </>
          ) : (
            `v${viewing.version}`
          )}
          <Icon className="text-on-surface-faint" decorative name="expand" size="sm" />
        </MenuTrigger>
        <MenuSurface align="end" className="min-w-58">
          <MenuRadioGroup
            onValueChange={(value) => onViewVersion(value === DRAFT ? null : value)}
            value={viewingVersionId ?? DRAFT}
          >
            <MenuRadioItem aria-label={unpublished ? '草稿，有未发布的修改' : '草稿'} value={DRAFT}>
              <span className="flex min-w-0 flex-1 items-center gap-3">
                <span className="flex-1">草稿</span>
                {unpublished ? <DraftDot /> : null}
              </span>
            </MenuRadioItem>
            {versions !== undefined && versions.length > 0 ? <MenuSeparator /> : null}
            {versions?.map((item) => {
              const isCurrent = item.id === current.activeVersionId
              const when = formatRelativeTime(item.createdAt)
              return (
                <MenuRadioItem
                  aria-label={[
                    `v${item.version}`,
                    isCurrent ? '当前版本' : null,
                    item.createdByName,
                    when,
                  ]
                    .filter((part) => part !== null)
                    .join('，')}
                  key={item.id}
                  value={item.id}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="tabular-nums">v{item.version}</span>
                    {isCurrent ? (
                      <span className="inline-flex h-4.5 items-center rounded-xs bg-inverse-surface px-1.5 text-caption font-medium text-inverse-on-surface">
                        当前
                      </span>
                    ) : null}
                    <span className="ml-auto pl-3 text-label text-on-surface-variant tabular-nums">
                      {when}
                    </span>
                    <PublisherAvatar name={item.createdByName} />
                  </span>
                </MenuRadioItem>
              )
            })}
          </MenuRadioGroup>
        </MenuSurface>
      </MenuRoot>
    </div>
  )
}
