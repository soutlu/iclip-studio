import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { EnhanceNotices } from '@/app/enhance-notices'
import { IdentityConversationClientProvider } from '@/app/identity-conversation-client'
import { router } from '@/app/router'
import { workbenchRegistry } from '@/app/workbench-registry'
import { queryClient } from '@/shared/api/query-client'
import { Toaster } from '@/shared/ui/toast'
import { TooltipProvider } from '@/shared/ui/tooltip'
import { WorkbenchOpenRequestProvider, WorkbenchRegistryProvider } from '@/shared/workbench'

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <IdentityConversationClientProvider>
        <EnhanceNotices />
        <WorkbenchRegistryProvider registry={workbenchRegistry}>
          <WorkbenchOpenRequestProvider>
            <TooltipProvider>
              <RouterProvider router={router} />
            </TooltipProvider>
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </IdentityConversationClientProvider>
      <Toaster />
    </QueryClientProvider>
  )
}
