import { useRef, useState, type RefObject } from 'react'
import { Icon } from '@/shared/icons'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import {
  SearchListInput,
  SearchListOptionContent,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
  type SearchListOption,
} from '@/shared/ui/search-list'
import { DEFAULT_CATEGORY_LABEL } from '../agent-category'
import type { Agent } from '../agents.api'
import { returnFocus } from '../return-focus'
import { CardBadge, CardGlyph } from './resource-card'

type AgentSwitcherProps = {
  agents: readonly Agent[]
  current: { id: string; name: string; category: string | null }
  triggerRef: RefObject<HTMLButtonElement | null>
  onSelectAgent: (id: string) => void
  onCreateAgent: () => void
}

/** 标题行的 Agent 切换：按分类分组、可搜索，末尾是「新建 Agent」。 */
export function AgentSwitcher({
  agents,
  current,
  onCreateAgent,
  onSelectAgent,
  triggerRef,
}: AgentSwitcherProps) {
  const [open, setOpen] = useState(false)
  const creatingRef = useRef(false)
  return (
    <PopupRoot onOpenChange={setOpen} open={open}>
      <PopupTrigger asChild>
        <button
          aria-label={`切换 Agent，当前：${current.name}`}
          className="flex h-10 max-w-[min(420px,100%)] min-w-0 ui-state cursor-pointer items-center gap-2.5 rounded-sm pr-2 pl-1 text-left text-on-surface ui-focus data-[state=open]:bg-state-active"
          ref={triggerRef}
          type="button"
        >
          <CardGlyph className="size-9" name="agent" />
          <span className="min-w-0 truncate text-title font-semibold">{current.name}</span>
          {current.category === null ? null : (
            <CardBadge>
              <span className="max-w-32 truncate font-mono">{current.category}</span>
            </CardBadge>
          )}
          <Icon className="shrink-0 text-on-surface-faint" decorative name="expand" size="sm" />
        </button>
      </PopupTrigger>
      {open ? (
        <PopupSurface
          align="start"
          aria-label="切换 Agent"
          className="flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-32px)] flex-col overflow-y-auto overscroll-contain p-2 text-on-surface"
          onCloseAutoFocus={(event) => {
            // 不用弹层自带的还焦点：焦点是从搜索框交出来的，自带的做法连鼠标选一项都会画出焦点环
            event.preventDefault()
            if (creatingRef.current) creatingRef.current = false
            // 点了弹层外别的控件时焦点已在那里，不抢回来
            else if (document.activeElement === document.body) returnFocus(triggerRef.current)
          }}
          side="bottom"
          sideOffset={6}
        >
          <SwitcherList
            agents={agents}
            currentId={current.id}
            onCreate={() => {
              creatingRef.current = true
              setOpen(false)
              onCreateAgent()
            }}
            onSelect={(id) => {
              setOpen(false)
              if (id !== current.id) onSelectAgent(id)
            }}
          />
        </PopupSurface>
      ) : null}
    </PopupRoot>
  )
}

function SwitcherList({
  agents,
  currentId,
  onCreate,
  onSelect,
}: {
  agents: readonly Agent[]
  currentId: string
  onCreate: () => void
  onSelect: (id: string) => void
}) {
  const shown = agents.filter((agent) => agent.status === 'active' || agent.id === currentId)
  const unlisted = new Set(shown.filter((agent) => !agent.listed).map((agent) => agent.id))
  // 默认类排第一，其余分类按字母序；组内保持列表原有顺序
  const categories = [
    ...new Set(shown.flatMap((agent) => (agent.category === null ? [] : [agent.category]))),
  ].sort()
  const options: SearchListOption[] = [null, ...categories].flatMap((category) =>
    shown
      .filter((agent) => agent.category === category)
      .map((agent) => ({
        groupName: category ?? DEFAULT_CATEGORY_LABEL,
        id: agent.id,
        label: agent.name,
      })),
  )
  return (
    <SearchListRoot onSelect={onSelect} options={options} value={currentId}>
      <SearchListInput label="搜索 Agent" />
      <SearchListOptions
        label="Agent"
        renderGroupLabel={(group) =>
          group === DEFAULT_CATEGORY_LABEL ? group : <span className="font-mono">{group}</span>
        }
        renderOption={(option, { selected }) => (
          <SearchListOptionContent
            leading={
              <Icon
                className="shrink-0 text-on-surface-variant"
                decorative
                name="agent"
                size="sm"
              />
            }
            option={option}
            selected={selected}
            trailing={
              unlisted.has(option.id) ? (
                <span className="shrink-0 text-caption text-on-surface-faint">未上架</span>
              ) : null
            }
          />
        )}
      />
      <SearchListStatus label="Agent" renderEmpty={() => '无匹配结果'} />
      <div className="shrink-0 border-t border-hairline pt-1">
        <button
          className="flex min-h-10 w-full ui-state cursor-pointer items-center gap-2.5 rounded-sm px-3 py-2.5 text-left text-body ui-focus"
          onClick={onCreate}
          type="button"
        >
          <Icon className="shrink-0" decorative name="add" size="sm" />
          新建 Agent
        </button>
      </div>
    </SearchListRoot>
  )
}
