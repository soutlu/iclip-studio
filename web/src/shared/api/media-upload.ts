import type { z } from 'zod'
import { ApiError, apiFetch, NETWORK_FAILURE, UserFacingError } from './client'
import {
  zUploadOut,
  type zUploadSignIn,
  zUploadsPageOut,
  zUploadTicketOut,
} from './generated/zod.gen'
import { drainPages } from './paging'

const MIB = 1024 * 1024

export type UploadKind = 'image' | 'video' | 'audio'

/** 各类文件最大多少 MiB，与后端 `uploads/models.py` 一致；界面上写作 MB。 */
export const UPLOAD_MAX_MIB = { audio: 50, image: 16, video: 512 } as const satisfies Record<
  UploadKind,
  number
>

/** 图片短边至少、长边至多多少像素，与后端 `uploads/models.py` 一致。 */
const IMAGE_MIN_SHORT_EDGE = 300
export const IMAGE_MAX_LONG_EDGE = 6000

type UploadRule = {
  byExtension: Readonly<Record<string, string>>
  byType: Readonly<Record<string, string>>
  formatError: string
  sizeError: string
}

const sameType = (types: readonly string[]) => Object.fromEntries(types.map((type) => [type, type]))

const UPLOAD_RULES: Readonly<Record<UploadKind, UploadRule>> = {
  image: {
    byExtension: {},
    byType: sameType(['image/jpeg', 'image/png', 'image/webp']),
    formatError: '文件格式不受支持，无法上传；请选择 JPEG、PNG 或 WebP 图片',
    sizeError: `图片超过 ${UPLOAD_MAX_MIB.image} MB，无法上传；请选择更小的文件`,
  },
  video: {
    byExtension: {},
    byType: sameType(['video/mp4', 'video/quicktime']),
    formatError: '文件格式不受支持，无法上传；请选择 MP4 或 MOV 视频',
    sizeError: `视频超过 ${UPLOAD_MAX_MIB.video} MB，无法上传；请选择更小的文件`,
  },
  // 浏览器对 m4a 常上报 audio/x-m4a，需统一映射为后端签名与 OSS 接受的标准 MIME 类型。
  audio: {
    byExtension: { m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav' },
    byType: {
      'audio/mp4': 'audio/mp4',
      'audio/x-m4a': 'audio/mp4',
      'audio/m4a': 'audio/mp4',
      'audio/mpeg': 'audio/mpeg',
      'audio/mp3': 'audio/mpeg',
      'audio/wav': 'audio/wav',
      'audio/x-wav': 'audio/wav',
      'audio/wave': 'audio/wav',
    },
    formatError: '文件格式不受支持，无法上传；请选择 MP3、WAV 或 M4A 音乐',
    sizeError: `音乐超过 ${UPLOAD_MAX_MIB.audio} MB，无法上传；请选择更小的文件`,
  },
}

const acceptOf = ({ byExtension, byType }: UploadRule): string =>
  [...Object.keys(byExtension).map((extension) => `.${extension}`), ...Object.keys(byType)].join(
    ',',
  )

export const MEDIA_IMAGE_ACCEPT = acceptOf(UPLOAD_RULES.image)
export const MEDIA_VIDEO_ACCEPT = acceptOf(UPLOAD_RULES.video)
export const MEDIA_AUDIO_ACCEPT = acceptOf(UPLOAD_RULES.audio)

export const uploadContentTypeOf = (
  file: Pick<File, 'name' | 'type'>,
  kind: UploadKind,
): string | undefined => {
  const { byExtension, byType } = UPLOAD_RULES[kind]
  const extension = /\.([^./]+)$/.exec(file.name)?.[1]?.toLowerCase()
  return (
    (extension === undefined ? undefined : byExtension[extension]) ??
    byType[file.type.toLowerCase()]
  )
}

export const exceedsUploadSize = ({ size }: Pick<Blob, 'size'>, kind: UploadKind): boolean =>
  size > UPLOAD_MAX_MIB[kind] * MIB

export const checkUploadFile = (file: Pick<File, 'name' | 'type' | 'size'>, kind: UploadKind) => {
  const rule = UPLOAD_RULES[kind]
  const contentType = uploadContentTypeOf(file, kind)
  if (contentType === undefined) throw new UserFacingError(rule.formatError)
  if (exceedsUploadSize(file, kind)) throw new UserFacingError(rule.sizeError)
  return contentType
}

const UPLOAD_FAILED = '上传失败'

/** 图片的用途；`feedback` 是反馈附带的截图，不限最小尺寸。 */
export type UploadPurpose = NonNullable<z.infer<typeof zUploadSignIn>['purpose']>

type SignedMedia = { contentType: string; width: number | null; height: number | null }

const signedMediaOf = async (
  file: File,
  kind: UploadKind,
  purpose: UploadPurpose | undefined,
): Promise<SignedMedia> => {
  const contentType = checkUploadFile(file, kind)
  if (kind !== 'image') return { contentType, height: null, width: null }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch (cause) {
    throw new UserFacingError('图片读取失败，请选择有效的图片文件', { cause })
  }
  const { width, height } = bitmap
  bitmap.close()
  const limitsShortEdge = purpose !== 'feedback'
  if (
    (limitsShortEdge && Math.min(width, height) < IMAGE_MIN_SHORT_EDGE) ||
    Math.max(width, height) > IMAGE_MAX_LONG_EDGE
  ) {
    const shortEdge = limitsShortEdge ? `短边至少 ${IMAGE_MIN_SHORT_EDGE} 像素、` : ''
    throw new UserFacingError(
      `图片尺寸不符，无法上传；请使用${shortEdge}长边不超过 ${IMAGE_MAX_LONG_EDGE} 像素的图片`,
    )
  }
  return { contentType, height, width }
}

type UploadTicket = z.infer<typeof zUploadTicketOut>

const putToStorage = (
  upload: UploadTicket['upload'],
  file: File,
  onProgress: ((ratio: number) => void) | undefined,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open(upload.method, upload.url)
    for (const [name, value] of Object.entries(upload.headers)) {
      request.setRequestHeader(name, value)
    }
    if (onProgress !== undefined) {
      request.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
      })
    }
    request.addEventListener('loadend', () => {
      if (request.status >= 200 && request.status < 300) {
        resolve()
        return
      }
      reject(
        new UserFacingError(
          request.status === 0 ? `${UPLOAD_FAILED}：${NETWORK_FAILURE}` : UPLOAD_FAILED,
        ),
      )
    })
    request.send(file)
  })

