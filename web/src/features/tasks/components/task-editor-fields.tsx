import { Icon, type IconName } from '@/shared/icons'
import { platformIconOf } from '../platform-icons'
import { addDays, daysUntil, shortDate } from '../task-dates'
import {
  MAX_DURATION_SECONDS,
  MAX_PLATFORM_CHARS,
  MIN_DURATION_SECONDS,
  type TaskForm,
  type TaskFormErrors,
} from '../task-form'
import {
  BUSINESS_LINE_LABELS,
  DELIVERY_TYPE_LABELS,
  PRODUCTION_METHOD_LABELS,
  TASK_COUNTRIES,
  TASK_PLATFORMS,
} from '../task-labels'
import { DayCalendar } from './task-field-controls'
import {
  MoreChoices,
  OptionChoices,
  OptionNumberCell,
  OptionPopupCell,
  OptionRow,
  OptionTrack,
  type OptionChoice,
} from './task-option-row'

const choicesOf = <T extends string>(
  labels: Readonly<Record<T, string>>,
  icons?: Readonly<Record<NoInfer<T>, IconName>>,
): OptionChoice<T>[] =>
  (Object.keys(labels) as T[]).map((value) => ({
    icon: icons?.[value],
    label: labels[value],
    value,
  }))

const BUSINESS_LINES = choicesOf(BUSINESS_LINE_LABELS)
const DELIVERY_TYPES = choicesOf(DELIVERY_TYPE_LABELS, {
  finished_video: 'video-type',
  raw_footage: 'layers',
  remix: 'shuffle',
  re_edit: 'edit-video',
})
const PRODUCTION_METHODS = choicesOf(PRODUCTION_METHOD_LABELS, { ai: 'sparkles', live: 'camera' })

const COUNTRIES = choicesOf(TASK_COUNTRIES)
const SHOWN_COUNTRIES = COUNTRIES.slice(0, 4)
const MORE_COUNTRIES = COUNTRIES.slice(4)

const PLATFORMS: OptionChoice<string>[] = TASK_PLATFORMS.map((platform) => ({
  icon: platformIconOf(platform),
  label: platform,
  value: platform,
}))
const SHOWN_PLATFORMS = PLATFORMS.slice(0, 5)
const MORE_PLATFORMS = PLATFORMS.slice(5)

const DURATIONS = ['15', '20', '30'].map((value) => ({ label: `${value} 秒`, value }))

const DAYS_AHEAD = [3, 7, 14]

const daysAheadLabel = (days: number) => (days < 0 ? '已过' : days === 0 ? '今天' : `${days} 天后`)

type FieldsProps = {
  form: TaskForm
  errors: TaskFormErrors | null
  onChange: (patch: Partial<TaskForm>) => void
  today: string
}

/** 描述之外的需求内容，全部摊开点选：交付日、业务线、国家、平台、时长、交付类型与制作方式。 */
export function TaskEditorFields({ errors, form, onChange, today }: FieldsProps) {
  const lacks = (field: TaskFormErrors['missing'][number]) =>
    errors?.missing.includes(field) === true
  return (
    <div className="task-editor-options">
      <DeadlineRow
        invalid={lacks('deadline') || errors?.deadline !== undefined}
        onChange={(deadline) => onChange({ deadline })}
        today={today}
        value={form.deadline}
      />
      <OptionRow field="businessLine" invalid={lacks('businessLine')} label="业务线">
        <OptionTrack>
          <OptionChoices
            choices={BUSINESS_LINES}
            invalid={lacks('businessLine')}
            label="业务线"
            onChange={(businessLine) => onChange({ businessLine })}
            value={form.businessLine}
          />
        </OptionTrack>
      </OptionRow>
      <CountryRow onChange={(country) => onChange({ country })} value={form.country} />
      <PlatformRow onChange={(platform) => onChange({ platform })} value={form.platform} />
      <DurationRow
        invalid={errors?.duration !== undefined}
        onChange={(duration) => onChange({ duration })}
        value={form.duration}
      />
      <OptionRow field="type" label="类型">
        <OptionTrack>
          <OptionChoices
            choices={DELIVERY_TYPES}
            label="交付类型"
            onChange={(deliveryType) => onChange({ deliveryType })}
            value={form.deliveryType}
          />
        </OptionTrack>
        <OptionTrack>
          <OptionChoices
            choices={PRODUCTION_METHODS}
            label="制作方式"
            onChange={(productionMethod) => onChange({ productionMethod })}
            value={form.productionMethod}
          />
        </OptionTrack>
      </OptionRow>
    </div>
  )
}

