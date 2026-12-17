import { formatAttachmentSize, formatDuration } from '@/shared/ui/media-preview'

/** 视频时长的钟表写法；时长没读到为 null。 */
export const videoClock = (durationMs: number | null): string | null =>
  durationMs === null ? null : formatDuration(durationMs / 1000)

/** 「时长 · 大小」，时长没读到就只写大小。 */
export const videoMetaText = (durationMs: number | null, sizeBytes: number): string =>
  [videoClock(durationMs), formatAttachmentSize(sizeBytes)]
    .filter((part) => part !== null)
    .join(' · ')
