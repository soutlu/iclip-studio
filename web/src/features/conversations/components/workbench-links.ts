import { createContext, use } from 'react'
import { useWorkspaceFileLink } from '@/shared/workbench'

/** 对话旁没有工作台时（如 Agent 测试预览），由页面提供打开工作区文件的函数；为 `null` 时文件链接进工作台。 */
export const OpenFileContext = createContext<((path: string) => void) | null>(null)

/** 对话里文件链接的去处；`workbench` 为 `true` 时链接进工作台，并提供子代理面板入口。 */
export const useFileLinks = (): { open: (path: string) => void; workbench: boolean } => {
  const own = use(OpenFileContext)
  const workbenchLink = useWorkspaceFileLink()
  return own === null
    ? { open: workbenchLink.open, workbench: true }
    : { open: own, workbench: false }
}
