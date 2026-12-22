import { useState } from 'react'
import type { LightboxGallery, LightboxMedia } from '@/shared/ui/media-lightbox'
import { useCardRuntime } from './card-runtime-context'

type Viewed = LightboxGallery | LightboxMedia

/** 点开面板里的图和视频：宿主支持全屏时放大看，不支持时在面板里原位看（见 `InlineViewer`）。 */
export function usePanelViewer() {
  const { canExpand, expand } = useCardRuntime()
  const [media, setMedia] = useState<Viewed | null>(null)
  return {
    close: () => setMedia(null),
    media,
    open: (next: Viewed) => {
      if (canExpand) expand(next)
      else setMedia(next)
    },
  }
}

export type PanelViewer = ReturnType<typeof usePanelViewer>
