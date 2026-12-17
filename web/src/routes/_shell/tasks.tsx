import { createFileRoute, redirect } from '@tanstack/react-router'
import { TasksRoute } from '@/features/tasks'
import { ensureSessionUser } from '@/shared/auth'
import { TaskRelatedConversations } from '../-task-related-conversations'
import {
  detailFromSearch,
  listFromSearch,
  searchFromDetail,
  searchFromList,
  tasksSearchSchema,
} from '../-tasks-search'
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
      detail={detailFromSearch(search)}
      list={listFromSearch(search)}
      // 列表的搜索有防抖，晚到的一次不能把刚打开的详情冲掉
      onDetailChange={(next) =>
        void navigate({ replace: true, search: (prev) => ({ ...prev, ...searchFromDetail(next) }) })
      }
      onListChange={(next) =>
        void navigate({
          replace: true,
          search: (prev) => ({ ...searchFromList(next), task: prev.task, tab: prev.tab }),
        })
      }
      onOpenTask={(task) =>
        void navigate({
          search: (prev) => ({ ...prev, ...searchFromDetail({ taskId: task, tab: 'progress' }) }),
        })
      }
      relatedContent={(taskId) => <TaskRelatedConversations taskId={taskId} />}
    />
  )
}
