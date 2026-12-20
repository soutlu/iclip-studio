import { useState } from 'react'
import { z } from 'zod'
import { momentShortLabel } from '@/features/tasks/task-dates'
import { DeliveryStatusTag } from '@/shared/deliveries'
import { Icon } from '@/shared/icons'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from './card-runtime-context'
import { AcceptActions, type Pending, type Resolution, type StepKind } from './delivery-actions'
import { DeliveryNotes } from './delivery-notes'
import { LinkText } from './link-text'
import { DeliveryVideo } from './media'
import { changesRequestedLine, deliveryAcceptedLine } from './model-context'
import { ProductGroups } from './product-groups'
import { StageTag } from './stage-tag'
import { ReferenceList, type Spec, SpecGrid, TaskDescription, TaskProgress } from './task-facts'
import {
  deadlineLabel,
  durationLabel,
  RESOLVED_TEXT,
  shortVersion,
  taskIdLine,
  taskNameOf,
} from './task-format'
import { CoverStack, TaskName } from './task-name'
import { callCardTool } from './tool-calls'
import { VersionPicker } from './version-picker'
import { type Delivery, type TaskDetailView, taskDetailViewSchema } from './views'

type DeliveryStatus = Parameters<typeof DeliveryStatusTag>[0]['status']

/** 这一版的状态：有结论取结论；没有结论且是视图里的待验收版本（`pendingVersion`）为待验收；其余为 null。 */
const deliveryStatusOf = (
  delivery: Delivery,
  pendingVersion: number | null,
): DeliveryStatus | null =>
  delivery.outcome ?? (delivery.version === pendingVersion ? 'pending' : null)

const resolvedSchema = z.object({ number: z.int(), version: z.int() })

type DetailProps = {
  view: TaskDetailView
  /** 验收或提修改意见之后（成功或失败）重新取到的视图。 */
  onRefreshed: (view: TaskDetailView) => void
  /** 验收或提修改意见成功、并重新取过详情（不论取没取到）之后调用。 */
  onResolved?: (resolution: Resolution) => void
  /**
   * 嵌在查询卡展开的行里：行上已有封面、名称与状态，不画头部；交付过的单在视频上方只留一行交付概要、
   * 这一版的状态与版本选择。
   */
  embedded?: boolean
}

/** 打开的验收确认或意见框，绑定在打开时的需求单与交付版本上。 */
type OpenStep = { kind: StepKind; number: number; version: number }

/**
 * 一张需求单的详情（详情卡与查询卡展开的行共用）：头部（封面、名称、这一版的状态、版本选择），交付视频与链接，
 * 修改意见与上一轮要求，商品、规格、需求描述、参考视频；还没有交付时最后是当前进度，交付过的最后是验收操作或这一版的结论。
 *
 * 默认看最新一版；切换版本时名称、视频、时长、制作人、交付时间、状态、意见与可用操作一起换，需求单的整体状态不变。
 * 视图允许处理（`can_resolve`）、需求单已交付、看的是视图里的待验收版本且这一版还没有结论时才有验收通过与提修改意见，
 * 提交的期望版本就是正在看的这一版；其余版本只读。
 */
