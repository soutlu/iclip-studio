import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { useTaskPublications } from '@/shared/publications'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import { useMediaRatios } from '../media-ratios'
import { canEditMaterials, panelActionsOf, taskActionsOf } from '../task-actions'
import type { TaskCreationStarter } from '../task-creation'
import { taskStepsOf } from '../task-steps'
import {
  acceptedDeliveryOf,
  pendingDeliveryOf,
  useTasksFollowPublications,
  type Task,
} from '../tasks.api'
import { useDeliveryDraft, type DeliveryUploads } from './delivery-uploads'
import { TaskActionDialogs } from './task-action-dialogs'
import { startBlockedOf } from './task-action-looks'
import { TaskBrief } from './task-brief'
import { TaskDeliveryStage } from './task-delivery-stage'
import { TaskMaterialsSection, type DropGroup } from './task-materials'
import { StartCreation } from './task-panel-actions'
import { TaskPanelFooter } from './task-panel-footer'
import { FileInput } from './file-input'
import { TaskPublicationDialog } from './task-publication'
import { TaskRecordsDialog } from './task-records-dialog'
import { TaskStepLine } from './task-step-line'
import { useDeliveryStage } from './use-delivery-stage'
import { usePanelLayout } from './use-panel-layout'
import { useTaskActionRunner } from './use-task-action-runner'
import { useTaskMaterials } from './use-task-materials'
import './task-panel.css'

type TaskPanelProps = {
  task: Task
  creation: TaskCreationStarter
  /** 「关联对话」弹窗的内容，由路由注入（需求单不能引用对话功能）。 */
  relatedContent: (taskId: string) => ReactNode
  uploads: DeliveryUploads
  /** 草稿或需求单删掉之后。 */
  onDeleted: () => void
  /** 从行上「去验收」「去发布」展开：把底部栏带进视野并聚焦主按钮，做完调 `onRevealed`。 */
  revealActions: boolean
  onRevealed: () => void
}

/**
 * 列表里展开的需求单面板。还没有交付时左边是素材（各款产品图与参考视频），右边是需求描述和时间轴；有了交付视频后
 * 左边换成视频，素材移到描述下面。底部栏是入口与动作。窄时叠成一栏。制作人可以在这里整理素材、上传交付视频。
 */
