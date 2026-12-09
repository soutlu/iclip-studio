import { useEffect, useRef, useState, type FormEvent } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Button } from '@/shared/ui/button'
import { toast } from '@/shared/ui/toast'
import { identityErrorsOf, type IdentityErrors } from '../agent-identity'
import { useUpdateAgent, type AgentDetail } from '../agents.api'
import { AgentIdentityFields, FormError } from './agent-identity-fields'
import { useEscapeWithin } from './use-escape-within'

/** 左栏顶部的「名称与说明」行内表单：只保存名称和说明，成功或取消后经 `onClose` 收起。 */
export function AgentMetaForm({ agent, onClose }: { agent: AgentDetail; onClose: () => void }) {
  const update = useUpdateAgent()
  const [values, setValues] = useState({
    description: agent.description,
    id: agent.id,
    name: agent.name,
  })
  const [errors, setErrors] = useState<IdentityErrors & { form?: string }>({})
  const formRef = useRef<HTMLFormElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    nameRef.current?.focus({ preventScroll: true })
  }, [])
  useEscapeWithin(formRef, () => {
    if (!update.isPending) onClose()
  })

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const name = values.name.trim()
    const problems = identityErrorsOf({ id: agent.id, name }, false)
    if (problems.name !== undefined) {
      setErrors(problems)
      nameRef.current?.focus()
      return
    }
    try {
      await update.mutateAsync({
        changes: { description: values.description.trim(), name },
        id: agent.id,
      })
      toast.success('已保存')
      onClose()
    } catch (error) {
      setErrors({ form: errorMessageOf(error, '保存失败，请重试保存') })
    }
  }

  return (
    <form
      aria-label="名称与说明"
      className="flex flex-col gap-4 border-b border-hairline pb-6"
      noValidate
      onSubmit={(event) => void submit(event)}
      ref={formRef}
    >
      <AgentIdentityFields
        disabled={update.isPending}
        errors={errors}
        existingId={agent.id}
        nameRef={nameRef}
        onChange={(changes) => {
          setValues((current) => ({ ...current, ...changes }))
          setErrors({})
        }}
        values={values}
      />
      <FormError>{errors.form}</FormError>
      <div className="flex justify-end gap-2">
        <Button disabled={update.isPending} onClick={onClose} size="compact" variant="ghost">
          取消
        </Button>
        <Button loading={update.isPending} size="compact" type="submit">
          保存
        </Button>
      </div>
    </form>
  )
}