export function TaskDetail({ embedded = false, onRefreshed, onResolved, view }: DetailProps) {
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
    view.can_resolve &&
    view.status === 'delivered' &&
    shown.version === view.version &&
    shown.outcome === null &&
    handled !== shown.version
  const bound =
    step !== null && actionable && step.number === view.number && step.version === shown.version
  // 刷新或换版后，看的已不是打开时那一版、或那一版已不待验收，就关掉，免得对另一版生效
  if (step !== null && !bound) setStep(null)

  const { number } = view
  const locked = pending !== null

  /** 重新取详情，返回是否取到。 */
  const refresh = async (): Promise<boolean> => {
    const loaded = await callCardTool(
      app,
      'app_get_video_task_view',
      { number },
      taskDetailViewSchema,
    )
    if (loaded.ok) onRefreshed(loaded.data)
    return loaded.ok
  }

  const resolve = async (version: number, kind: Resolution, feedback: string) => {
    setPending(kind)
    setFailure(null)
    const args =
      kind === 'accept'
        ? { expected_version: version, number }
        : { expected_version: version, feedback, number }
    const result = await callCardTool(
      app,
      kind === 'accept' ? 'accept_video_task' : 'request_video_task_changes',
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
      setFailure(`${RESOLVED_TEXT[kind]}，暂时没有取到最新状态`)
    }
    setPending(null)
    if (result.ok) onResolved?.(kind)
  }

  const conclusion =
    shown === undefined || actionable ? null : conclusionOf(shown, shown === latest, view)
  const footer = actionable ? (
    <AcceptActions
      confirmTitle={`确认验收 #${number} · ${shortVersion(shown.version)}？`}
      keptFeedback={feedbackOf(number, shown.version)}
      key={`${number}:${shown.version}`}
      onAccept={() => void resolve(shown.version, 'accept', '')}
      onFeedbackChange={(text) => keepFeedback(number, shown.version, text)}
      onRequestChanges={(feedback) => void resolve(shown.version, 'changes', feedback)}
      onStepChange={(kind) =>
        setStep(kind === null ? null : { kind, number, version: shown.version })
      }
      pending={pending}
      step={bound ? step.kind : null}
    />
  ) : conclusion === null ? null : (
    <p className="flex items-center gap-1.5 text-body-sm text-on-surface-variant tabular-nums">
      {conclusion.accepted ? <Icon decorative name="check" size="sm" /> : null}
      {conclusion.text}
    </p>
  )

  const versions = view.deliveries.map((each) => each.version)
  return (
    <div className="flex min-w-0 flex-col">
      {embedded ? null : (
        <DetailHead
          locked={locked}
          onPick={setPicked}
          shown={shown ?? null}
          versions={versions}
          view={view}
        />
      )}
      <div className="flex min-w-0 flex-col gap-5 px-4 py-4 @lg:px-5">
        {shown === undefined ? null : (
          <>
            {embedded ? (
              <DeliveryLine
                locked={locked}
                onPick={setPicked}
                pendingVersion={view.version}
                shown={shown}
                versions={versions}
              />
            ) : null}
            <DeliveryMedia delivery={shown} key={shown.version} />
            <DeliveryNotes
              deliveries={view.deliveries}
              locked={locked}
              onPick={setPicked}
              shown={shown}
            />
          </>
        )}
        <ProductGroups products={view.products} />
        <SpecGrid extra={extraSpecsOf(view)} task={view} />
        <TaskDescription text={view.description} />
        <ReferenceList references={view.references} />
        {shown === undefined ? <TaskProgress status={view.status} /> : null}
      </div>
      {footer === null && failure === null ? null : (
        <div className="flex min-w-0 flex-col gap-2 border-t border-hairline px-4 py-3 @lg:px-5">
          {failure === null ? null : <InlineAlert message={failure} />}
          {footer}
        </div>
      )}
    </div>
  )
}

type VersionStateProps = {
  /** 正在看的那一版。 */
  shown: Delivery
  /** 视图里的待验收版本号；没有待验收的版本时为 null。 */
  pendingVersion: number | null
  versions: readonly number[]
  onPick: (version: number) => void
  locked: boolean
}

/** 这一版的状态与版本选择（只有一版时不选）。 */
function VersionState({ locked, onPick, pendingVersion, shown, versions }: VersionStateProps) {
  const status = deliveryStatusOf(shown, pendingVersion)
  return (
    <>
      {status === null ? <span /> : <DeliveryStatusTag status={status} />}
      {versions.length < 2 ? null : (
        <VersionPicker
          disabled={locked}
          onChange={onPick}
          value={shown.version}
          versions={versions}
        />
      )}
    </>
  )
}

type DetailHeadProps = Omit<VersionStateProps, 'shown' | 'pendingVersion'> & {
  view: TaskDetailView
  /** 正在看的那一版；还没有交付时为 null。 */
  shown: Delivery | null
}

/**
 * 详情卡的头部：封面、名称与「N 款」，下一行概要；右边是这一版的状态与版本选择。
 * 已交付：名称取这一版的交付文件名，概要是编号、交付时间、制作人与视频实际时长；还没有交付：名称是正式标题，
 * 状态是需求单的阶段，概要是编号、品牌与 CT。
 */
