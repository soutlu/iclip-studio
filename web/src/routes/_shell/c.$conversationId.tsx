import { createFileRoute, Link, redirect, useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { ConversationRoute } from '@/features/conversations'
import { shotContentIdSchema } from '@/features/storyboard'
import { taskRevisionMessage } from '@/features/tasks'
import { canAuditAll, ensureSessionUser, hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { canonicalUuid } from '@/shared/lib/uuid'
import type { ComposerPart } from '@/shared/ui/composer'
import { ARTIFACT_SEARCH_KEY, WORKSPACE_FILE_SEARCH_KEY, WorkbenchHost } from '@/shared/workbench'
import { conversationsReturnSearch } from '../-conversations-return'
import { useRequestedTask } from '../-use-requested-task'

const ConversationSearchSchema = z.object({
  [ARTIFACT_SEARCH_KEY]: z.string().optional().catch(undefined),
  [WORKSPACE_FILE_SEARCH_KEY]: z.string().optional().catch(undefined),
  content: shotContentIdSchema.optional().catch(undefined),
  frame: z.int().positive().optional().catch(undefined),
  sheet: z.undefined().optional().catch(undefined),
  shot: z.int().positive().optional().catch(undefined),
  take: z.string().optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
  video: z.string().min(1).optional().catch(undefined),
})

export const Route = createFileRoute('/_shell/c/$conversationId')({
  beforeLoad: async ({ params, search }) => {
    if (!hasPermission(await ensureSessionUser(), PERMISSION.agentRead)) {
      throw redirect({ to: '/' })
    }
    const canonical = canonicalUuid(params.conversationId)
    if (canonical !== null && canonical !== params.conversationId) {
      throw redirect({ params: { conversationId: canonical }, search, to: '/c/$conversationId' })
    }
  },
  component: ConversationIndexRoute,
  staticData: { rightPanel: ConversationWorkbenchPanel },
  validateSearch: ConversationSearchSchema,
})

function ConversationIndexRoute() {
  const { conversationId } = Route.useParams()
  const navigate = useNavigate()
  const navigateHere = Route.useNavigate()
  const requestedTask = Route.useSearch({ select: (search) => search.task })
  const { data: user } = useUser()
  // 待修改的单在已有对话里继续：只填修改意见与上一版视频，不发送；已不是待修改的单不填
  const [prefill, setPrefill] = useState<{
    conversationId: string
    parts: readonly ComposerPart[]
  } | null>(null)
  if (prefill !== null && prefill.conversationId !== conversationId) setPrefill(null)
  useRequestedTask(requestedTask, {
    failureMessage: '读取需求单失败，无法填入修改意见',
    onLoaded: (task) => {
      const parts = taskRevisionMessage(task)
      if (parts !== null) setPrefill({ conversationId, parts })
    },
  })
  useEffect(() => {
    if (requestedTask === undefined) return
    void navigateHere({ replace: true, search: (prev) => ({ ...prev, task: undefined }) })
  }, [navigateHere, requestedTask])
  return (
    <ConversationRoute
      prefill={prefill?.parts}
      backLink={
        canAuditAll(user) ? (
          <Link
            className="shrink-0 rounded-xs text-primary ui-focus hover:underline"
            search={conversationsReturnSearch(conversationId)}
            to="/conversations"
          >
            回到全部任务
          </Link>
        ) : undefined
      }
      conversationId={conversationId}
      key={conversationId}
      onForked={
        hasPermission(user, PERMISSION.agentRun)
          ? (forked) => {
              void navigate({ params: { conversationId: forked }, to: '/c/$conversationId' })
            }
          : undefined
      }
      sourceLink={(sourceId) => (
        <Link
          className="shrink-0 rounded-xs text-primary ui-focus hover:underline"
          params={{ conversationId: sourceId }}
          to="/c/$conversationId"
        >
          查看源任务
        </Link>
      )}
    />
  )
}

function ConversationWorkbenchPanel() {
  const { conversationId } = useParams({ strict: false })
  if (conversationId === undefined) return null
  return <WorkbenchHost conversationId={conversationId} key={conversationId} />
}
