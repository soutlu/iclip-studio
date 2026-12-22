import { useEffect, useEffectEvent, useState } from 'react'
import { z } from 'zod'
import { TaskEditorFields } from '@/features/tasks/components/task-editor-fields'
import { FieldError, FieldLabel } from '@/features/tasks/components/task-field-controls'
import {
  MAX_REFERENCE_URLS,
  MAX_URL_CHARS,
  referenceLinkError,
  referenceOf,
  validateTaskForm,
  type TaskForm,
  type TaskFormErrors,
} from '@/features/tasks/task-form'
import { businessToday } from '@/shared/lib/date-time'
import { mintUuid } from '@/shared/lib/uuid'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from '../shared/card-runtime-context'
import { draftSavedLine } from '../shared/model-context'
import { callCardTool } from '../shared/tool-calls'
import { type DraftView, styleOutSchema, styleViewSchema } from '../shared/views'
import { draftChangesOf, formOfDraft } from './draft-form'
import { type ColorChoices, DraftProductsField, type StyleFacts } from './draft-products-field'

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

const initialChoices = (draft: DraftView): Record<string, ColorChoices> =>
  Object.fromEntries(
    draft.products.map((product) => [
      product.style_no,
      product.colors === null
        ? { status: 'pending' }
        : { options: product.colors, status: 'ready' },
    ]),
  )

const initialFacts = (draft: DraftView): Record<string, StyleFacts> =>
  Object.fromEntries(
    draft.products.map((product) => [product.style_no, { brand: product.brand, ct: product.ct }]),
  )

/**
 * 一张草稿的原位编辑表单：商品（增删、选颜色）、需求内容（与网页端编辑需求单同一组控件）、参考链接。
 * 保存只发改动过的字段，没改动时直接收起。
 */
export function DraftEditor({ blocked, draft, onBusyChange, onCancel, onSaved }: DraftEditorProps) {
  const { app, recordResult } = useCardRuntime()
  const [form, setForm] = useState(() => formOfDraft(draft))
  const [errors, setErrors] = useState<TaskFormErrors | null>(null)
  const [choices, setChoices] = useState(() => initialChoices(draft))
  const [facts, setFacts] = useState(() => initialFacts(draft))
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [today] = useState(businessToday)

  const change = (patch: Partial<TaskForm>) => setForm((current) => ({ ...current, ...patch }))

  /** 查一款的品牌、CT 与可选颜色（带图的在 `_meta.view`，拿不到时用纯文字颜色）。 */
  const lookup = (styleNo: string) => {
    setChoices((current) => ({ ...current, [styleNo]: { status: 'pending' } }))
    return fetchStyle(styleNo)
  }

  const fetchStyle = async (styleNo: string) => {
    const found = await callCardTool(
      app,
      'lookup_video_task_style',
      { style_no: styleNo },
      styleOutSchema,
    )
    if (!found.ok) {
      setChoices((current) => ({
        ...current,
        [styleNo]: { message: found.message, status: 'failed' },
      }))
      return found
    }
    const view = styleViewSchema.safeParse(found.meta?.['view'])
    const options = view.success
      ? view.data.colors
      : found.data.colors.map((color) => ({ color, image_url: '' }))
    setChoices((current) => ({ ...current, [found.data.style_no]: { options, status: 'ready' } }))
    setFacts((current) => ({
      ...current,
      [found.data.style_no]: { brand: found.data.brand, ct: found.data.ct },
    }))
    return found
  }

  // 视图里没读到颜色的款（商品库当时不可用）初值是「在查」，打开表单时补查一次；之后的查询由添加款号与重试触发
  const fetchMissingColors = useEffectEvent(() => {
    for (const product of draft.products) {
      if (product.colors === null) void fetchStyle(product.style_no)
    }
  })
  useEffect(() => fetchMissingColors(), [])

  const save = async () => {
    const found = validateTaskForm(form, 'draft', today)
    setErrors(found)
    if (found !== null) return
    const changes = draftChangesOf(draft, form)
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

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <DraftProductsField
        choices={choices}
        errors={errors?.products}
        facts={facts}
        onAdd={async (styleNo) => {
          if (choices[styleNo]?.status !== 'ready') {
            const found = await lookup(styleNo)
            if (!found.ok) return found.message
          }
          change({
            products: [...form.products, { color: '', imageUrls: [], key: mintUuid(), styleNo }],
          })
          return null
        }}
        onChange={(products) => change({ products })}
        onRetry={(styleNo) => void lookup(styleNo)}
        products={form.products}
      />
      <TaskEditorFields errors={errors} form={form} onChange={change} today={today} />
      <ReferenceLinks draft={draft} errors={errors} form={form} onChange={change} />
      {failure === null ? null : <InlineAlert message={failure} />}
      <div className="flex justify-end gap-2 border-t border-hairline pt-4">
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

type ReferenceLinksProps = {
  draft: DraftView
  form: TaskForm
  errors: TaskFormErrors | null
  onChange: (patch: Partial<TaskForm>) => void
}

/**
 * 参考视频：已有的各项（可移除）与「粘贴视频链接」（回车或点添加）。卡片里不能上传文件，只加链接。
 */
function ReferenceLinks({ draft, errors, form, onChange }: ReferenceLinksProps) {
  const [linkError, setLinkError] = useState<string | null>(null)
  const shownOf = (url: string) =>
    draft.references.find((reference) => reference.url === url)?.source_url ?? url
  const add = () => {
    const error = referenceLinkError(form.referenceDraft, form.references)
    if (error !== undefined) {
      setLinkError(error)
      return
    }
    const url = form.referenceDraft.trim()
    if (url === '') return
    onChange({ referenceDraft: '', references: [...form.references, referenceOf(url)] })
  }
  const shownError = linkError ?? errors?.referenceDraft
  return (
    <section aria-label="参考视频" className="flex min-w-0 flex-col gap-2">
      <FieldLabel>参考视频</FieldLabel>
      {form.references.length === 0 ? null : (
        <ul className="flex flex-col gap-1">
          {form.references.map((reference, index) => (
            <li className="flex min-w-0 items-center gap-2" key={reference.key}>
              <span className="min-w-0 flex-1 truncate text-body-sm" title={shownOf(reference.url)}>
                {shownOf(reference.url)}
              </span>
              <Button
                aria-label={`移除参考视频 ${index + 1}`}
                onClick={() =>
                  onChange({
                    references: form.references.filter((each) => each.key !== reference.key),
                  })
                }
                size="compact"
                variant="ghost"
              >
                移除
              </Button>
            </li>
          ))}
        </ul>
      )}
      {form.references.length < MAX_REFERENCE_URLS ? (
        <div className="flex min-w-0 items-center gap-2">
          <Input
            aria-invalid={shownError === undefined ? undefined : true}
            aria-label="参考视频链接"
            autoComplete="off"
            inputMode="url"
            leadingIcon="link"
            maxLength={MAX_URL_CHARS}
            onChange={(event) => {
              setLinkError(null)
              onChange({ referenceDraft: event.target.value })
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              add()
            }}
            placeholder="粘贴视频链接"
            spellCheck={false}
            value={form.referenceDraft}
            wrapperClassName="min-w-0 flex-1"
          />
          <Button
            disabled={form.referenceDraft.trim() === ''}
            onClick={add}
            size="md"
            variant="outlined"
          >
            添加
          </Button>
        </div>
      ) : null}
      <FieldError message={shownError ?? undefined} />
    </section>
  )
}
