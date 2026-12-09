import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ApiError, errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { Button, IconButton } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/field'
import { toast } from '@/shared/ui/toast'
import type { DraftValue } from '../agent-draft'
import { identityErrorsOf, type IdentityErrors, type IdentityValues } from '../agent-identity'
import { useCreateAgent, useSaveDraft, type Agent, type AgentDetail } from '../agents.api'
import { AgentIdentityFields, FormError } from './agent-identity-fields'
import { AgentPropertyRows } from './agent-properties'
import { useEscapeWithin } from './use-escape-within'

type Errors = IdentityErrors & { form?: string }

type AgentCreatePaneProps = {
  agents: readonly Agent[]
  onCancel: () => void
  /** 创建成功后调用；指令没能写进草稿时带上这份未保存的草稿，由页面作为未保存的修改留下。 */
  onCreated: (id: string, unsaved?: DraftValue) => void
}

/** 原地新建：左栏是表单，右栏是「创建后可在此测试预览」的空状态。 */
export function AgentCreatePane({ agents, onCancel, onCreated }: AgentCreatePaneProps) {
  const create = useCreateAgent()
  const saveDraft = useSaveDraft()
  const busy = create.isPending || saveDraft.isPending
  const titleId = useId()
  const instructionsId = useId()
  const sectionRef = useRef<HTMLElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const idRef = useRef<HTMLInputElement>(null)
  const [identity, setIdentity] = useState<IdentityValues>({ description: '', id: '', name: '' })
  const [category, setCategory] = useState<string | null>(null)
  const [listed, setListed] = useState(true)
  const [instructions, setInstructions] = useState('')
  const [errors, setErrors] = useState<Errors>({})

  useEffect(() => {
    nameRef.current?.focus({ preventScroll: true })
  }, [])
  useEscapeWithin(sectionRef, () => {
    if (!busy) onCancel()
  })

  const reject = (next: Errors) => {
    setErrors(next)
    const target = next.name !== undefined ? nameRef : next.id !== undefined ? idRef : null
    requestAnimationFrame(() => target?.current?.focus())
  }

  const saveInstructions = async (created: AgentDetail, text: string) => {
    const draft: DraftValue = {
      config: { ...created.draft.config, instructions: text },
      skillIds: created.draft.skillIds,
    }
    try {
      await saveDraft.mutateAsync({
        draft: { ...draft, lockVersion: created.draft.lockVersion },
        id: created.id,
      })
    } catch {
      toast.error('Agent 已创建，指令保存失败，请重试保存')
      onCreated(created.id, draft)
      return
    }
    toast.success(`已创建「${created.name}」`)
    onCreated(created.id)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const name = identity.name.trim()
    const id = identity.id.trim()
    const problems = identityErrorsOf({ id, name }, true)
    if (Object.keys(problems).length > 0) return reject(problems)
    let created: AgentDetail
    try {
      created = await create.mutateAsync({
        category,
        description: identity.description.trim(),
        id,
        listed,
        name,
      })
    } catch (error) {
      const aboutId = error instanceof ApiError && (error.status === 422 || error.status === 409)
      const message = errorMessageOf(error, '创建失败，请重试创建')
      return reject(aboutId ? { id: message } : { form: message })
    }
    const text = instructions.trim()
    if (text !== '') return saveInstructions(created, text)
    toast.success(`已创建「${created.name}」`)
    onCreated(created.id)
  }

  return (
    <>
      <section aria-labelledby={titleId} className="flex min-h-0 min-w-0 flex-col" ref={sectionRef}>
        <form
          className="flex min-h-0 flex-1 flex-col"
          noValidate
          onSubmit={(event) => void submit(event)}
        >
          <header className="flex h-15 shrink-0 items-center gap-2 border-b border-hairline pr-4 pl-3">
            <IconButton
              disabled={busy}
              label="返回 Agent 配置"
              name="back"
              onClick={onCancel}
              size="md"
            />
            <h1 className="text-title font-semibold text-on-surface" id={titleId}>
              新建 Agent
            </h1>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
            <div className="flex min-w-0 flex-col gap-6">
              <AgentIdentityFields
                disabled={busy}
                errors={errors}
                idRef={idRef}
                nameRef={nameRef}
                onChange={(changes) => {
                  setIdentity((current) => ({ ...current, ...changes }))
                  setErrors((current) => ({
                    ...(changes.name === undefined ? { name: current.name } : {}),
                    ...(changes.id === undefined ? { id: current.id } : {}),
                  }))
                }}
                values={identity}
              />
              <div className="border-t border-hairline pt-6">
                <AgentPropertyRows
                  agents={agents}
                  category={category}
                  disabled={busy}
                  listed={listed}
                  onCategoryChange={setCategory}
                  onListedChange={setListed}
                />
              </div>
              <div className="flex flex-col gap-2.5 border-t border-hairline pt-6">
                <label className="text-body font-semibold text-on-surface" htmlFor={instructionsId}>
                  指令
                </label>
                <Textarea
                  disabled={busy}
                  id={instructionsId}
                  onChange={(event) => setInstructions(event.currentTarget.value)}
                  placeholder="填写系统提示词（选填，创建后可继续完善）"
                  rows={4}
                  value={instructions}
                />
              </div>
              <FormError>{errors.form}</FormError>
            </div>
          </div>
          <footer className="flex h-16 shrink-0 items-center justify-end gap-2 border-t border-hairline px-6">
            <Button disabled={busy} onClick={onCancel} size="md" variant="ghost">
              取消
            </Button>
            <Button loading={busy} size="md" type="submit">
              创建
            </Button>
          </footer>
        </form>
      </section>
      <div className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-3 px-6 max-md:hidden">
        <span
          aria-hidden
          className="grid size-12 place-items-center rounded-md bg-surface-container text-on-surface-variant"
        >
          <Icon decorative name="agent" size="lg" />
        </span>
        <p className="text-body-sm text-on-surface-variant">创建后可在此测试预览</p>
      </div>
    </>
  )
}
