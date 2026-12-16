import { createFileRoute, redirect } from '@tanstack/react-router'
import { TasksRoute } from '@/features/tasks'
import { ensureSessionUser } from '@/shared/auth'
import { listFromSearch, searchFromList, tasksSearchSchema } from '../-tasks-search'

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
  return (
    <TasksRoute
      list={listFromSearch(search)}
      onListChange={(next) => void navigate({ replace: true, search: searchFromList(next) })}
      onOpenTask={(task) => void navigate({ search: (prev) => ({ ...prev, task }) })}
    />
  )
}
