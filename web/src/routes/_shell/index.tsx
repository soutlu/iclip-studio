import { createFileRoute, Navigate } from '@tanstack/react-router'
import { z } from 'zod'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { HomePage } from '../-home-page'

const homeSearchSchema = z.object({
  collection: z.uuid().optional().catch(undefined),
  same: z.uuid().optional().catch(undefined),
  reference: z.uuid().optional().catch(undefined),
  task: z.uuid().optional().catch(undefined),
})

export const Route = createFileRoute('/_shell/')({
  component: HomeRoute,
  validateSearch: homeSearchSchema,
})

function HomeRoute() {
  const { data: user } = useUser()
  if (!hasPermission(user, PERMISSION.agentRead) && hasPermission(user, PERMISSION.tasksRead)) {
    return <Navigate replace to="/tasks" />
  }
  return <HomePage />
}
