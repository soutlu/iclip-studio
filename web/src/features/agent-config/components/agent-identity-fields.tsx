import { useId, type ReactNode, type RefObject } from 'react'
import { Icon } from '@/shared/icons'
import { Input, Textarea } from '@/shared/ui/field'
import type { IdentityErrors, IdentityValues } from '../agent-identity'

const FIELD_LABEL_CLASS = 'text-label font-medium text-on-surface'

type AgentIdentityFieldsProps = {
  values: IdentityValues
  errors: IdentityErrors
  onChange: (changes: Partial<IdentityValues>) => void
  disabled: boolean
  /** 已有 Agent 的标识：给了就只读显示，不给就是可填写的标识输入框。 */
  existingId?: string | undefined
  nameRef: RefObject<HTMLInputElement | null>
  idRef?: RefObject<HTMLInputElement | null> | undefined
}

/** 名称｜标识两列加一行说明；窄时两列自然折成两行。 */
export function AgentIdentityFields({
  disabled,
  errors,
  existingId,
  idRef,
  nameRef,
  onChange,
  values,
}: AgentIdentityFieldsProps) {
  const baseId = useId()
  const errorProps = (field: 'name' | 'id') =>
    errors[field] === undefined
      ? {}
      : { 'aria-describedby': `${baseId}-${field}-error`, 'aria-invalid': true }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-x-4 gap-y-4">
        <div className="flex min-w-48 flex-1 flex-col gap-1.5">
          <label className={FIELD_LABEL_CLASS} htmlFor={`${baseId}-name`}>
            名称
          </label>
          <Input
            autoComplete="off"
            disabled={disabled}
            id={`${baseId}-name`}
            maxLength={100}
            onChange={(event) => onChange({ name: event.currentTarget.value })}
            placeholder="例如：创意助手"
            ref={nameRef}
            value={values.name}
            {...errorProps('name')}
          />
          <FieldError id={`${baseId}-name-error`}>{errors.name}</FieldError>
        </div>
        <div className="flex min-w-48 flex-1 flex-col gap-1.5">
          {existingId === undefined ? (
            <>
              <label className={FIELD_LABEL_CLASS} htmlFor={`${baseId}-id`}>
                标识
              </label>
              <Input
                autoCapitalize="none"
                autoComplete="off"
                className="font-mono"
                disabled={disabled}
                id={`${baseId}-id`}
                maxLength={40}
                onChange={(event) => onChange({ id: event.currentTarget.value })}
                placeholder="creative-assistant"
                ref={idRef}
                spellCheck={false}
                value={values.id}
                {...errorProps('id')}
              />
              <FieldError id={`${baseId}-id-error`}>{errors.id}</FieldError>
            </>
          ) : (
            <>
              <span className={FIELD_LABEL_CLASS}>标识</span>
              <span className="inline-flex h-(--control-height-xl) min-w-0 items-center gap-1.5 font-mono text-body-sm text-on-surface-variant">
                <Icon className="shrink-0" label="创建后无法修改" name="locked" size="xs" />
                <span className="min-w-0 truncate">{existingId}</span>
              </span>
            </>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label className={FIELD_LABEL_CLASS} htmlFor={`${baseId}-description`}>
          说明
        </label>
        <Textarea
          disabled={disabled}
          id={`${baseId}-description`}
          onChange={(event) => onChange({ description: event.currentTarget.value })}
          placeholder="简述该 Agent 的用途"
          value={values.description}
        />
      </div>
    </div>
  )
}

export function FieldError({ children, id }: { children: ReactNode; id: string }) {
  if (children === undefined) return null
  return (
    <span className="text-label text-error" id={id}>
      {children}
    </span>
  )
}

export function FormError({ children }: { children: string | undefined }) {
  if (children === undefined) return null
  return (
    <p className="text-body-sm text-error" role="alert">
      {children}
    </p>
  )
}
