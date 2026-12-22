import { useEffect, useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { maxOf } from '@/shared/api/contract-limits'
import { zFeedbackIn } from '@/shared/api/generated/zod.gen'
import { uploadMediaFile } from '@/shared/api/media-upload'
import { mintUuid } from '@/shared/lib/uuid'

const MAX_IMAGES = maxOf(zFeedbackIn.shape.imageUploadIds)

export type FeedbackImage = {
  readonly key: string
  readonly previewUrl: string
  /** 传完才有。 */
  readonly uploadId: string | null
}

/** 反馈附带的图片：添加后立即上传；没传成的移出列表，原因留在 `error` 里直到下次添加。 */
export const useFeedbackImages = () => {
  const [images, setImages] = useState<readonly FeedbackImage[]>([])
  const [error, setError] = useState<string | null>(null)
  const imagesRef = useRef(images)
  const removedRef = useRef(new Set<string>())
  useEffect(() => {
    imagesRef.current = images
  }, [images])
  useEffect(
    () => () => {
      for (const { previewUrl } of imagesRef.current) URL.revokeObjectURL(previewUrl)
    },
    [],
  )

  const remove = ({ key, previewUrl }: FeedbackImage) => {
    removedRef.current.add(key)
    URL.revokeObjectURL(previewUrl)
    setImages((prev) => prev.filter((image) => image.key !== key))
  }

  const upload = async (image: FeedbackImage, file: File) => {
    try {
      const { uploadId } = await uploadMediaFile(file, 'image', { purpose: 'feedback' })
      setImages((prev) =>
        prev.map((each) => (each.key === image.key ? { ...each, uploadId } : each)),
      )
    } catch (cause) {
      if (removedRef.current.has(image.key)) return
      remove(image)
      const line = `${file.name}：${errorMessageOf(cause, '上传失败')}`
      setError((prev) => (prev === null ? line : `${prev}；${line}`))
    }
  }

  const add = (files: readonly File[]) => {
    if (files.length === 0) return
    const room = MAX_IMAGES - images.length
    if (files.length > room) {
      setError(`最多添加 ${MAX_IMAGES} 张图片，还可添加 ${room} 张`)
      return
    }
    setError(null)
    const added = files.map((file) => ({
      file,
      image: { key: mintUuid(), previewUrl: URL.createObjectURL(file), uploadId: null },
    }))
    setImages((prev) => [...prev, ...added.map(({ image }) => image)])
    for (const { file, image } of added) void upload(image, file)
  }

  return {
    add,
    error,
    full: images.length >= MAX_IMAGES,
    images,
    remove,
    uploading: images.some(({ uploadId }) => uploadId === null),
  }
}

export type FeedbackImages = ReturnType<typeof useFeedbackImages>