function DeadlineRow({
  invalid,
  onChange,
  today,
  value,
}: {
  value: string | null
  onChange: (value: string) => void
  today: string
  invalid: boolean
}) {
  const soon = DAYS_AHEAD.map((days) => {
    const date = addDays(today, days)
    return { label: shortDate(date), title: daysAheadLabel(days), value: date }
  })
  return (
    <OptionRow field="deadline" invalid={invalid} label="交付日">
      <OptionTrack>
        <OptionChoices
          choices={soon}
          invalid={invalid}
          label="期望交付日"
          onChange={onChange}
          value={value}
        />
        <OptionPopupCell
          current={
            value === null || soon.some((choice) => choice.value === value)
              ? null
              : { hint: daysAheadLabel(daysUntil(value, today)), label: shortDate(value) }
          }
          framed
          idle={
            <>
              <Icon decorative name="calendar" size="sm" />
              自选日期
            </>
          }
          label="自选日期"
          popupClassName="p-4"
        >
          {(close) => (
            <DayCalendar
              onPick={(day) => {
                onChange(day)
                close()
              }}
              today={today}
              value={value}
            />
          )}
        </OptionPopupCell>
      </OptionTrack>
    </OptionRow>
  )
}

const MORE_CELL = (
  <>
    更多
    <Icon decorative name="expand" size="xs" />
  </>
)

function CountryRow({ onChange, value }: { value: string; onChange: (value: string) => void }) {
  const known = COUNTRIES.some((country) => country.value === value)
  return (
    <OptionRow field="country" label="国家">
      <OptionTrack>
        <OptionChoices choices={SHOWN_COUNTRIES} label="国家" onChange={onChange} value={value} />
        <OptionPopupCell
          current={
            SHOWN_COUNTRIES.some((country) => country.value === value)
              ? null
              : { label: TASK_COUNTRIES[value] ?? value }
          }
          idle={MORE_CELL}
          label="更多国家"
          popupClassName="w-75 max-w-[calc(100vw-32px)]"
        >
          {(close) => (
            <MoreChoices
              choices={MORE_COUNTRIES}
              columns={3}
              onChange={onChange}
              onClose={close}
              other={{
                accept: (raw) => (/^[a-z]{2}$/i.test(raw.trim()) ? raw.trim().toUpperCase() : null),
                label: '其他国家，两位代码',
                maxLength: 2,
                value: known ? '' : value,
              }}
              value={value}
            />
          )}
        </OptionPopupCell>
      </OptionTrack>
    </OptionRow>
  )
}

function PlatformRow({ onChange, value }: { value: string; onChange: (value: string) => void }) {
  const shown = value.trim() === '' || SHOWN_PLATFORMS.some((platform) => platform.value === value)
  const known = PLATFORMS.some((platform) => platform.value === value)
  return (
    <OptionRow field="platform" label="平台">
      <OptionTrack>
        <OptionChoices
          choices={SHOWN_PLATFORMS}
          label="平台"
          onChange={onChange}
          onClear={() => onChange('')}
          value={value}
        />
        <OptionPopupCell
          current={shown ? null : { icon: platformIconOf(value), label: value }}
          idle={MORE_CELL}
          label="更多平台"
          popupClassName="w-50"
        >
          {(close) => (
            <MoreChoices
              choices={MORE_PLATFORMS}
              columns={1}
              onChange={onChange}
              onClose={close}
              other={{
                accept: (raw) => raw.trim(),
                label: '其他平台',
                maxLength: MAX_PLATFORM_CHARS,
                value: known ? '' : value,
              }}
              value={value}
            />
          )}
        </OptionPopupCell>
      </OptionTrack>
    </OptionRow>
  )
}

function DurationRow({
  invalid,
  onChange,
  value,
}: {
  value: string
  onChange: (value: string) => void
  invalid: boolean
}) {
  const range = `${MIN_DURATION_SECONDS}–${MAX_DURATION_SECONDS}`
  return (
    <OptionRow field="duration" label="时长">
      <OptionTrack>
        <OptionChoices
          choices={DURATIONS}
          label="时长"
          onChange={onChange}
          onClear={() => onChange('')}
          value={value}
        />
        <OptionNumberCell
          idle={`自定义 ${range}`}
          invalid={invalid || Number(value) > MAX_DURATION_SECONDS}
          label={`自定义时长，${range} 秒`}
          maxLength={2}
          onChange={onChange}
          unit="秒"
          value={DURATIONS.some((choice) => choice.value === value) ? '' : value}
        />
      </OptionTrack>
    </OptionRow>
  )
}
