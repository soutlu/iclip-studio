import { maxOf, minOf } from '@/shared/api/contract-limits'
import { zTaskCreateIn, zTaskProductIn } from '@/shared/api/generated/zod.gen'
import { mintUuid } from '@/shared/lib/uuid'
import type { Task, TaskDraftIn } from './tasks.api'

export const MAX_PRODUCTS = maxOf(zTaskCreateIn.shape.products)
export const MAX_PRODUCT_IMAGES = maxOf(zTaskProductIn.shape.imageUrls)
export const MAX_REFERENCE_URLS = maxOf(zTaskCreateIn.shape.referenceUrls)
export const MAX_STYLE_NO_CHARS = maxOf(zTaskProductIn.shape.styleNo)
export const MAX_DESCRIPTION_CHARS = maxOf(zTaskCreateIn.shape.description)
export const MAX_PLATFORM_CHARS = maxOf(zTaskCreateIn.shape.platform)
export const MAX_URL_CHARS = maxOf(zTaskCreateIn.shape.referenceUrls.unwrap().element)
export const MIN_DURATION_SECONDS = minOf(zTaskCreateIn.shape.durationSeconds)
export const MAX_DURATION_SECONDS = maxOf(zTaskCreateIn.shape.durationSeconds)
export const DEFAULT_COUNTRY = 'US'

/** 「不限颜色」就是把这四个字作为颜色存下去。 */
export const ANY_COLOR = '不限颜色'

export type ProductForm = {
  /** 只给列表渲染用的稳定标识，不进请求。 */
  key: string
  styleNo: string
  color: string
  imageUrls: string[]
}

/**
 * 一条参考项：链接、已转存好的视频，或弹窗里刚选的本地视频。本地视频上传中、上传失败时 `url` 为空，
 * `upload` 记着文件名、进度与失败原因；传完后 `upload` 清空、`url` 是存储里的地址。
 */
export type ReferenceForm = {
  key: string
  url: string
  /** 能直接播放：刚上传好的视频，或后端已转存好的。 */
  playable: boolean
  durationMs: number | null
  upload: { name: string; progress: number; error: string | null } | null
}

/** 弹窗里的内容，按输入框原样存；提交请求时由 `taskBodyOf` 整理。 */
export type TaskForm = {
  products: ProductForm[]
  deliveryType: Task['deliveryType']
  productionMethod: Task['productionMethod']
  businessLine: Task['businessLine']
  deadline: string | null
  description: string
  country: string
  platform: string
  duration: string
  references: ReferenceForm[]
  /** 「粘贴视频链接」框里还没按回车加入的字；保存时也算一条参考项。 */
  referenceDraft: string
}

export type SaveMode = 'draft' | 'submit'

export type TaskFormErrors = {
  products: { styleNo?: string; color?: string }[]
  businessLine?: string
  deadline?: string
  description?: string
  duration?: string
  referenceDraft?: string
}

export const normalizeStyleNo = (raw: string): string => raw.trim().toUpperCase()

/** 颜色名只差大小写或首尾空格时算同一个颜色（存的是 Beige，商品图库给的是 BEIGE）。 */
export const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const sameProduct = (a: ProductForm, b: ProductForm) =>
  normalizeStyleNo(a.styleNo) === normalizeStyleNo(b.styleNo) && sameColor(a.color, b.color)

/** 一条已有地址的参考项（链接或已能播放的视频）。 */
export const referenceOf = (
  url: string,
  playable = false,
  durationMs: number | null = null,
): ReferenceForm => ({ durationMs, key: mintUuid(), playable, upload: null, url })

export const emptyProduct = (): ProductForm => ({
  color: '',
  imageUrls: [],
  key: mintUuid(),
  styleNo: '',
})

export const emptyTaskForm = (): TaskForm => ({
  businessLine: null,
  country: DEFAULT_COUNTRY,
  deadline: null,
  deliveryType: 'finished_video',
  description: '',
  duration: '',
  platform: '',
  productionMethod: 'ai',
  products: [emptyProduct()],
  referenceDraft: '',
  references: [],
})

/** 继续编辑草稿时的初值。 */
export const taskFormOf = (task: Task): TaskForm => ({
  businessLine: task.businessLine,
  country: task.country,
  deadline: task.deadline,
  deliveryType: task.deliveryType,
  description: task.description,
  duration: task.durationSeconds === null ? '' : String(task.durationSeconds),
  platform: task.platform ?? '',
  productionMethod: task.productionMethod,
  products: task.products.map((item) => ({
    color: item.color,
    imageUrls: [...item.imageUrls],
    key: mintUuid(),
    styleNo: item.styleNo,
  })),
  referenceDraft: '',
  // 原样传回参考项对外的地址，后端据此认出是哪一条，不会重新转存
  references: task.references.map((item) =>
    referenceOf(item.url, item.status === 'ready', item.durationMs),
  ),
})

