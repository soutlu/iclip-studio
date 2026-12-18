import { errorMessageOf } from '@/shared/api/client'
import { uploadMediaFile } from '@/shared/api/media-upload'
import { mintUuid } from '@/shared/lib/uuid'
import type { ReferenceForm } from '../task-form'
import { readVideoDurationMs } from './use-delivery-uploads'

/** 改弹窗里的参考项；按最新的列表改。 */
export type ChangeReferences = (update: (items: ReferenceForm[]) => ReferenceForm[]) => void

/**
 * 上传参考视频：选进来的每个视频先占一条（带文件名与进度）并立即直传，传完换成存储里的地址，失败记下原因。
 * 结果按 key 写回，期间被移除的就不再写。
 */
export function uploadReferences(files: readonly File[], change: ChangeReferences) {
  for (const file of files) {
    const key = mintUuid()
    const patch = (next: (item: ReferenceForm) => ReferenceForm) =>
      change((items) => items.map((item) => (item.key === key ? next(item) : item)))
    change((items) => [
      ...items,
      {
        durationMs: null,
        key,
        playable: false,
        upload: { error: null, name: file.name, progress: 0 },
        url: '',
      },
    ])
    void uploadMediaFile(file, 'video', {
      onProgress: (progress) =>
        patch((item) =>
          item.upload === null ? item : { ...item, upload: { ...item.upload, progress } },
        ),
    }).then(
      ({ url }) => patch((item) => ({ ...item, playable: true, upload: null, url })),
      (cause: unknown) =>
        patch((item) =>
          item.upload === null
            ? item
            : { ...item, upload: { ...item.upload, error: errorMessageOf(cause, '上传失败') } },
        ),
    )
    void readVideoDurationMs(file).then((durationMs) => {
      if (durationMs !== null) patch((item) => ({ ...item, durationMs }))
    })
  }
}
