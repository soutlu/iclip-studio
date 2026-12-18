import { useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import {
  conversationStatus,
  useConversationRows,
  useOwnTaskConversations,
} from '@/features/conversations'
import type { TaskCreationStarter } from '@/features/tasks'

type Conversations = Parameters<TaskCreationStarter['conversations']>[1]

export function useStartTaskCreation(): TaskCreationStarter {
  const navigate = useNavigate()
  return {
    conversations: (taskId, render) => <OwnTaskConversations render={render} taskId={taskId} />,
    open: (taskId, conversationId) => {
      void (conversationId === null
        ? navigate({ search: { task: taskId }, to: '/' })
        : navigate({
            params: { conversationId },
            search: { task: taskId },
            to: '/c/$conversationId',
          }))
    },
  }
}

function OwnTaskConversations({
  render,
  taskId,
}: {
  render: Conversations
  taskId: string
}): ReactNode {
  const query = useOwnTaskConversations(taskId)
  const rows = useConversationRows(query.data ?? [])
  return render({
    error: query.error,
    items:
      query.data === undefined
        ? undefined
        : rows.map(({ activity, id, title, updatedAt }) => ({
            id,
            status: conversationStatus(activity),
            title,
            updatedAt,
          })),
    pending: query.isPending,
    retry: () => void query.refetch(),
  })
}
