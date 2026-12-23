import { maxOf, minOf } from '@/shared/api/contract-limits'
import { zTaskCreateIn, zTaskProductIn } from '@/shared/api/generated/zod.gen'
import { mintUuid } from '@/shared/lib/uuid'
import type { Task, TaskDraftIn } from './tasks.api'

export const MAX_PRODUCTS = maxOf(zTaskCreateIn.shape.products)
export const MAX_PRODUCT_IMAGES = maxOf(zTaskProductIn.shape.imageUrls)
export const MAX_COLOR_CHARS = maxOf(zTaskProductIn.shape.color)
export const MAX_REFERENCE_URLS = maxOf(zTaskCreateIn.shape.referenceUrls)
export const MAX_DESCRIPTION_CHARS = maxOf(zTaskCreateIn.shape.description)
export const MAX_PLATFORM_CHARS = maxOf(zTaskCreateIn.shape.platform)
export const MAX_URL_CHARS = maxOf(zTaskCreateIn.shape.referenceUrls.unwrap().element)
export const MIN_DURATION_SECONDS = minOf(zTaskCreateIn.shape.durationSeconds)
export const MAX_DURATION_SECONDS = maxOf(zTaskCreateIn.shape.durationSeconds)
export const DEFAULT_COUNTRY = 'US'

/** 「不限颜色」就是把这四个字作为颜色存下去。 */
export const ANY_COLOR = '不限颜色'

/** 一款商品：款号与选中的颜色，保存时每个颜色一行。 */
export type StyleForm = {
  /** 已转大写的款号。 */
  styleNo: string
  /** 选中或填写的颜色，商品库里有的在前、按它的先后；还没有时为空。 */
  colors: readonly string[]
  /** 各颜色已有的产品图，没选颜色时记在空串下。编辑时不改，保存时原样带回。 */
  imageUrls: Readonly<Record<string, readonly string[]>>
}

/**
 * 一条参考项：链接、已转存好的视频，或窗口里刚选的本地视频。本地视频上传中、上传失败时 `url` 为空，
 * `upload` 记着文件名、进度与失败原因；传完后 `upload` 清空、`url` 是存储里的地址。
 */
export type ReferenceForm = {
  key: string
  url: string
  /** 下单人给的原链接，直接上传的视频同 `url`；认网站、显示网址用它。 */
  source: string
  /** 能直接播放：刚上传好的视频，或后端已转存好的。 */
  playable: boolean
  durationMs: number | null
  /** 转存失败的原因。 */
  failure: string | null
  upload: { name: string; progress: number; error: string | null } | null
}

/** 编辑窗口里的内容，按输入框原样存；提交请求时由 `taskBodyOf` 整理。 */
export type TaskForm = {
  products: StyleForm[]
  deliveryType: Task['deliveryType']
  productionMethod: Task['productionMethod']
  businessLine: Task['businessLine']
  deadline: string | null
  description: string
  country: string
  platform: string
  duration: string
  references: ReferenceForm[]
}

export type SaveMode = 'draft' | 'submit'

/** 必填的几项和它们的叫法，按窗口里的先后。 */
const REQUIRED_FIELDS = {
  products: '款号',
  colors: '颜色',
  businessLine: '业务线',
  deadline: '交付日',
  description: '需求描述',
} as const

export type RequiredField = keyof typeof REQUIRED_FIELDS

export type TaskFormErrors = {
  /** 还没填的必填项。 */
  missing: readonly RequiredField[]
  /** 填了但不能用的原因。 */
  deadline?: string
  duration?: string
}

/** 写在底部的一句话：先说还差哪几项，再说填得不对的。 */
export const taskFormProblem = ({ deadline, duration, missing }: TaskFormErrors): string =>
  missing.length > 0
    ? `还差${missing.map((field) => REQUIRED_FIELDS[field]).join('、')}`
    : (deadline ?? duration ?? '')

export const normalizeStyleNo = (raw: string): string => raw.trim().toUpperCase()

/** 颜色名只差大小写或首尾空格时算同一个颜色（存的是 Beige，商品图库给的是 BEIGE）。 */
export const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** 把逐个颜色的商品按款号合成一款一条，保持先后。 */
export const stylesOf = (
  products: readonly { styleNo: string; color: string; imageUrls: readonly string[] }[],
): StyleForm[] => {
  const styles = new Map<string, StyleForm>()
  for (const { color, imageUrls, styleNo: raw } of products) {
    const styleNo = normalizeStyleNo(raw)
    if (styleNo === '') continue
    const style = styles.get(styleNo) ?? newStyle(styleNo)
    const known = color === '' || style.colors.some((each) => sameColor(each, color))
    styles.set(styleNo, {
      ...style,
      colors: known ? style.colors : [...style.colors, color],
      imageUrls: { ...style.imageUrls, [color]: imageUrls },
    })
  }
  return [...styles.values()]
}

export const newStyle = (styleNo: string, colors: readonly string[] = []): StyleForm => ({
  colors,
  imageUrls: {},
  styleNo,
})

/** 保存后占几条商品：每个颜色一条，没选颜色的一款也占一条。 */
export const productCountOf = (styles: readonly StyleForm[]): number =>
  styles.reduce((count, { colors }) => count + Math.max(1, colors.length), 0)

