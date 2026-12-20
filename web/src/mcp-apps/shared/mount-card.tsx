import './card.css'

import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { z } from 'zod'
import { TooltipProvider } from '@/shared/ui/tooltip'

// 宿主的 CSP 不放行 eval：zod 默认会试着用 new Function 编译校验函数，试探本身就会记一次 CSP 违规
z.config({ jitless: true })

/** 挂载一张卡片。 */
export function mountCard(card: ReactNode) {
  const root = document.getElementById('root')
  if (root === null) throw new Error('找不到 #root 挂载节点')
  createRoot(root).render(
    <StrictMode>
      <TooltipProvider>{card}</TooltipProvider>
    </StrictMode>,
  )
}
