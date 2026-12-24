import type { ReactNode } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import { recordVideoDownloaded } from '@/shared/api/tracking'
import {
  ContextMenuItem,
  ContextMenuRoot,
  ContextMenuSurface,
  ContextMenuTrigger,
} from '@/shared/ui/menu'
import { FALLBACK_NAME } from './file-name'

type VideoSaveMenuProps = {
  jobId: string
  url: string
  /** 里面放的不是视频时关掉，右键照浏览器的来。 */
  disabled?: boolean
  /** 播放器；它的放大层也放进来，在放大层里点右键同样打开这个菜单。 */
  children: ReactNode
}

/** 生成的视频的右键菜单，替掉浏览器自带的「视频另存为」：从那里存走的视频记不到下载。 */
export function VideoSaveMenu({ children, disabled = false, jobId, url }: VideoSaveMenuProps) {
  const { download, downloading } = useMediaDownload()
  const save = async () => {
    if (await download(url, FALLBACK_NAME)) recordVideoDownloaded(jobId)
  }
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild disabled={disabled}>
        <div className="contents">{children}</div>
      </ContextMenuTrigger>
      <ContextMenuSurface>
        <ContextMenuItem disabled={downloading} icon="download" onSelect={() => void save()}>
          {downloading ? '正在准备下载…' : '下载视频'}
        </ContextMenuItem>
      </ContextMenuSurface>
    </ContextMenuRoot>
  )
}
