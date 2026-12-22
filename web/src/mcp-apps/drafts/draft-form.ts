import { referenceOf, stylesOf, taskBodyOf, type TaskForm } from '@/features/tasks/task-form'
import {
  BUSINESS_LINE_LABELS,
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
} from '@/features/tasks/task-labels'
import type { DraftChanges } from '../shared/model-context'
import type { DraftView } from '../shared/views'

// 视图与工具用中文标签，网页端表单用代码；两张表互为反查
const codeOf = <C extends string>(labels: Record<C, string>, label: string): C => {
  const found = (Object.keys(labels) as C[]).find((code) => labels[code] === label)
  if (found === undefined) throw new Error(`未知的标签：${label}`)
  return found
}

/** 进入编辑时表单的初值：与网页端编辑草稿同一份表单结构；参考项原样带上对外的地址。 */
export const formOfDraft = (draft: DraftView): TaskForm => ({
  businessLine:
    draft.business_line === null ? null : codeOf(BUSINESS_LINE_LABELS, draft.business_line),
  country: draft.country,
  deadline: draft.deadline,
  deliveryType: codeOf(DELIVERY_TYPE_LABELS, draft.delivery_type),
  description: draft.description,
  duration: draft.duration_seconds === null ? '' : String(draft.duration_seconds),
  platform: draft.platform ?? '',
  productionMethod: codeOf(PRODUCTION_METHOD_LABELS, draft.production_method),
  products: stylesOf(
    draft.products.map(({ color, style_no: styleNo }) => ({ color, imageUrls: [], styleNo })),
  ),
  references: draft.references.map((reference) =>
    referenceOf(reference.url, {
      durationMs: reference.duration_ms,
      error: reference.error,
      sourceUrl: reference.source_url,
      status: reference.status,
    }),
  ),
})

const productsOf = (form: TaskForm) =>
  taskBodyOf(form).products.map(({ color, styleNo }) => ({ color: color ?? '', style_no: styleNo }))

const sameList = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean) =>
  a.length === b.length && a.every((item, index) => same(item, b[index] as T))

/**
 * 表单相对草稿原值改了哪些字段，写成 `update_video_task_draft` 的 `changes`；没改的字段不出现。
 * 使用平台、视频时长清空时为 `null`；参考链接给保留项的地址加新地址，顺序变化也算改动。
 */
export const draftChangesOf = (before: DraftView, form: TaskForm): DraftChanges => {
  // 整理规则（去空格、空串为 null）沿用网页端的 taskBodyOf；它按接口入参标成可选的字段在这里总有值
  const body = taskBodyOf(form)
  const description = body.description ?? ''
  const country = body.country ?? before.country
  const platform = body.platform ?? null
  const durationSeconds = body.durationSeconds ?? null
  const referenceUrls = body.referenceUrls ?? []
  const changes: DraftChanges = {}
  // 和打开时的表单比，不和视图直接比：同一款分散的几行在表单里已合到一起，那不算改动
  const products = productsOf(form)
  const opened = productsOf(formOfDraft(before))
  if (!sameList(products, opened, (a, b) => a.style_no === b.style_no && a.color === b.color)) {
    changes.products = products
  }
  // 业务线不能清空，表单里也取消不了；只在选了不同的一项时带上
  if (body.businessLine != null) {
    const businessLine = BUSINESS_LINE_LABELS[body.businessLine]
    if (businessLine !== before.business_line) changes.business_line = businessLine
  }
  const deliveryType = DELIVERY_TYPE_LABELS[body.deliveryType]
  if (deliveryType !== before.delivery_type) changes.delivery_type = deliveryType
  // 期望交付日不能清空，表单里也清不掉；只在选了新日期时带上
  if (body.deadline != null && body.deadline !== before.deadline) changes.deadline = body.deadline
  if (description !== before.description) changes.description = description
  const method = PRODUCTION_METHOD_LABELS[body.productionMethod]
  if (method !== before.production_method) changes.production_method = method
  if (country !== before.country) changes.country = country
  if (platform !== before.platform) changes.platform = platform
  if (durationSeconds !== before.duration_seconds) changes.duration_seconds = durationSeconds
  const kept = before.references.map((reference) => reference.url)
  if (!sameList(referenceUrls, kept, (a, b) => a === b)) changes.reference_urls = referenceUrls
  return changes
}
