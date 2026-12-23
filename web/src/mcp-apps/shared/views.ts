import { z } from 'zod'

// 与后端 server/src/iclip/domains/mcp_endpoint/views.py 一一对应；字段漂移由 views.test.ts 对 contract/mcp-views 的样例发现。
// 宿主传来的视图和视图工具的返回都先过这里的 schema 再用。

const STAGES = [
  'draft',
  'submitted',
  'claimed',
  'producing',
  'changes_requested',
  'delivery_withdrawn',
  'delivered',
  'accepted',
  'published',
] as const
const STATUSES = ['draft', 'submitted', 'producing', 'delivered', 'accepted'] as const

const DELIVERY_TYPE_LABELS = ['成片', '素材', '混剪', '二次剪辑'] as const
const PRODUCTION_METHOD_LABELS = ['AI', '实拍'] as const
const BUSINESS_LINE_LABELS = ['MKT', 'AMZ', 'JF'] as const
const DELIVERY_OUTCOMES = ['accepted', 'changes_requested', 'withdrawn'] as const
const EVENT_KINDS = [
  'saved',
  'submitted',
  'claimed',
  'delivered',
  'accepted',
  'changes_requested',
  'delivery_withdrawn',
] as const

const isoDate = z.iso.date()
const isoDateTime = z.iso.datetime({ offset: true })

const taskHead = {
  number: z.int(),
  status: z.enum(STATUSES),
  stage: z.enum(STAGES),
  stage_label: z.string(),
}

const styleColor = z.object({ color: z.string(), image_url: z.string() })

const shownProduct = z.object({
  style_no: z.string(),
  color: z.string(),
  brand: z.string().nullable(),
  ct: z.string().nullable(),
  image_urls: z.array(z.string()),
})

const reference = z.object({
  url: z.string(),
  source_url: z.string().nullable(),
  status: z.enum(['link', 'pending', 'ready', 'failed']),
  duration_ms: z.int().nullable(),
  error: z.string().nullable(),
})

const brief = {
  delivery_type: z.enum(DELIVERY_TYPE_LABELS),
  production_method: z.enum(PRODUCTION_METHOD_LABELS),
  country: z.string(),
  platform: z.string().nullable(),
  duration_seconds: z.int().nullable(),
}

const businessLine = z.enum(BUSINESS_LINE_LABELS).nullable()

const requester = { creator: z.string(), creator_departments: z.array(z.string()) }

const event = z.object({
  kind: z.enum(EVENT_KINDS),
  at: isoDateTime,
  user: z.string(),
  version: z.int().nullable(),
})

export const draftsViewSchema = z.object({
  drafts: z.array(
    z.object({
      ...taskHead,
      ...brief,
      ...requester,
      business_line: businessLine,
      title: z.string().nullable(),
      events: z.array(event),
      products: z.array(shownProduct.extend({ colors: z.array(styleColor).nullable() })),
      deadline: isoDate.nullable(),
      description: z.string(),
      references: z.array(reference),
      created_at: isoDateTime,
    }),
  ),
  offset: z.int(),
  previous_cursor: z.string().nullable(),
  next_cursor: z.string().nullable(),
  can_write: z.boolean(),
  generated_at: isoDateTime,
})

export const taskListViewSchema = z.object({
  account: z.string(),
  tasks: z.array(
    z.object({
      ...taskHead,
      title: z.string().nullable(),
      style_nos: z.array(z.string()),
      creator: z.string(),
      producer: z.string().nullable(),
      delivery_type: z.enum(DELIVERY_TYPE_LABELS),
      deadline: isoDate.nullable(),
      version: z.int().nullable(),
      submitted_at: isoDateTime.nullable(),
      cover_url: z.string().nullable(),
      business_line: businessLine,
      country: z.string(),
      platform: z.string().nullable(),
      latest_version: z.int().nullable(),
      take_back: z.enum(['free', 'locked']).nullable(),
    }),
  ),
  offset: z.int(),
  previous_cursor: z.string().nullable(),
  next_cursor: z.string().nullable(),
  generated_at: isoDateTime,
})

export const taskDetailViewSchema = z.object({
  ...taskHead,
  ...brief,
  ...requester,
  business_line: businessLine,
  title: z.string().nullable(),
  producer: z.string().nullable(),
  products: z.array(shownProduct),
  deadline: isoDate.nullable(),
  description: z.string(),
  references: z.array(reference),
  version: z.int().nullable(),
  deliveries: z.array(
    z.object({
      version: z.int(),
      delivered_at: isoDateTime,
      delivery_url: z.string().nullable(),
      video: z
        .object({
          file_name: z.string(),
          url: z.string(),
          size_bytes: z.int(),
          duration_ms: z.int().nullable(),
        })
        .nullable(),
      outcome: z.enum(DELIVERY_OUTCOMES).nullable(),
      outcome_label: z.string().nullable(),
      feedback: z.string().nullable(),
      producer: z.string(),
      resolved_at: isoDateTime.nullable(),
    }),
  ),
  created_at: isoDateTime,
  submitted_at: isoDateTime.nullable(),
  claimed_at: isoDateTime.nullable(),
  started_at: isoDateTime.nullable(),
  events: z.array(event),
  can_take_back: z.boolean(),
  can_resolve: z.boolean(),
  generated_at: isoDateTime,
})

export const styleViewSchema = z.object({
  style_no: z.string(),
  brand: z.string().nullable(),
  ct: z.string().nullable(),
  colors: z.array(styleColor).nullable(),
})

/** `lookup_video_task_style` 给模型的结果：颜色只有名字，带图的在 `_meta.view`（`StyleView`）；读不到时都为 null。 */
export const styleOutSchema = z.object({
  style_no: z.string(),
  brand: z.string().nullable(),
  ct: z.string().nullable(),
  colors: z.array(z.string()).nullable(),
})

export const submittedSchema = z.object({
  tasks: z.array(z.object({ ...taskHead, title: z.string() })),
})

export type DraftsView = z.infer<typeof draftsViewSchema>
export type DraftView = DraftsView['drafts'][number]
export type StyleColor = z.infer<typeof styleColor>
export type TaskListView = z.infer<typeof taskListViewSchema>
export type TaskRow = TaskListView['tasks'][number]
export type TaskDetailView = z.infer<typeof taskDetailViewSchema>
export type Delivery = TaskDetailView['deliveries'][number]
export type Reference = z.infer<typeof reference>

/** 视图生成后 5 分钟内算新鲜，宿主带来的视图可以直接用；更旧的（如重新打开的旧卡片）重新取。 */
const FRESH_MS = 5 * 60_000

export const isFresh = (generatedAt: string, now: number): boolean =>
  now - Date.parse(generatedAt) <= FRESH_MS
