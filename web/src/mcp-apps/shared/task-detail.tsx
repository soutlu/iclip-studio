import { useEffect, useId, useRef, useState } from 'react'
import { momentShortLabel } from '@/features/tasks/task-dates'
import { versionLabel } from '@/features/tasks/task-labels'
import { DeliveryStatusTag } from '@/shared/deliveries'
import { Icon } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { Textarea } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { z } from 'zod'
import { useCardRuntime } from './card-runtime-context'
import { ConfirmStep } from './confirm-step'
import { LinkText } from './link-text'
import { CardVideo } from './media'
import { changesRequestedLine, deliveryAcceptedLine } from './model-context'
import { FactSection, ProductList, ReferenceList, SpecGrid, TaskDescription } from './task-facts'
import { callCardTool } from './tool-calls'
import {
  type Delivery,
  type DeliveryOutcome,
  type TaskDetailView,
  taskDetailViewSchema,
} from './views'

// 与需求单页「提修改意见」的上限一致
const MAX_FEEDBACK_CHARS = 2000

type DeliveryStatus = Parameters<typeof DeliveryStatusTag>[0]['status']

// 视图给的是结论的中文，标签按状态取
const OUTCOME_STATUS = {
  待验收: 'pending',
  已验收: 'accepted',
  有修改意见: 'changes_requested',
  已撤回: 'withdrawn',
} as const satisfies Record<DeliveryOutcome, DeliveryStatus>

const resolvedSchema = z.object({ number: z.int(), version: z.int() })

type DetailProps = {
  view: TaskDetailView
  /** 验收或提修改意见之后（成功或失败）重新取到的视图。 */
  onRefreshed: (view: TaskDetailView) => void
}

/**
 * 需求详情的正文（详情卡与查询卡展开的行共用）：交付各版与验收，然后是商品、规格、需求描述与参考视频。
 */
export function TaskDetailBody({ onRefreshed, view }: DetailProps) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <DeliverySection onRefreshed={onRefreshed} view={view} />
      <FactSection title="商品">
        <ProductList products={view.products} />
      </FactSection>
      <SpecGrid task={view} />
      <FactSection title="需求描述">
        <TaskDescription text={view.description} />
      </FactSection>
      <ReferenceList references={view.references} />
    </div>
  )
}

type Pending = null | 'accept' | 'changes'

type StepKind = 'confirm' | 'changes'

/** 打开的验收确认或意见框，绑定在打开时的需求单与交付版本上。 */
type OpenStep = { kind: StepKind; number: number; version: number }

/**
 * 交付：版本切换（默认最新一版）、视频、交付链接、交付人与时刻、这一版的结论与修改意见。需求单已交付、看的是视图里的
 * 待验收版本且这一版还没有结论时才有验收通过与提修改意见，提交的期望版本就是正在看的这一版。
 */
