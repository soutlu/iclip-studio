import { mintUuid } from '@/shared/lib/uuid'
import type { Task, TaskDraftIn } from './tasks.api'

// 上限与后端 schemas.py 一致
export const MAX_PRODUCTS = 20
export const MAX_PRODUCT_IMAGES = 16
export const MAX_REFERENCE_URLS = 16
export const MAX_STYLE_NO_CHARS = 64
export const MAX_COLOR_CHARS = 50
export const MAX_DESCRIPTION_CHARS = 4000
export const MAX_PLATFORM_CHARS = 60
export const MAX_URL_CHARS = 2000
export const MIN_DURATION_SECONDS = 3
export const MAX_DURATION_SECONDS = 50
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

export type LinkForm = {
  key: string
  url: string
}

/** 弹窗里的内容，按输入框原样存；提交请求时由 `taskBodyOf` 整理。 */
export type TaskForm = {
  products: ProductForm[]
  deliveryType: Task['deliveryType']
  productionMethod: Task['productionMethod']
  deadline: string | null
  description: string
  country: string
  platform: string
  duration: string
  referenceUrls: LinkForm[]
}

export type SaveMode = 'draft' | 'submit'

export type TaskFormErrors = {
  products: { styleNo?: string; color?: string }[]
  deadline?: string
  description?: string
  duration?: string
  referenceUrls: (string | undefined)[]
}

export const normalizeStyleNo = (raw: string): string => raw.trim().toUpperCase()

/** 颜色名只差大小写或首尾空格时算同一个颜色（存的是 Beige，商品图库给的是 BEIGE）。 */
export const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export const emptyLink = (url = ''): LinkForm => ({ key: mintUuid(), url })

export const emptyProduct = (): ProductForm => ({
  color: '',
  imageUrls: [],
  key: mintUuid(),
  styleNo: '',
})

export const emptyTaskForm = (): TaskForm => ({
  country: DEFAULT_COUNTRY,
  deadline: null,
  deliveryType: 'finished_video',
  description: '',
  duration: '',
  platform: '',
  productionMethod: 'ai',
  products: [emptyProduct()],
  referenceUrls: [],
})

/** 继续编辑草稿时的初值。 */
export const taskFormOf = (task: Task): TaskForm => ({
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
  referenceUrls: task.referenceUrls.map((url) => emptyLink(url)),
})

/** 复制为新单的初值：下单字段照抄，期望交付日由下单人重新选。 */
export const copiedTaskFormOf = (task: Task): TaskForm => ({ ...taskFormOf(task), deadline: null })

const filledLinks = (rows: readonly LinkForm[]) =>
  [...new Set(rows.map((row) => row.url.trim()))].filter((url) => url !== '')

export const taskBodyOf = (form: TaskForm): TaskDraftIn => ({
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
  referenceUrls: filledLinks(form.referenceUrls),
})

export const HTTP_URL_ERROR = '请填写 http 或 https 开头的链接'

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

/**
 * 两层校验：存草稿只查后端存草稿也会拒的；提交另要求每款有颜色、描述非空、期望交付日已填且不早于今天。
 * 全部通过返回 null。`today` 是北京时间的今天，`YYYY-MM-DD`。
 */
export const validateTaskForm = (
  form: TaskForm,
  mode: SaveMode,
  today: string,
): TaskFormErrors | null => {
  const submit = mode === 'submit'
  const styleNos = form.products.map((item) => normalizeStyleNo(item.styleNo))
  const errors: TaskFormErrors = {
    products: form.products.map((item, index) => {
      const styleNo = styleNos[index] ?? ''
      const first = styleNos.indexOf(styleNo)
      return {
        ...(styleNo === ''
          ? { styleNo: '请填写款号' }
          : first < index
            ? { styleNo: `与第 ${first + 1} 款商品的款号重复` }
            : {}),
        ...(submit && item.color.trim() === '' ? { color: '请选择或填写颜色' } : {}),
      }
    }),
    referenceUrls: form.referenceUrls.map((row) => {
      const url = row.url.trim()
      return url === '' || isHttpUrl(url) ? undefined : HTTP_URL_ERROR
    }),
  }
  const duration = durationError(form.duration)
  if (duration !== undefined) errors.duration = duration
  if (submit && form.description.trim() === '') errors.description = '请填写需求描述'
  if (submit && form.deadline === null) errors.deadline = '请选择期望交付日期'
  else if (submit && form.deadline !== null && form.deadline < today) {
    errors.deadline = '期望交付日期不能早于今天'
  }
  const failed =
    errors.products.some((item) => item.styleNo !== undefined || item.color !== undefined) ||
    errors.referenceUrls.some((item) => item !== undefined) ||
    errors.duration !== undefined ||
    errors.description !== undefined ||
    errors.deadline !== undefined
  return failed ? errors : null
}