export type UploadedMedia = { url: string; uploadId: string }

export const uploadMediaFile = async (
  file: File,
  kind: UploadKind,
  {
    onProgress,
    conversationId,
    purpose,
  }: {
    onProgress?: (ratio: number) => void
    conversationId?: string
    purpose?: UploadPurpose
  } = {},
): Promise<UploadedMedia> => {
  const signed = await signedMediaOf(file, kind, purpose)
  const ticket = await apiFetch('/uploads/sign', zUploadTicketOut, {
    body: { ...signed, ...(purpose === undefined ? {} : { purpose }) },
    fallbackErrorMessage: UPLOAD_FAILED,
    method: 'POST',
  })
  await putToStorage(ticket.upload, file, onProgress)
  // 图片的宽高在台账里记的就是签名时报的这两个数；反馈截图不报，确认时会按普通图片的最小尺寸核对
  const body = {
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(signed.width === null || signed.height === null || purpose === 'feedback'
      ? {}
      : { height: signed.height, width: signed.width }),
  }
  const confirmed = await apiFetch(`/uploads/${ticket.uploadId}/confirm`, zUploadOut, {
    ...(Object.keys(body).length === 0 ? {} : { body }),
    fallbackErrorMessage: UPLOAD_FAILED,
    method: 'POST',
  })
  return { uploadId: confirmed.id, url: confirmed.url }
}

/** 上传台账里的一条。 */
export type MediaUpload = z.infer<typeof zUploadOut>

const PAGE_LIMIT = 100

/** 读完挂在这段对话上的上传（含分叉继承来的），`kind` 给了只读这一种，新的在前。 */
export const readConversationUploads = (
  conversationId: string,
  kind: UploadKind | undefined,
  signal: AbortSignal,
  errorMessage: string,
) =>
  drainPages<MediaUpload, string>(async (before) => {
    const params = new URLSearchParams({ limit: `${PAGE_LIMIT}` })
    if (kind !== undefined) params.set('kind', kind)
    if (before !== undefined) params.set('before', before)
    const path = `/conversations/${encodeURIComponent(conversationId)}/uploads?${params}`
    const page = await apiFetch(path, zUploadsPageOut, {
      fallbackErrorMessage: errorMessage,
      signal,
    })
    if (page.items.length < PAGE_LIMIT) return { items: page.items, next: null }
    const last = page.items.at(-1)
    if (last === undefined || last.id === before) {
      throw new ApiError(0, `${errorMessage}：分页异常，请重试`)
    }
    return { items: page.items, next: last.id }
  })
