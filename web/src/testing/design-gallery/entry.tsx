import '@/app/globals.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { initTheme } from '@/shared/lib/theme'
import { Toaster } from '@/shared/ui/toast'
import { TooltipProvider } from '@/shared/ui/tooltip'
import { DesignGallery } from './design-gallery'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('找不到 #root 挂载节点')
}

initTheme()

createRoot(rootElement).render(
  <StrictMode>
    <TooltipProvider>
      <DesignGallery />
      <Toaster />
    </TooltipProvider>
  </StrictMode>,
)
