import { useId, useRef } from 'react'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Input, Textarea } from '@/shared/ui/field'
import {
  emptyLink,
  MAX_DESCRIPTION_CHARS,
  MAX_PLATFORM_CHARS,
  MAX_REFERENCE_URLS,
  MAX_URL_CHARS,
  type TaskForm,
  type TaskFormErrors,
} from '../task-form'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS, TASK_PLATFORMS } from '../task-labels'
import {
  ComboInput,
  CountryField,
  DateField,
  FieldError,
  FieldLabel,
  TrailingInput,
} from './task-field-controls'

type FieldsProps = {
  form: TaskForm
  errors: TaskFormErrors | null
  onChange: (patch: Partial<TaskForm>) => void
}

const DELIVERY_TYPES = Object.keys(DELIVERY_TYPE_LABELS) as TaskForm['deliveryType'][]
const PRODUCTION_METHODS = Object.keys(PRODUCTION_METHOD_LABELS) as TaskForm['productionMethod'][]

// 分段和输入框并排时同高
const SEGMENTED_CLASS = 'h-(--control-height-xl)'

/** 商品之后的需求内容：交付类型与期望交付日、描述、四项规格、参考链接。 */
export function TaskEditorFields({
  errors,
  form,
  onChange,
  today,
}: FieldsProps & { today: string }) {
  const countryId = useId()
  const deadlineId = useId()
  const descriptionId = useId()
  const durationId = useId()
  const platformId = useId()
  return (
    <>
      <div className="grid gap-x-5 gap-y-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]">
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel required>交付类型</FieldLabel>
          <ChipGroup
            aria-label="交付类型"
            className={SEGMENTED_CLASS}
            onValueChange={(value) => {
              const picked = DELIVERY_TYPES.find((each) => each === value)
              if (picked !== undefined) onChange({ deliveryType: picked })
            }}
            type="single"
            value={form.deliveryType}
            variant="segmented"
          >
            {DELIVERY_TYPES.map((type) => (
              <FilterChip key={type} value={type} variant="segmented">
                {DELIVERY_TYPE_LABELS[type]}
              </FilterChip>
            ))}
          </ChipGroup>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor={deadlineId} required>
            期望交付日期
          </FieldLabel>
          <DateField
            id={deadlineId}
            invalid={errors?.deadline !== undefined}
            label="选择期望交付日期"
            onChange={(deadline) => onChange({ deadline })}
            today={today}
            value={form.deadline}
          />
          <FieldError message={errors?.deadline} />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <FieldLabel htmlFor={descriptionId} required>
          需求描述
        </FieldLabel>
        <div className="relative">
          <Textarea
            aria-invalid={errors?.description !== undefined || undefined}
            className="block min-h-28 pb-8"
            id={descriptionId}
            maxLength={MAX_DESCRIPTION_CHARS}
            onChange={(event) => onChange({ description: event.target.value })}
            placeholder="描述使用场景、商品卖点和画面要求"
            rows={4}
            value={form.description}
          />
          <span className="pointer-events-none absolute right-3.5 bottom-2.5 text-caption text-on-surface-faint tabular-nums">
            {form.description.length} / {MAX_DESCRIPTION_CHARS}
          </span>
        </div>
        <FieldError message={errors?.description} />
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor={countryId}>目标国家</FieldLabel>
          <CountryField
            id={countryId}
            onChange={(country) => onChange({ country })}
            value={form.country}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor={platformId}>使用平台</FieldLabel>
          <ComboInput
            id={platformId}
            maxLength={MAX_PLATFORM_CHARS}
            menuLabel="选择使用平台"
            onChange={(platform) => onChange({ platform })}
            options={TASK_PLATFORMS}
            placeholder="选填"
            value={form.platform}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor={durationId}>视频时长</FieldLabel>
          <TrailingInput
            aria-invalid={errors?.duration !== undefined || undefined}
            autoComplete="off"
            id={durationId}
            inputMode="numeric"
            onChange={(event) => onChange({ duration: event.target.value })}
            placeholder="选填"
            reserve="pr-9"
            trailing={<span className="pr-2 text-body-sm text-on-surface-muted">秒</span>}
            value={form.duration}
          />
          <FieldError message={errors?.duration} />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel>制作方式</FieldLabel>
          <ChipGroup
            aria-label="制作方式"
            className={SEGMENTED_CLASS}
            onValueChange={(value) => {
              const picked = PRODUCTION_METHODS.find((each) => each === value)
              if (picked !== undefined) onChange({ productionMethod: picked })
            }}
            type="single"
            value={form.productionMethod}
            variant="segmented"
          >
            {PRODUCTION_METHODS.map((method) => (
              <FilterChip key={method} value={method} variant="segmented">
                {PRODUCTION_METHOD_LABELS[method]}
              </FilterChip>
            ))}
          </ChipGroup>
        </div>
      </div>

      <ReferenceLinks errors={errors} form={form} onChange={onChange} />
    </>
  )
}

function ReferenceLinks({ errors, form, onChange }: FieldsProps) {
  const listRef = useRef<HTMLUListElement>(null)
  const links = form.referenceUrls
  const change = (key: string, url: string) =>
    onChange({ referenceUrls: links.map((each) => (each.key === key ? { key, url } : each)) })
  const add = () => {
    onChange({ referenceUrls: [...links, emptyLink()] })
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus(),
    )
  }
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <FieldLabel>参考链接</FieldLabel>
        <Button
          className="-mr-2.5"
          disabled={links.length >= MAX_REFERENCE_URLS}
          leadingIcon="add"
          onClick={add}
          size="compact"
          variant="ghost"
        >
          添加链接
        </Button>
      </div>
      {links.length === 0 ? null : (
        <ul aria-label="参考链接" className="flex flex-col gap-2" ref={listRef}>
          {links.map(({ key, url }, index) => (
            <li className="flex flex-col gap-1" key={key}>
              <div className="flex items-center gap-2">
                <Input
                  aria-invalid={errors?.referenceUrls[index] !== undefined || undefined}
                  aria-label={`参考链接 ${index + 1}`}
                  autoComplete="off"
                  leadingIcon="link"
                  maxLength={MAX_URL_CHARS}
                  onChange={(event) => change(key, event.target.value)}
                  placeholder="粘贴视频、图片、脚本或文档链接"
                  value={url}
                  wrapperClassName="min-w-0 flex-1"
                />
                <IconButton
                  label={`删除参考链接 ${index + 1}`}
                  name="delete"
                  onClick={() =>
                    onChange({ referenceUrls: links.filter((each) => each.key !== key) })
                  }
                  size="lg"
                />
              </div>
              <FieldError message={errors?.referenceUrls[index]} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