export function TaskPanel({
  creation,
  onDeleted,
  onRevealed,
  relatedContent,
  revealActions,
  task,
  uploads,
}: TaskPanelProps) {
  const user = useUser().data
  const userId = user?.id ?? null
  const canWrite = hasPermission(user, PERMISSION.tasksWrite)
  const canRun = hasPermission(user, PERMISSION.agentRun)
  const editable = canEditMaterials(task, userId, canWrite)
  const materials = useTaskMaterials(task, editable)
  // 当前这一版：待验收的那版，没有时是验收通过的那版；只有带视频的版本才可能被发布
  const current = pendingDeliveryOf(task) ?? acceptedDeliveryOf(task)
  const publications = useTaskPublications(current?.video ? task.id : null)
  useTasksFollowPublications(publications.data)
  const record =
    current === null ? undefined : publications.data?.find((item) => item.deliveryId === current.id)
  const actions = panelActionsOf(
    taskActionsOf(task, userId, canWrite, {
      canPublish: hasPermission(user, PERMISSION.publicationsPublish),
      publications: publications.data,
    }),
  )
  const fileRef = useRef<HTMLInputElement>(null)
  const chooseDelivery = () => fileRef.current?.click()
  const runner = useTaskActionRunner({ onDeleted, onDeliver: chooseDelivery, record, task })
  const [records, setRecords] = useState(false)
  const [related, setRelated] = useState(false)
  const [data, setData] = useState(false)
  const published = record?.status === 'published' ? record : undefined

  const draft = useDeliveryDraft(uploads, task.id)
  const delivery = editable ? draft : null
  const ratios = useMediaRatios()
  const stage = useDeliveryStage(task, delivery?.upload ?? null, ratios)
  const sectionRef = useRef<HTMLElement>(null)
  usePanelLayout(sectionRef, stage.ratio)

  const receive = (files: readonly File[], group: DropGroup | null) => {
    if (materials.editing === null) return
    const images = files.filter((file) => file.type.startsWith('image/'))
    const others = files.filter((file) => !images.includes(file))
    if (images.length > 0) {
      materials.editing.slot(typeof group === 'number' ? group : 0).upload(images)
    }
    if (others.length === 0) return
    if (group === 'references') materials.editing.uploadReferences(others)
    else uploads.receive(task, others)
  }
  const drop = useFileDropTarget({
    blocked: false,
    onDirectory: (files) => receive(files, null),
    onFiles: (files) => receive(files, null),
  })

  const actionsRef = useRef<HTMLDivElement>(null)
  // 选好视频后面板变高，把带「提交」的底部栏带进视野
  const staged = delivery !== null && delivery.upload !== null
  const wasStagedRef = useRef(staged)
  useEffect(() => {
    if (staged && !wasStagedRef.current) {
      actionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
    wasStagedRef.current = staged
  }, [staged])
  const hasActions = actions.primary.length > 0
  const revealed = useEffectEvent(onRevealed)
  useEffect(() => {
    if (!revealActions || !hasActions) return
    const footer = actionsRef.current
    footer?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    // 主按钮是右侧最后一个
    const buttons = footer?.querySelectorAll<HTMLButtonElement>('button')
    buttons?.[buttons.length - 1]?.focus({ preventScroll: true })
    revealed()
  }, [hasActions, revealActions])

  return (
    <section
      aria-label="需求详情"
      className="group/panel @container/panel flex flex-col gap-4 px-(--task-row-pad) pt-2 pb-4"
      data-over={drop.dragOver ? '' : undefined}
      ref={sectionRef}
      {...(editable ? drop.dragHandlers : {})}
    >
      <div
        className="task-panel-body"
        data-part="body"
        data-video={stage.ratio === null ? undefined : stage.ratio < 1 ? 'portrait' : 'landscape'}
      >
        <TaskDeliveryStage ratios={ratios} stage={stage} taskId={task.id} uploads={uploads} />
        <TaskBrief compact={stage.current !== null} publication={record} task={task} />
        <TaskMaterialsSection
          canRetry={
            canWrite &&
            userId !== null &&
            (task.creator.id === userId || task.producer?.id === userId)
          }
          materials={materials}
          onChooseDelivery={editable && stage.current === null ? chooseDelivery : null}
          onFiles={receive}
          ratios={ratios}
          task={task}
        />
        <TaskStepLine
          steps={taskStepsOf({
            ...task,
            acceptedAt: acceptedDeliveryOf(task)?.resolvedAt ?? null,
            creatorName: task.creator.name,
            deliveredAt: task.deliveries.at(-1)?.deliveredAt ?? null,
            producerName: task.producer?.name ?? null,
            publishedAt: record?.status === 'published' ? record.publishedAt : null,
          })}
        />
      </div>
      <TaskPanelFooter
        actions={actions}
        actionsRef={actionsRef}
        canRun={canRun}
        creation={creation}
        delivery={delivery}
        onChooseDelivery={chooseDelivery}
        onOpenData={published === undefined ? null : () => setData(true)}
        onOpenRecords={() => setRecords(true)}
        onOpenRelated={() => setRelated(true)}
        runner={runner}
        savingMaterials={materials.busy}
        task={task}
        uploads={uploads}
      />

      <FileInput
        accept={MEDIA_VIDEO_ACCEPT}
        fileRef={fileRef}
        label="交付视频"
        multiple={false}
        onFiles={(files) => uploads.receive(task, files)}
      />
      <TaskActionDialogs runner={runner} task={task} />
      <TaskRecordsDialog onOpenChange={setRecords} open={records} task={task} />
      <DialogRoot onOpenChange={setRelated} open={related}>
        <DialogSurface aria-describedby={undefined} className="max-w-xl" returnFocus>
          <DialogHeader
            actions={
              [...actions.secondary, ...actions.primary].includes('startCreation') ? (
                <StartCreation
                  blocked={startBlockedOf(canRun, materials.busy)}
                  creation={creation}
                  task={task}
                  variant="outlined"
                />
              ) : null
            }
            closeLabel="关闭"
            title="关联对话"
          />
          <DialogBody>{related ? relatedContent(task.id) : null}</DialogBody>
        </DialogSurface>
      </DialogRoot>
      {published === undefined ? null : (
        <TaskPublicationDialog
          onOpenChange={setData}
          open={data}
          publication={published}
          task={task}
        />
      )}
    </section>
  )
}
