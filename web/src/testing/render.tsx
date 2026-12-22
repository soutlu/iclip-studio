import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, type RenderOptions } from '@testing-library/react'
import { createContext, use, type ReactElement, type ReactNode } from 'react'
import { ConversationClientProvider } from '@/shared/conversation/conversation-client-provider'
import { TooltipProvider } from '@/shared/ui/tooltip'
import {
  ArtifactRegistry,
  WorkbenchOpenRequestProvider,
  WorkbenchRegistryProvider,
} from '@/shared/workbench'
import type { ChatServer } from './chat-server'
import { FakeSocket } from './ws'

export const renderWithTooltip = (ui: ReactElement, options: RenderOptions = {}) => {
  const Inner = options.wrapper
  return render(ui, {
    ...options,
    wrapper: ({ children }) => (
      <TooltipProvider>
        {Inner === undefined ? children : <Inner>{children}</Inner>}
      </TooltipProvider>
    ),
  })
}

const SubjectContext = createContext<ReactNode>(null)

const useSubject = () => use(SubjectContext)

export const renderWithProviders = async (
  ui: ReactNode,
  {
    chats,
    initialPath = '/',
    registry = new ArtifactRegistry(),
  }: {
    /** 对话内容从哪个假后端来；缺省用全局的 `mockChats`。 */
    chats?: ChatServer
    initialPath?: string
    registry?: ArtifactRegistry
  } = {},
) => {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  const socket = new FakeSocket(chats)
  const createSocket = () => socket as unknown as WebSocket
  const rootRoute = createRootRoute({ component: useSubject })
  const conversationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/c/$conversationId',
  })
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    routeTree: rootRoute.addChildren([conversationRoute]),
  })
  await router.load()

  const tree = (subject: ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <ConversationClientProvider createSocket={createSocket}>
        <WorkbenchRegistryProvider registry={registry}>
          <WorkbenchOpenRequestProvider>
            <TooltipProvider>
              <SubjectContext value={subject}>
                <RouterProvider router={router} />
              </SubjectContext>
            </TooltipProvider>
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </ConversationClientProvider>
    </QueryClientProvider>
  )
  const result = render(tree(ui))
  await act(async () => {})

  return {
    ...result,
    queryClient,
    rerender: (next: ReactNode) => result.rerender(tree(next)),
    router,
    socket,
  }
}
