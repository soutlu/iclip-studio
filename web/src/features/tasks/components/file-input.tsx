import type { RefObject } from 'react'
import { MEDIA_IMAGE_ACCEPT } from '@/shared/api/media-upload'

/** 藏起来的选文件框，由别的按钮点开；`accept` 缺省是图片。 */
export function FileInput({
  accept = MEDIA_IMAGE_ACCEPT,
  fileRef,
  label,
  multiple = true,
  onFiles,
}: {
  accept?: string
  multiple?: boolean
  fileRef: RefObject<HTMLInputElement | null>
  /** 读屏名是「上传」加上它。 */
  label: string
  /** 取消选择时不调。 */
  onFiles: (files: File[]) => void
}) {
  return (
    <input
      accept={accept}
      aria-label={`上传${label}`}
      className="hidden"
      multiple={multiple}
      onChange={(event) => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        if (files.length > 0) onFiles(files)
      }}
      ref={fileRef}
      type="file"
    />
  )
}