/** 选中或取消一个颜色；「不限颜色」与具体颜色只留一边。`order` 是商品库里颜色的先后。 */
export const toggleColor = (
  style: StyleForm,
  color: string,
  order: readonly string[],
): StyleForm => {
  const rest = style.colors.filter((each) => !sameColor(each, color))
  if (rest.length < style.colors.length) return { ...style, colors: rest }
  const rankOf = (name: string) => {
    const at = order.findIndex((each) => sameColor(each, name))
    return at === -1 ? order.length : at
  }
  // 取消后又选回来的，仍用原来存的写法，才对得上它的产品图
  const name = Object.keys(style.imageUrls).find((each) => sameColor(each, color)) ?? color
  const colors =
    name === ANY_COLOR
      ? [ANY_COLOR]
      : [...rest.filter((each) => each !== ANY_COLOR), name].sort((a, b) => rankOf(a) - rankOf(b))
  // 没选颜色时就有的图，归第一个选的颜色
  const { '': loose, ...owned } = style.imageUrls
  return loose === undefined || style.colors.length > 0
    ? { ...style, colors }
    : { ...style, colors, imageUrls: { [name]: loose, ...owned } }
}

/** 加上填写的颜色，已有的不重复加；商品库里有同名的用它的写法。`order` 同 `toggleColor`。 */
export const addColors = (
  style: StyleForm,
  names: readonly string[],
  order: readonly string[],
): StyleForm =>
  names.reduce(
    (added, name) =>
      added.colors.some((each) => sameColor(each, name))
        ? added
        : toggleColor(added, order.find((each) => sameColor(each, name)) ?? name, order),
    style,
  )

const productsOf = (styles: readonly StyleForm[]) =>
  styles.flatMap(({ colors, imageUrls, styleNo }) =>
    (colors.length === 0 ? [''] : colors).map((color) => ({
      color,
      imageUrls: [...(imageUrls[color] ?? [])],
      styleNo,
    })),
  )

/** 一条已有地址的参考项；已存在后端的给出它的转存结果，新加的链接不给。 */
export const referenceOf = (
  url: string,
  stored?: Pick<Task['references'][number], 'durationMs' | 'error' | 'sourceUrl' | 'status'>,
): ReferenceForm => ({
  durationMs: stored?.durationMs ?? null,
  failure: stored?.status === 'failed' ? (stored.error ?? '转存失败') : null,
  key: mintUuid(),
  playable: stored?.status === 'ready',
  source: stored?.sourceUrl ?? url,
  upload: null,
  url,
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
  products: [],
  references: [],
})

const durationText = (task: Task) =>
  task.durationSeconds === null ? '' : String(task.durationSeconds)

/** 新建时沿用上一张单的几项；商品、描述、参考视频和交付日每张都不同，不带。 */
export const presetOf = (last: Task): Partial<TaskForm> => ({
  businessLine: last.businessLine,
  country: last.country,
  deliveryType: last.deliveryType,
  duration: durationText(last),
  platform: last.platform ?? '',
  productionMethod: last.productionMethod,
})

/** 继续编辑草稿时的初值。 */
export const taskFormOf = (task: Task): TaskForm => ({
  businessLine: task.businessLine,
  country: task.country,
  deadline: task.deadline,
  deliveryType: task.deliveryType,
  description: task.description,
  duration: durationText(task),
  platform: task.platform ?? '',
  productionMethod: task.productionMethod,
  products: stylesOf(task.products),
  // 原样传回参考项对外的地址，后端据此认出是哪一条，不会重新转存
  references: task.references.map((item) => referenceOf(item.url, item)),
})

/** 复制为新单的初值：下单字段照抄，期望交付日由下单人重新选。 */
export const copiedTaskFormOf = (task: Task): TaskForm => ({ ...taskFormOf(task), deadline: null })

export const taskBodyOf = (form: TaskForm): TaskDraftIn => ({
  businessLine: form.businessLine,
  country: form.country,
  deadline: form.deadline,
  deliveryType: form.deliveryType,
  description: form.description.trim(),
  durationSeconds: form.duration.trim() === '' ? null : Number(form.duration),
  platform: form.platform.trim() === '' ? null : form.platform.trim(),
  productionMethod: form.productionMethod,
  products: productsOf(form.products),
  referenceUrls: form.references.map((item) => item.url).filter((url) => url !== ''),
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
 * 全部通过返回 null。`today` 是 UTC+8 的今天，`YYYY-MM-DD`。
 */
export const validateTaskForm = (
  form: TaskForm,
  mode: SaveMode,
  today: string,
): TaskFormErrors | null => {
  const submit = mode === 'submit'
  const lacks: Record<RequiredField, boolean> = {
    products: form.products.length === 0,
    colors: submit && form.products.some(({ colors }) => colors.length === 0),
    businessLine: submit && form.businessLine === null,
    deadline: submit && form.deadline === null,
    description: submit && form.description.trim() === '',
  }
  const errors: TaskFormErrors = {
    missing: (Object.keys(lacks) as RequiredField[]).filter((field) => lacks[field]),
  }
  if (submit && form.deadline !== null && form.deadline < today) {
    errors.deadline = '期望交付日不能早于今天'
  }
  const duration = durationError(form.duration)
  if (duration !== undefined) errors.duration = duration
  return taskFormProblem(errors) === '' ? null : errors
}
