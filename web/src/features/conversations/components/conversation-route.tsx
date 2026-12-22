import type { ReactNode } from 'react'
import { useUser, useUsersDirectory } from '@/shared/auth'
import {
  useConversation,
  useConversationReadOnly,
  useConversationRefresh,
} from '@/shared/conversation/use-conversation'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { useShellChrome } from '@/shared/shell'
import { IconButton } from '@/shared/ui/button'
import type { ComposerPart } from '@/shared/ui/composer'
import { Tag } from '@/shared/ui/tag'
import { useCachedConversationCollection } from '../conversations.api'
import { ConversationTimeline } from './conversation-timeline'

type ConversationRouteProps = {
  conversationId: string
  backLink?: ReactNode
  onForked?: ((conversationId: string) => void) | undefined
  sourceLink?: (conversationId: string) => ReactNode
  /** 每给一组新的内容，就用它整体替换输入框里的内容，不发送。 */
  prefill?: readonly ComposerPart[] | undefined
}

export function ConversationRoute({
  conversationId,
  backLink,
  onForked,
  prefill,
  sourceLink,
}: ConversationRouteProps) {
  const conversation = useConversation(conversationId)
  useConversationRefresh(conversationId)
  const collection = useCachedConversationCollection(conversationId)
  const readOnly = useConversationReadOnly(conversationId)
  const { data: user } = useUser()
  const ownMine = conversation !== undefined && conversation.ownerUserId === user?.id
  const { nameOf } = useUsersDirectory(readOnly && !ownMine)
  const ownerName = conversation === undefined ? undefined : nameOf(conversation.ownerUserId)
  const forkedFrom = conversation?.forkedFrom ?? undefined
  const deleted = conversation !== undefined && conversation.deletedAt !== null
  const readOnlyLabel = deleted ? '已删除' : '只读'
  const ownerPhrase = ownMine
    ? '自己的任务'
    : ownerName === undefined
      ? undefined
      : `${ownerName} 的任务`
  const noteOwner = ownMine ? '当前账号' : ownerName === undefined ? '其他账号' : ` ${ownerName}`
  const readOnlyNote = `该任务属于${noteOwner}${deleted ? '，已删除' : ''}，仅可查看`
  const chrome = useShellChrome()

  return (
    <main className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <header
        className={cn(
          'group/pane-header flex h-13 shrink-0 items-center gap-3 border-b-[0.5px] border-chat-hairline pr-2 pl-4',
          chrome.sidebarOverlay && 'pr-14 pl-14',
        )}
        data-pane-drag-handle
      >
        <h1 className="min-w-0 truncate text-body font-semibold text-on-surface">
          {conversation?.title}
        </h1>
        {collection === undefined ? null : (
          <Tag className="max-w-40 shrink-0" title={`所属合集：${collection.name}`} variant="soft">
            <Icon decorative name="folder" size="xs" />
            <span className="truncate">{collection.name}</span>
          </Tag>
        )}
        {readOnly ? (
          <Tag className="shrink-0" variant="soft">
            <Icon decorative name="preview" size="xs" />
            {ownerPhrase === undefined ? readOnlyLabel : `${readOnlyLabel} · ${ownerPhrase}`}
          </Tag>
        ) : null}
        {chrome.chat === undefined ? null : (
          <div className="ml-auto flex shrink-0 items-center gap-1 opacity-0 group-focus-within/pane-header:opacity-100 group-hover/pane-header:opacity-100 touch:opacity-100">
            {chrome.onSwapPanes === undefined ? null : (
              <IconButton
                label="交换对话与工作台"
                name="swap-panes"
                onClick={chrome.onSwapPanes}
                size="sm"
              />
            )}
            <IconButton
              label="折叠对话"
              name="panel-left"
              onClick={chrome.chat.onCollapse}
              size="sm"
            />
          </div>
        )}
      </header>
      <ConversationTimeline
        connections={{ conversationId }}
        conversationId={conversationId}
        feedback
        forkedFrom={
          forkedFrom === undefined || sourceLink === undefined
            ? undefined
            : { link: sourceLink(forkedFrom), turn: conversation?.forkTurn ?? 0 }
        }
        onForked={onForked}
        prefill={prefill}
        readOnly={readOnly ? { backLink, note: readOnlyNote } : undefined}
      />
    </main>
  )
}