function DeliverySection({ onRefreshed, view }: DetailProps) {
  const { app, feedbackOf, keepFeedback, recordResult } = useCardRuntime()
  const [picked, setPicked] = useState<number | null>(null)
  const [step, setStep] = useState<OpenStep | null>(null)
  const [pending, setPending] = useState<Pending>(null)
  const [failure, setFailure] = useState<string | null>(null)
  // 已经处理过、但没取到新状态的版本：不再给它验收操作，免得重复提交
  const [handled, setHandled] = useState<number | null>(null)

  const latest = view.deliveries.at(-1)
  const shown = view.deliveries.find((each) => each.version === picked) ?? latest
  const actionable =
    shown !== undefined &&
    view.status === 'delivered' &&
    shown.version === view.version &&
    shown.outcome === '待验收' &&
    handled !== shown.version
  const bound =
    step !== null && actionable && step.number === view.number && step.version === shown.version
  // 刷新或换版后，看的已不是打开时那一版、或那一版已不待验收，就关掉，免得对另一版生效
  if (step !== null && !bound) setStep(null)

  if (shown === undefined) {
    return (
      <FactSection title="交付">
        <p className="text-body-sm text-on-surface-muted">还没有交付</p>
      </FactSection>
    )
  }

  /** 重新取详情，返回是否取到。 */
  const refresh = async (): Promise<boolean> => {
    const loaded = await callCardTool(
      app,
      'app_get_task_view',
      { number: view.number },
      taskDetailViewSchema,
    )
    if (loaded.ok) onRefreshed(loaded.data)
    return loaded.ok
  }

  const { number } = view
  const { version } = shown

  const resolve = async (kind: 'accept' | 'changes', feedback: string) => {
    setPending(kind)
    setFailure(null)
    const args =
      kind === 'accept'
        ? { expected_version: version, number }
        : { expected_version: version, feedback, number }
    const result = await callCardTool(
      app,
      kind === 'accept' ? 'accept_task' : 'request_task_changes',
      args,
      resolvedSchema,
    )
    if (result.ok) {
      recordResult(
        number,
        kind === 'accept'
          ? deliveryAcceptedLine(number, version)
          : changesRequestedLine(number, version, feedback),
      )
      if (kind === 'changes') keepFeedback(number, version, '')
      setStep(null)
    }
    // 成功后取回新状态；失败（如这一版已被别人处理）也取回，界面跟上实际情况
    const refreshed = await refresh()
    if (!result.ok) {
      // 被拒多半是这一版已被换掉，回到最新一版，不停在手动选过的旧版上
      setPicked(null)
      setFailure(result.message)
    } else if (!refreshed) {
      setHandled(version)
      setFailure(`${kind === 'accept' ? '已验收通过' : '修改意见已提交'}，暂时没有取到最新状态`)
    }
    setPending(null)
  }

  return (
    <section aria-label="交付" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-label text-on-surface-muted">交付</h3>
        {view.deliveries.length > 1 ? (
          <ChipGroup
            aria-label="交付版本"
            onValueChange={(value) => {
              if (value !== '') setPicked(Number(value))
            }}
            size="compact"
            type="single"
            value={String(shown.version)}
            variant="segmented"
          >
            {view.deliveries.map((each) => (
              <FilterChip key={each.version} value={String(each.version)} variant="segmented">
                {versionLabel(each.version)}
              </FilterChip>
            ))}
          </ChipGroup>
        ) : null}
      </div>
      <DeliveryVersion delivery={shown} />
      {failure === null ? null : <InlineAlert message={failure} />}
      {actionable ? (
        <AcceptActions
          keptFeedback={feedbackOf(number, version)}
          key={`${number}:${version}`}
          onAccept={() => void resolve('accept', '')}
          onFeedbackChange={(text) => keepFeedback(number, version, text)}
          onRequestChanges={(feedback) => void resolve('changes', feedback)}
          onStepChange={(kind) => setStep(kind === null ? null : { kind, number, version })}
          pending={pending}
          step={bound ? step.kind : null}
        />
      ) : null}
    </section>
  )
}

