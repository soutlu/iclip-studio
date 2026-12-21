import { useState } from 'react'
import { cn } from '@/shared/lib/utils'
import { ClapperMascot } from '@/shared/ui/clapper-mascot'
import { BufferingOverlay } from './buffering-overlay'

/** 等数据时盖在播放区上的提示；`compact` 用在封面、播放键这种几十像素的小块上。 */
export function MediaBuffering({ compact = false }: { compact?: boolean }) {
  // 场记板动画第一次用要先下载，画出来之前先用转圈顶着，等待提示不能空着
  const [drawn, setDrawn] = useState(false)
  return (
    <BufferingOverlay compact={compact} drawn={drawn}>
      <ClapperMascot
        className={cn(compact && 'size-6', !drawn && 'opacity-0')}
        onReady={() => setDrawn(true)}
      />
    </BufferingOverlay>
  )
}
