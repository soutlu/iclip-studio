import { useState } from 'react'
import { z } from 'zod'
import { BAR_BUTTON, BAR_BUTTON_FILLED, BarConfirm } from '@/features/tasks/components/bar-confirm'
import { BAR_CONFIRMS } from '@/features/tasks/components/task-action-looks'
import { useMediaRatios } from '@/features/tasks/media-ratios'
import { versionLabel } from '@/features/tasks/task-labels'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { useCardRuntime } from './card-runtime-context'
import { ChangesPanel } from './changes-panel'
import { deliveryRatioOf } from './delivery-poster'
import { DeliveryStage } from './delivery-stage'
import { changesRequestedLine, deliveryAcceptedLine } from './model-context'
import { RESOLVED_TEXT, type Resolution } from './resolution'
import { TaskPanel } from './task-panel'
import { callCardTool } from './tool-calls'
import { usePanelViewer } from './use-panel-viewer'
import { type TakeBackAction, useTakeBackCall } from './use-take-back'
import { type TaskDetailView, taskDetailViewSchema } from './views'

const resolvedSchema = z.object({ number: z.int(), version: z.int() })

type DetailProps = {
  view: TaskDetailView
  /** 操作之后（成功或失败）重新取到的视图。 */
  onRefreshed: (view: TaskDetailView) => void
  /** 验收或提修改意见成功、并重新取过详情（不论取没取到）之后。 */
  onResolved?: (resolution: Resolution) => void
  /** 撤回或删除成功之后；不给时不显示这两个动作。 */
  onTakenBack?: (action: TakeBackAction) => void
}

/** 打开着的一步；验收与意见绑定在打开时的需求单与交付版本上。 */
type OpenStep =
  { kind: Resolution; number: number; version: number } | { kind: TakeBackAction; number: number }

/**
 * 一张需求单的详情，详情卡与查询卡展开的行共用。
 *
 * 默认看最新一版，可以切换版本。视图允许处理（`can_resolve`）、需求单待验收、看的是视图里的待验收版本且这一版还没有
 * 结论时才有验收通过与提修改意见，提交的期望版本就是正在看的这一版；其余版本只读。
 */
export function TaskDetail({ onRefreshed, onResolved, onTakenBack, view }: DetailProps) {
  const { app, feedbackOf, keepFeedback, recordResult } = useCardRuntime()
  const callTakeBack = useTakeBackCall()
  const ratios = useMediaRatios()
  const viewer = usePanelViewer()
  const [picked, setPicked] = useState<number | null>(null)
  const [step, setStep] = useState<OpenStep | null>(null)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // 已经处理过、但没取到新状态的版本：不再给它验收操作，免得重复提交
  const [handled, setHandled] = useState<number | null>(null)

  const { number } = view
  const shown = view.deliveries.find((each) => each.version === picked) ?? view.deliveries.at(-1)
  const actionable =
    shown !== undefined &&
    view.can_resolve &&
    view.status === 'delivered' &&
    shown.version === view.version &&
    shown.outcome === null &&
    handled !== shown.version
  const removable = onTakenBack !== undefined && view.can_take_back
  // 刷新或换版后，看的已不是打开时那一版、或已经不能做这一步，就关掉，免得对另一版生效
  const bound =
    step !== null &&
    step.number === number &&
    ('version' in step ? actionable && step.version === shown.version : removable)
  if (step !== null && !bound) setStep(null)
  const open = bound ? step : null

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
    setPending(true)
    setFailure(null)
    const args = { expected_version: version, number }
    const result = await callCardTool(
      app,
      kind === 'accept' ? 'accept_video_task' : 'request_video_task_changes',
      kind === 'accept' ? args : { ...args, feedback },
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
    setPending(false)
    if (result.ok) onResolved?.(kind)
  }

  const takeBack = async (action: TakeBackAction) => {
    setPending(true)
    setFailure(null)
    const result = await callTakeBack(action, [number])
    if (result.ok) {
      onTakenBack?.(action)
      return
    }
    await refresh()
    setStep(null)
    setFailure(result.message)
    setPending(false)
  }

  const confirming = open === null || open.kind === 'changes' ? null : open
  const confirm =
    confirming === null ? null : 'version' in confirming ? (
      <BarConfirm
        confirmLabel="确认验收"
        danger={false}
        message="验收后可发布，不能再提修改意见"
        onCancel={() => setStep(null)}
        onConfirm={() => void resolve(confirming.version, 'accept', '')}
        pending={pending}
        title={`验收通过${versionLabel(confirming.version)}？`}
      />
    ) : (
      <TakeBackConfirm
        action={confirming.kind}
        onCancel={() => setStep(null)}
        onConfirm={() => void takeBack(confirming.kind)}
        pending={pending}
        producer={view.producer}
      />
    )

  return (
    <TaskPanel
      actions={
        actionable && open === null ? (
          <>
            <Button
              className={BAR_BUTTON_FILLED}
              onClick={() => setStep({ kind: 'changes', number, version: shown.version })}
              size="md"
              variant="tonal"
            >
              提修改意见
            </Button>
            <Button
              className={BAR_BUTTON_FILLED}
              onClick={() => setStep({ kind: 'accept', number, version: shown.version })}
              size="md"
              variant="inverted"
            >
              验收通过
            </Button>
          </>
        ) : removable ? (
          <>
            <Button
              className={BAR_BUTTON}
              leadingIcon="undo"
              onClick={() => setStep({ kind: 'withdraw', number })}
              size="md"
              variant="ghost"
            >
              撤回
            </Button>
            <Button
              className={BAR_BUTTON}
              leadingIcon="delete"
              onClick={() => setStep({ kind: 'delete', number })}
              size="md"
              variant="ghost"
            >
              删除
            </Button>
          </>
        ) : null
      }
      confirm={confirm}
      delivery={
        shown === undefined
          ? null
          : {
              content: (
                <DeliveryStage
                  deliveries={view.deliveries}
                  locked={pending}
                  onPick={(version) => {
                    viewer.close()
                    setPicked(version)
                  }}
                  ratios={ratios}
                  shown={shown}
                  viewer={viewer}
                />
              ),
              ratio: deliveryRatioOf(shown, ratios),
            }
      }
      ratios={ratios}
      task={view}
      viewer={viewer}
    >
      {failure === null ? null : <InlineAlert message={failure} />}
      {open?.kind === 'changes' ? (
        <ChangesPanel
          initial={feedbackOf(number, open.version)}
          onCancel={() => setStep(null)}
          onChange={(text) => keepFeedback(number, open.version, text)}
          onSubmit={(feedback) => void resolve(open.version, 'changes', feedback)}
          pending={pending}
        />
      ) : null}
    </TaskPanel>
  )
}

function TakeBackConfirm({
  action,
  producer,
  ...bar
}: {
  action: TakeBackAction
  producer: string | null
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { confirmLabel, danger, message, title } =
    BAR_CONFIRMS[action === 'withdraw' ? 'withdraw' : 'deleteTask']
  return (
    <BarConfirm
      {...bar}
      confirmLabel={confirmLabel}
      danger={danger}
      message={producer === null ? message : `${producer}已认领，${message}`}
      title={title}
    />
  )
}