function DeliveryVersion({ delivery }: { delivery: Delivery }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 @lg:flex-row @lg:items-start">
      {delivery.video === null ? null : (
        <CardVideo
          className="aspect-video w-full shrink-0 overflow-hidden rounded-md @lg:w-80"
          label={delivery.video.file_name}
          url={delivery.video.url}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold tabular-nums">{versionLabel(delivery.version)}</span>
          {delivery.outcome === null ? null : (
            <DeliveryStatusTag status={OUTCOME_STATUS[delivery.outcome]} />
          )}
        </p>
        <p className="text-label text-on-surface-muted tabular-nums">
          {delivery.producer} · {momentShortLabel(delivery.delivered_at)}
        </p>
        {delivery.delivery_url === null ? null : (
          <p className="flex min-w-0 items-center gap-2 text-body-sm">
            <span className="shrink-0 text-on-surface-muted">交付链接</span>
            <LinkText url={delivery.delivery_url} />
          </p>
        )}
        {delivery.feedback === null ? null : (
          <p className="flex min-w-0 items-start gap-1.5 text-body-sm text-on-surface-variant">
            <Icon className="mt-0.5 shrink-0" label="修改意见" name="message" size="sm" />
            <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">{delivery.feedback}</span>
          </p>
        )}
      </div>
    </div>
  )
}

type AcceptActionsProps = {
  step: StepKind | null
  onStepChange: (step: StepKind | null) => void
  pending: Pending
  /** 这一版之前没提交的修改意见，打开意见框时填回。 */
  keptFeedback: string
  /** 意见框每次输入后的全文，由上层按版本留存。 */
  onFeedbackChange: (text: string) => void
  onAccept: () => void
  onRequestChanges: (feedback: string) => void
}

/** 待验收那一版的两个动作：验收通过（原位二次确认）、提修改意见（原位展开意见框）。 */
function AcceptActions({
  keptFeedback,
  onAccept,
  onFeedbackChange,
  onRequestChanges,
  onStepChange,
  pending,
  step,
}: AcceptActionsProps) {
  if (step === 'confirm') {
    return (
      <ConfirmStep
        confirmLabel="验收通过"
        message="验收后需求单完成，这一版可以发布，之后不能再提修改意见。"
        onCancel={() => onStepChange(null)}
        onConfirm={onAccept}
        pending={pending === 'accept'}
      />
    )
  }
  if (step === 'changes') {
    return (
      <ChangesPanel
        initial={keptFeedback}
        onCancel={() => onStepChange(null)}
        onChange={onFeedbackChange}
        onSubmit={onRequestChanges}
        pending={pending === 'changes'}
      />
    )
  }
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button onClick={() => onStepChange('changes')} size="md" variant="outlined">
        提修改意见
      </Button>
      <Button onClick={() => onStepChange('confirm')} size="md" variant="inverted">
        验收通过
      </Button>
    </div>
  )
}

function ChangesPanel({
  initial,
  onCancel,
  onChange,
  onSubmit,
  pending,
}: {
  initial: string
  pending: boolean
  onCancel: () => void
  onChange: (feedback: string) => void
  onSubmit: (feedback: string) => void
}) {
  const fieldId = useId()
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  // 点「提修改意见」后按钮换成面板，焦点接着落到意见框
  useEffect(() => fieldRef.current?.focus(), [])
  const [feedback, setFeedback] = useState(initial)
  const [checked, setChecked] = useState(false)
  const trimmed = feedback.trim()
  const missing = checked && trimmed === ''
  const submit = () => {
    setChecked(true)
    if (pending || trimmed === '') return
    onSubmit(trimmed)
  }
  // 宿主的沙箱不放行表单提交（没有 allow-forms），submit 事件不会触发，提交走按钮点击
  return (
    <section
      aria-label="提修改意见"
      className="flex flex-col gap-2 rounded-md bg-surface-container-low p-3"
    >
      <label className="text-label font-medium text-on-surface" htmlFor={fieldId}>
        修改意见
      </label>
      <div className="relative">
        <Textarea
          aria-invalid={missing || undefined}
          className="block min-h-28 pb-8"
          id={fieldId}
          maxLength={MAX_FEEDBACK_CHARS}
          onChange={(event) => {
            setFeedback(event.target.value)
            onChange(event.target.value)
          }}
          placeholder="写明需要修改的地方"
          ref={fieldRef}
          rows={4}
          value={feedback}
        />
        <span className="pointer-events-none absolute right-3.5 bottom-2.5 text-caption text-on-surface-faint tabular-nums">
          {feedback.length} / {MAX_FEEDBACK_CHARS}
        </span>
      </div>
      {missing ? <p className="text-caption text-error">请填写修改意见</p> : null}
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-48 text-caption text-on-surface-muted">
          提交后需求单回到进行中，制作人修改后交付下一版。
        </p>
        <span className="flex items-center gap-2">
          <Button disabled={pending} onClick={onCancel} size="md" variant="outlined">
            取消
          </Button>
          <Button loading={pending} onClick={submit} size="md" variant="inverted">
            提交意见
          </Button>
        </span>
      </div>
    </section>
  )
}
