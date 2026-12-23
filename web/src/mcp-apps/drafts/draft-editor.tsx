import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react'
import { z } from 'zod'
import {
  PENDING_STYLE,
  type StyleCatalog,
  type StyleInfo,
} from '@/features/tasks/components/style-catalog'
import { TaskEditorBody, type TaskEditorHandle } from '@/features/tasks/components/task-editor-body'
import {
  normalizeStyleNo,
  taskFormProblem,
  validateTaskForm,
  type TaskForm,
} from '@/features/tasks/task-form'
import { businessToday } from '@/shared/lib/date-time'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { draftSavedLine } from '../shared/model-context'
import { callCardTool } from '../shared/tool-calls'
import { type DraftView, type StyleColor, styleOutSchema, styleViewSchema } from '../shared/views'
import { draftChangesOf, formOfDraft } from './draft-form'

const draftUpdatedSchema = z.object({ number: z.int() })

type DraftEditorProps = {
  draft: DraftView
  /** 其他操作进行中时不能保存。 */
  blocked: boolean
  /** 保存成功或失败后都重新取这一张；成功时收起表单。 */
  onSaved: (saved: boolean) => Promise<void>
  onCancel: () => void
  /** 保存进行中，整张卡片的其他写操作都要停。 */
  onBusyChange: (busy: boolean) => void
}

const colorsOf = (colors: readonly StyleColor[]) =>
  colors.map(({ color, image_url: url }) => ({ color, url }))

const stylesInView = (draft: DraftView): Record<string, StyleInfo> =>
  Object.fromEntries(
    draft.products.map(({ brand, colors, style_no }) => [
      normalizeStyleNo(style_no),
      { ...PENDING_STYLE, brandName: brand, colors: colors === null ? null : colorsOf(colors) },
    ]),
  )

/** 卡片里查商品资料：视图里已有的直接用，其余调 `lookup_video_task_style`（带图的颜色在 `_meta.view`）。 */
function useCardStyleCatalog(draft: DraftView): StyleCatalog {
  const { app } = useCardRuntime()
  const [styles, setStyles] = useState(() => stylesInView(draft))

  const fetchStyle = async (styleNo: string): Promise<StyleInfo> => {
    const found = await callCardTool(
      app,
      'lookup_video_task_style',
      { style_no: styleNo },
      styleOutSchema,
    )
    if (!found.ok) return { ...PENDING_STYLE, error: found.message }
    const { brand, colors } = found.data
    const view = styleViewSchema.safeParse(found.meta?.['view'])
    if (colors === null) return { ...PENDING_STYLE, brandName: brand, colorsError: '颜色读取失败' }
    return {
      ...PENDING_STYLE,
      brandName: brand,
      colors:
        view.success && view.data.colors !== null
          ? colorsOf(view.data.colors)
          : colors.map((color) => ({ color, url: '' })),
    }
  }
  const keep = (styleNo: string, info: StyleInfo) =>
    setStyles((prev) => ({ ...prev, [styleNo]: info }))

  // 视图里没读到颜色的款（商品库当时不可用）打开表单时补查一次
  const fetchMissing = useEffectEvent(() => {
    for (const [styleNo, { colors }] of Object.entries(styles)) {
      if (colors === null) void fetchStyle(styleNo).then((info) => keep(styleNo, info))
    }
  })
  useEffect(() => fetchMissing(), [])

  return {
    infoOf: (styleNo) => styles[styleNo] ?? PENDING_STYLE,
    lookup: async (styleNo) => {
      const known = styles[styleNo]
      if (known !== undefined && known.colors !== null) return known
      const info = await fetchStyle(styleNo)
      if (info.error === null) keep(styleNo, info)
      return info
    },
    recent: [],
    retry: (styleNo) => {
      keep(styleNo, PENDING_STYLE)
      void fetchStyle(styleNo).then((info) => keep(styleNo, info))
    },
  }
}

/** 一张草稿的原位编辑，表单与网页端同一套。保存只发改动过的字段，没改动时直接收起。 */
export function DraftEditor({ blocked, draft, onBusyChange, onCancel, onSaved }: DraftEditorProps) {
  const { app, canExpand, expand, recordResult } = useCardRuntime()
  const catalog = useCardStyleCatalog(draft)
  const [form, setForm] = useState(() => formOfDraft(draft))
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [today] = useState(businessToday)
  const bodyRef = useRef<TaskEditorHandle>(null)
  const errors = attempted ? validateTaskForm(form, 'draft', today) : null

  const save = async () => {
    if (saving || blocked) return
    const filled = bodyRef.current?.takeTyped() ?? null
    if (filled === null) return
    setAttempted(true)
    const invalid = validateTaskForm(filled, 'draft', today)
    if (invalid !== null) {
      bodyRef.current?.reveal(invalid, filled)
      return
    }
    const changes = draftChangesOf(draft, filled)
    if (Object.keys(changes).length === 0) {
      onCancel()
      return
    }
    setSaving(true)
    onBusyChange(true)
    setFailure(null)
    const result = await callCardTool(
      app,
      'update_video_task_draft',
      { changes, number: draft.number },
      draftUpdatedSchema,
    )
    if (result.ok) recordResult(draft.number, draftSavedLine(draft.number, changes))
    else setFailure(result.message)
    await onSaved(result.ok)
    setSaving(false)
    onBusyChange(false)
  }

  const shortcuts = {
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.defaultPrevented)
        return
      event.preventDefault()
      void save()
    },
  }
  return (
    <div className="flex min-w-0 flex-col gap-5" {...shortcuts}>
      <TaskEditorBody
        catalog={catalog}
        errors={errors}
        form={form}
        onChange={(update: (form: TaskForm) => Partial<TaskForm>) =>
          setForm((prev) => ({ ...prev, ...update(prev) }))
        }
        onPlay={
          canExpand
            ? (reference, name) => expand({ kind: 'video', name, url: reference.url })
            : undefined
        }
        ref={bodyRef}
        today={today}
      />
      {failure === null ? null : <InlineAlert message={failure} />}
      <div className="flex items-center justify-end gap-2">
        {errors === null ? null : (
          <p className="mr-auto min-w-0 truncate text-body-sm text-error" role="alert">
            {taskFormProblem(errors)}
          </p>
        )}
        <Button disabled={saving} onClick={onCancel} size="md" variant="outlined">
          取消
        </Button>
        <Button
          disabled={blocked && !saving}
          loading={saving}
          onClick={() => void save()}
          size="md"
          variant="inverted"
        >
          保存修改
        </Button>
      </div>
    </div>
  )
}