/** 复制为新单的初值：下单字段照抄，期望交付日由下单人重新选。 */
export const copiedTaskFormOf = (task: Task): TaskForm => ({ ...taskFormOf(task), deadline: null })

/** 已有地址的参考项加上链接框里没按回车的那条，去重。 */
const referenceUrlsOf = (form: TaskForm) =>
  [...new Set([...form.references.map((item) => item.url), form.referenceDraft.trim()])].filter(
    (url) => url !== '',
  )

export const taskBodyOf = (form: TaskForm): TaskDraftIn => ({
  businessLine: form.businessLine,
  country: form.country,
  deadline: form.deadline,
  deliveryType: form.deliveryType,
  description: form.description.trim(),
  durationSeconds: form.duration.trim() === '' ? null : Number(form.duration),
  platform: form.platform.trim() === '' ? null : form.platform.trim(),
  productionMethod: form.productionMethod,
  products: form.products.map((item) => ({
    color: item.color.trim(),
    imageUrls: item.imageUrls,
    styleNo: normalizeStyleNo(item.styleNo),
  })),
  referenceUrls: referenceUrlsOf(form),
})

const HTTP_URL_ERROR = '请填写 http 或 https 开头的链接'

// 同后端 is_http_url：不含空白、http 或 https、有主机名
export const isHttpUrl = (value: string) => {
  if (/\s/.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}

const durationError = (raw: string) => {
  const text = raw.trim()
  if (text === '') return undefined
  const seconds = Number(text)
  return Number.isInteger(seconds) &&
    seconds >= MIN_DURATION_SECONDS &&
    seconds <= MAX_DURATION_SECONDS
    ? undefined
    : `视频时长须为 ${MIN_DURATION_SECONDS}～${MAX_DURATION_SECONDS} 的整数`
}

/** 要加入参考项的一条链接哪里不对；空着或没问题时为 undefined。 */
export const referenceLinkError = (
  raw: string,
  references: readonly { url: string }[],
): string | undefined => {
  const url = raw.trim()
  if (url === '') return undefined
  if (!isHttpUrl(url)) return HTTP_URL_ERROR
  if (references.some((item) => item.url === url)) return '这条链接已添加'
  if (references.length >= MAX_REFERENCE_URLS) {
    return `最多 ${MAX_REFERENCE_URLS} 条参考视频`
  }
  return undefined
}

/**
 * 两层校验：存草稿只查后端存草稿也会拒的；提交另要求每款有颜色、已选业务线、描述非空、期望交付日已填且不早于今天。
 * 颜色是否是这款商品库里的颜色由后端在提交时校验。全部通过返回 null。`today` 是 UTC+8 的今天，`YYYY-MM-DD`。
 */
export const validateTaskForm = (
  form: TaskForm,
  mode: SaveMode,
  today: string,
): TaskFormErrors | null => {
  const submit = mode === 'submit'
  const errors: TaskFormErrors = {
    products: form.products.map((item, index) => {
      if (normalizeStyleNo(item.styleNo) === '') return { styleNo: '请填写款号' }
      if (submit && item.color.trim() === '') return { color: '请选择颜色' }
      const first = form.products.findIndex((other) => sameProduct(other, item))
      return first < index ? { color: `与第 ${first + 1} 款商品的款号和颜色重复` } : {}
    }),
  }
  const referenceDraft = referenceLinkError(form.referenceDraft, form.references)
  if (referenceDraft !== undefined) errors.referenceDraft = referenceDraft
  const duration = durationError(form.duration)
  if (duration !== undefined) errors.duration = duration
  if (submit && form.businessLine === null) errors.businessLine = '请选择业务线'
  if (submit && form.description.trim() === '') errors.description = '请填写需求描述'
  if (submit && form.deadline === null) errors.deadline = '请选择期望交付日期'
  else if (submit && form.deadline !== null && form.deadline < today) {
    errors.deadline = '期望交付日期不能早于今天'
  }
  const failed =
    errors.products.some((item) => item.styleNo !== undefined || item.color !== undefined) ||
    errors.referenceDraft !== undefined ||
    errors.duration !== undefined ||
    errors.businessLine !== undefined ||
    errors.description !== undefined ||
    errors.deadline !== undefined
  return failed ? errors : null
}