function DetailHead({ locked, onPick, shown, versions, view }: DetailHeadProps) {
  const name =
    shown === null
      ? taskNameOf(null, view.title, view.number)
      : taskNameOf(shown.video?.file_name ?? null, view.title, view.number)
  const covers = view.products.flatMap((product) => product.image_urls.slice(0, 1))
  const summary =
    shown === null
      ? taskIdLine(view.number, view.products)
      : [
          `#${view.number}`,
          `${momentShortLabel(shown.delivered_at)} 交付`,
          shown.producer,
          actualDuration(shown),
        ]
          .filter((part) => part !== null && part !== '')
          .join(' · ')
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline px-4 py-3.5 @lg:px-5">
      <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
        <CoverStack name={name} urls={covers} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <TaskName name={name} styles={view.products.length} />
          <p className="truncate text-label text-on-surface-muted tabular-nums">{summary}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 @max-lg:w-full @max-lg:justify-between">
        {shown === null ? (
          <StageTag label={view.stage_label} stage={view.stage} />
        ) : (
          <VersionState
            locked={locked}
            onPick={onPick}
            pendingVersion={view.version}
            shown={shown}
            versions={versions}
          />
        )}
      </div>
    </header>
  )
}

/**
 * 嵌在列表行里时交付视频上方的一行：交付的是什么、制作人、交付时间与视频实际时长，右边是这一版的状态与版本选择。
 */
function DeliveryLine(props: VersionStateProps) {
  const { shown } = props
  const summary = [
    shown.video === null ? '交付' : '交付视频',
    shown.producer,
    momentShortLabel(shown.delivered_at),
    actualDuration(shown),
  ]
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="min-w-0 text-on-surface-variant tabular-nums">
        {summary.filter((part) => part !== null).join(' · ')}
      </p>
      <div className="flex shrink-0 items-center gap-3">
        <VersionState {...props} />
      </div>
    </div>
  )
}

/** 这一版视频的实际时长（不是下单时的期望时长）；没读到就不写。 */
const actualDuration = (delivery: Delivery): string | null => {
  const ms = delivery.video?.duration_ms ?? null
  return ms === null ? null : durationLabel(Math.round(ms / 1000))
}

/** 规格块里接在固定几项后面的：期望交付日；还没有交付时再加制作人、提交与认领时间。 */
const extraSpecsOf = (view: TaskDetailView): Spec[] => [
  { label: '期望交付日', value: view.deadline === null ? null : deadlineLabel(view.deadline) },
  ...(view.deliveries.length > 0
    ? []
    : [
        { label: '制作人', value: view.producer },
        {
          label: '提交时间',
          value: view.submitted_at === null ? null : momentShortLabel(view.submitted_at),
        },
        {
          label: '认领时间',
          value: view.claimed_at === null ? null : momentShortLabel(view.claimed_at),
        },
      ]),
]

/** 交付视频（按原始比例居中）与交付链接；同一版两样都有时都显示。 */
function DeliveryMedia({ delivery }: { delivery: Delivery }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {delivery.video === null ? null : (
        <DeliveryVideo label={delivery.video.file_name} url={delivery.video.url} />
      )}
      {delivery.delivery_url === null ? null : (
        <p className="flex min-w-0 items-center justify-center gap-2 text-body-sm">
          <span className="shrink-0 text-on-surface-muted">交付链接</span>
          <LinkText url={delivery.delivery_url} />
        </p>
      )}
    </div>
  )
}

/**
 * 没有验收操作时操作区的位置写的这一版结论：已验收写验收时间；最新一版有修改意见且需求单在制作中时写等待新版交付。
 * 其余情况为 null，不占位。
 */
const conclusionOf = (
  delivery: Delivery,
  latest: boolean,
  view: TaskDetailView,
): { accepted: boolean; text: string } | null => {
  if (delivery.outcome === 'accepted') {
    const at = delivery.resolved_at === null ? '' : ` · ${momentShortLabel(delivery.resolved_at)}`
    return { accepted: true, text: `${shortVersion(delivery.version)} 已验收${at}` }
  }
  if (latest && delivery.outcome === 'changes_requested' && view.status === 'producing') {
    return { accepted: false, text: '等待新版交付' }
  }
  return null
}
