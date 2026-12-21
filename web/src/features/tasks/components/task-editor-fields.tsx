import { useId } from 'react'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Textarea } from '@/shared/ui/field'
import {
  MAX_DESCRIPTION_CHARS,
  MAX_PLATFORM_CHARS,
  type TaskForm,
  type TaskFormErrors,
} from '../task-form'
import {
  BUSINESS_LINE_LABELS,
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_PLATFORMS,
} from '../task-labels'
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

const BUSINESS_LINES = Object.keys(BUSINESS_LINE_LABELS) as NonNullable<TaskForm['businessLine']>[]
const DELIVERY_TYPES = Object.keys(DELIVERY_TYPE_LABELS) as TaskForm['deliveryType'][]
const PRODUCTION_METHODS = Object.keys(PRODUCTION_METHOD_LABELS) as TaskForm['productionMethod'][]

// 分段和输入框并排时同高
const SEGMENTED_CLASS = 'h-(--control-height-xl)'

/** 商品之后的需求内容：业务线、交付类型与期望交付日，描述，四项规格。 */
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
      {/* 三列要到 md 才排得下交付类型的四段；sm 到 md 之间业务线独占一行，交付类型与日期并排。业务线一列定宽，选中项加粗时整行不挪动 */}
      <div className="grid gap-x-5 gap-y-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)] md:grid-cols-[9.5rem_minmax(0,1fr)_minmax(0,15rem)]">
        <div className="flex min-w-0 flex-col gap-2 sm:col-span-2 md:col-span-1">
          <FieldLabel required>业务线</FieldLabel>
          <ChipGroup
            aria-invalid={errors?.businessLine !== undefined || undefined}
            aria-label="业务线"
            className={SEGMENTED_CLASS}
            onValueChange={(value) => {
              const picked = BUSINESS_LINES.find((each) => each === value)
              if (picked !== undefined) onChange({ businessLine: picked })
            }}
            type="single"
            // 空串表示未选；给 undefined 会让 Radix 转为不受控
            value={form.businessLine ?? ''}
            variant="segmented"
          >
            {BUSINESS_LINES.map((line) => (
              <FilterChip key={line} value={line} variant="segmented">
                {BUSINESS_LINE_LABELS[line]}
              </FilterChip>
            ))}
          </ChipGroup>
          <FieldError message={errors?.businessLine} />
        </div>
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
    </>
  )
}
