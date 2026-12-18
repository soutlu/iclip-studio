import { createFileRoute, redirect } from '@tanstack/react-router'
import { TasksRoute } from '@/features/tasks'
import { ensureSessionUser } from '@/shared/auth'
import { TaskRelatedConversations } from '../-task-related-conversations'
import { listFromSearch, searchFromList, tasksSearchSchema } from '../-tasks-search'
import { useStartTaskCreation } from '../-use-start-task-creation'

export const Route = createFileRoute('/_shell/tasks')({
  beforeLoad: async () => {
    if (!(await ensureSessionUser())) {
      throw redirect({ to: '/' })
    }
  },
  component: TasksPage,
  validateSearch: tasksSearchSchema,
})

function TasksPage() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const creation = useStartTaskCreation()
  return (
    <TasksRoute
      creation={creation}
      expanded={search.task ?? null}
      list={listFromSearch(search)}
      // 展开与收起各记一条历史，前进后退跟着走；读不到或删掉的单收起时替换当前这条
      onExpandedChange={(task, { replace = false } = {}) =>
        void navigate({ replace, search: (prev) => ({ ...prev, task: task ?? undefined }) })
      }
      // 列表的搜索有防抖，晚到的一次不能把刚展开的单冲掉
      onListChange={(next) =>
        void navigate({
          replace: true,
          search: (prev) => ({ ...searchFromList(next), task: prev.task }),
        })
      }
      relatedContent={(taskId) => <TaskRelatedConversations taskId={taskId} />}
    />
  )
}
