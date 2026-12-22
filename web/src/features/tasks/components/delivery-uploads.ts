import { useSyncExternalStore } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { checkUploadFile, uploadMediaFile } from '@/shared/api/media-upload'
import { TIKTOK_MAX_VIDEO_BYTES, TIKTOK_MAX_VIDEO_SIZE, targetsTikTok } from '@/shared/publications'
import type { Task } from '../tasks.api'

type VideoFacts = { durationMs: number | null; ratio: number | null }

const UNREADABLE: VideoFacts = { durationMs: null, ratio: null }

/** 读本地视频的时长与宽高比；浏览器不认这个格式、或环境不支持读元数据时都为 null，不算出错。 */
export const readVideoFacts = (file: File): Promise<VideoFacts> =>
  new Promise((resolve) => {
    let objectUrl: string
    try {
      objectUrl = URL.createObjectURL(file)
    } catch {
      resolve(UNREADABLE)
      return
    }
    const video = document.createElement('video')
    const finish = (facts: VideoFacts) => {
      video.onloadedmetadata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(objectUrl)
      resolve(facts)
    }
    video.preload = 'metadata'
    video.onloadedmetadata = () =>
      finish({
        durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : null,
        ratio: video.videoHeight > 0 ? video.videoWidth / video.videoHeight : null,
      })
    video.onerror = () => finish(UNREADABLE)
    video.src = objectUrl
  })

/** 选好、还没提交的交付视频。 */
export type DeliveryUpload = VideoFacts & {
  name: string
  /** 本地画面的地址，环境给不出时为 null。 */
  previewUrl: string | null
} & (
    | { state: 'uploading' }
    | { state: 'done'; uploadId: string; url: string }
    | { state: 'failed'; error: string }
  )

export type DeliveryDraft = {
  upload: DeliveryUpload | null
  /** 最近一次选的文件不能用的原因；之前选好的视频照旧。 */
  refused: string | null
}

const EMPTY: DeliveryDraft = { refused: null, upload: null }

const previewOf = (file: File): string | null => {
  try {
    return URL.createObjectURL(file)
  } catch {
    return null
  }
}

const refusalOf = (task: Pick<Task, 'platform'>, files: readonly File[]): string | null => {
  const [file] = files
  if (file === undefined) return null
  if (files.length > 1) return '一次只能交付一个视频，请只选一个'
  try {
    checkUploadFile(file, 'video')
  } catch (cause) {
    return errorMessageOf(cause, '无法上传这个文件')
  }
  return targetsTikTok(task.platform) && file.size > TIKTOK_MAX_VIDEO_BYTES
    ? `投放平台为 TikTok 的需求单，交付视频不能超过 ${TIKTOK_MAX_VIDEO_SIZE}`
    : null
}

/**
 * 各张单选好、还没提交的交付视频，按需求单 id 存。放在列表页这一层：收起面板、展开别的单时上传照常进行。
 * 直传不能中途取消，移除或另选一个之后，上一个文件的结果直接丢掉。
 */
export const createDeliveryUploads = () => {
  const drafts = new Map<string, DeliveryDraft>()
  const progress = new Map<string, number>()
  const turns = new Map<string, number>()
  const listeners = new Set<() => void>()
  const publish = () => {
    for (const listener of listeners) listener()
  }
  const nextTurn = (taskId: string) => {
    const turn = (turns.get(taskId) ?? 0) + 1
    turns.set(taskId, turn)
    return turn
  }
  const drop = (taskId: string) => {
    const preview = drafts.get(taskId)?.upload?.previewUrl
    if (preview != null) URL.revokeObjectURL(preview)
    drafts.delete(taskId)
    progress.delete(taskId)
  }

  return {
    draftOf: (taskId: string): DeliveryDraft => drafts.get(taskId) ?? EMPTY,
    /** 上传进度，0–1。 */
    progressOf: (taskId: string): number => progress.get(taskId) ?? 0,
    /** 选好视频立即开始上传；不能用的文件记下原因，不上传。 */
    receive: (task: Pick<Task, 'id' | 'platform'>, files: readonly File[]) => {
      const [file] = files
      if (file === undefined) return
      const refused = refusalOf(task, files)
      if (refused !== null) {
        drafts.set(task.id, { refused, upload: drafts.get(task.id)?.upload ?? null })
        publish()
        return
      }
      const turn = nextTurn(task.id)
      const patch = (change: (upload: DeliveryUpload) => DeliveryUpload) => {
        const upload = drafts.get(task.id)?.upload
        if (upload == null || turns.get(task.id) !== turn) return
        drafts.set(task.id, { refused: null, upload: change(upload) })
        publish()
      }
      drop(task.id)
      drafts.set(task.id, {
        refused: null,
        upload: { ...UNREADABLE, name: file.name, previewUrl: previewOf(file), state: 'uploading' },
      })
      publish()
      void uploadMediaFile(file, 'video', {
        onProgress: (ratio) => {
          if (turns.get(task.id) !== turn) return
          progress.set(task.id, ratio)
          publish()
        },
      }).then(
        ({ uploadId, url }) => patch((upload) => ({ ...upload, state: 'done', uploadId, url })),
        (cause: unknown) =>
          patch((upload) => ({
            ...upload,
            error: errorMessageOf(cause, '上传失败'),
            state: 'failed',
          })),
      )
      void readVideoFacts(file).then((facts) => patch((upload) => ({ ...upload, ...facts })))
    },
    /** 取消上传、移除选好的视频，或提交之后清掉。 */
    remove: (taskId: string) => {
      nextTurn(taskId)
      drop(taskId)
      publish()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export type DeliveryUploads = ReturnType<typeof createDeliveryUploads>

/** 这张单选好的交付视频；只在换视频、传完或失败时变，不随进度变。 */
export const useDeliveryDraft = (uploads: DeliveryUploads, taskId: string): DeliveryDraft =>
  useSyncExternalStore(uploads.subscribe, () => uploads.draftOf(taskId))

/** 上传进度的百分数，0–100 的整数。 */
export const useDeliveryPercent = (uploads: DeliveryUploads, taskId: string): number =>
  useSyncExternalStore(uploads.subscribe, () => Math.round(uploads.progressOf(taskId) * 100))
