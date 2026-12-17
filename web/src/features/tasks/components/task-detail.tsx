import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { useShellChrome } from '@/shared/shell'
import { Button, IconButton } from '@/shared/ui/button'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import { ListError, ListPending } from '@/shared/ui/list-state'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '@/shared/ui/tabs'
import { canEditProductImages } from '../task-actions'
import type { TaskCreationStarter } from '../task-creation'
import { monthDayLabel } from '../task-dates'
import { normalizeStyleNo } from '../task-form'
import { TASK_DETAIL_TAB_LABELS, type TaskDetailTab } from '../task-labels'
import { taskTitlePreview } from '../task-title'
import { isTaskMissing, useCatalogStyle, useTask, type Task } from '../tasks.api'
import { TaskDetailActions } from './task-detail-actions'
import { TaskInfo } from './task-info'
import { TaskProgress } from './task-progress'
import { TaskStatusTag } from './task-status-tag'
import { useProductImageDrafts } from './use-product-image-drafts'

const CONTENT_CLASS = 'mx-auto w-full max-w-3xl px-4 sm:px-6'

type TaskDetailProps = {
  taskId: string
  /** 列表里已有的这张单，详情读回来之前先用它显示。 */
  listed: Task | undefined
  tab: TaskDetailTab
  onTabChange: (tab: TaskDetailTab) => void
  /** 按列表已加载的顺序，到头为 null。 */
  previousId: string | null
  nextId: string | null
  onStep: (taskId: string) => void
  onClose: () => void
  creation: TaskCreationStarter
  relatedContent: (taskId: string) => ReactNode
}

/** 需求单详情，盖在列表上面：顶栏（返回、上一条 / 下一条）、头部、三个页签、底部动作。Esc 返回列表。 */
export function TaskDetail({
  creation,
  listed,
  nextId,
  onClose,
  onStep,
  onTabChange,
  previousId,
  relatedContent,
  tab,
  taskId,
}: TaskDetailProps) {
  // 删掉草稿后先停读这张单再返回：详情卸下前的重渲染会把已移除的缓存重新读一遍，拿到 404
  const [deleted, setDeleted] = useState(false)
  const query = useTask(deleted ? null : taskId, listed)
  const { sidebarOverlay } = useShellChrome()
  useEscapeBack(onClose)

  return (
    <section
      aria-label="需求详情"
      className="absolute inset-0 flex flex-col bg-surface-container-lowest"
    >
      <header className="shrink-0 border-b border-hairline">
        {/* 窄屏收起侧栏时左上角浮着展开按钮，顶栏给它让位 */}
        <div
          className={cn(CONTENT_CLASS, 'flex h-16 items-center gap-1', sidebarOverlay && 'pl-14')}
        >
          <Button
            aria-label="返回需求单"
            className="-ml-2.5 px-2.5 text-body font-semibold"
            leadingIcon="back"
            onClick={onClose}
            size="md"
            variant="ghost"
          >
            需求单
          </Button>
          <Icon className="text-on-surface-faint" decorative name="disclosure" size="sm" />
          <span className="px-2 text-body-sm text-on-surface-muted">需求详情</span>
          <span className="ml-auto flex items-center gap-1">
            <IconButton
              disabled={previousId === null}
              label="上一条"
              name="collapse"
              onClick={() => previousId !== null && onStep(previousId)}
              size="md"
            />
            <IconButton
              className="-mr-2"
              disabled={nextId === null}
              label="下一条"
              name="expand"
              onClick={() => nextId !== null && onStep(nextId)}
              size="md"
            />
          </span>
        </div>
      </header>

      {deleted ? null : query.data !== undefined ? (
        <TaskSheet
          creation={creation}
          // 换单时页内状态（弹窗、未存的产品图）一律重来
          key={query.data.id}
          onDeleted={() => {
            setDeleted(true)
            onClose()
          }}
          onTabChange={onTabChange}
          relatedContent={relatedContent}
          tab={tab}
          task={query.data}
        />
      ) : query.isError && isTaskMissing(query.error) ? (
        <div className="flex flex-col items-center gap-4 py-24 text-center">
          <p className="text-body text-on-surface-variant">需求单不存在或无权查看</p>
          <Button leadingIcon="back" onClick={onClose} size="md" variant="outlined">
            返回需求单列表
          </Button>
        </div>
      ) : query.isError ? (
        <ListError message="读取需求单失败" onRetry={() => void query.refetch()} />
      ) : (
        <ListPending label="正在读取需求单" />
      )}
    </section>
  )
}

type TaskSheetProps = Pick<
  TaskDetailProps,
  'creation' | 'onTabChange' | 'relatedContent' | 'tab'
> & {
  onDeleted: () => void
  task: Task
}

function TaskSheet({
  creation,
  onDeleted,
  onTabChange,
  relatedContent,
  tab,
  task,
}: TaskSheetProps) {
  const user = useUser().data
  const userId = user?.id ?? null
  const canWrite = hasPermission(user, PERMISSION.tasksWrite)
  // 未保存的产品图放在这一层：底部动作条要用，切页签也不能丢；换单时整张重来，改动直接丢弃
  const images = useProductImageDrafts(task, canEditProductImages(task, userId, canWrite))
  // 关联对话挂在制作人名下，没有制作人就没有这一页
  const tabs: TaskDetailTab[] =
    task.producer === null ? ['progress', 'info'] : ['progress', 'info', 'conversations']
  const shown = tabs.includes(tab) ? tab : 'progress'

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cn(CONTENT_CLASS, 'pt-8 pb-12')}>
          <TaskHeading task={task} />
          <TabsRoot
            onValueChange={(value) => {
              const next = tabs.find((each) => each === value)
              if (next !== undefined) onTabChange(next)
            }}
            value={shown}
          >
            <TabsList
              aria-label="需求详情页签"
              className="mt-6 h-11 gap-6 border-b border-hairline"
            >
              {tabs.map((each) => (
                <TabsTrigger className="shrink-0 px-0 after:inset-x-0" key={each} value={each}>
                  {TASK_DETAIL_TAB_LABELS[each]}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="progress">
              <TaskProgress task={task} />
            </TabsContent>
            <TabsContent value="info">
              <TaskInfo editing={images.editing} task={task} />
            </TabsContent>
            {task.producer === null ? null : (
              <TabsContent className="pt-3" value="conversations">
                {relatedContent(task.id)}
              </TabsContent>
            )}
          </TabsRoot>
        </div>
      </div>
      <TaskDetailActions
        canPublish={hasPermission(user, PERMISSION.publicationsPublish)}
        canRun={hasPermission(user, PERMISSION.agentRun)}
        canWrite={canWrite}
        creation={creation}
        images={images.saveState}
        onDeleted={onDeleted}
        task={task}
        userId={userId}
      />
    </>
  )
}

function TaskHeading({ task }: { task: Task }) {
  const { copied, copy } = useCopyFeedback()
  const draft = task.status === 'draft'
  const draftTitle = useDraftTitle(draft ? task : null)
  const title = task.title ?? draftTitle ?? `#${task.number}`
  const at = draft ? task.updatedAt : (task.submittedAt ?? task.createdAt)
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <span className="text-body-sm text-on-surface-muted tabular-nums">#{task.number}</span>
        <IconButton
          label={copied ? '已复制编号' : '复制编号'}
          name={copied ? 'check' : 'copy'}
          onClick={() => void copy(`#${task.number}`)}
          size="xs"
        />
        <span className="ml-1.5">
          <TaskStatusTag status={task.status} />
        </span>
      </div>
      <h1 className="text-title-lg font-semibold wrap-break-word text-on-surface">{title}</h1>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-on-surface-muted">
        <span>{[task.creator.name, ...task.creator.departments].join(' · ')}</span>
        <span>
          {monthDayLabel(at)} {draft ? '保存' : '提交'}
        </span>
      </p>
    </header>
  )
}

/** 草稿还没有标题，照新建弹窗的规则给个预览（带编号，品牌按第一款款号查）。 */
function useDraftTitle(task: Task | null): string | null {
  const first = task === null ? '' : normalizeStyleNo(task.products[0]?.styleNo ?? '')
  const brandName = useCatalogStyle(first === '' ? null : first).data?.brand?.name ?? null
  if (task === null) return null
  return taskTitlePreview({
    brandName,
    country: task.country,
    number: task.number,
    platform: task.platform ?? '',
    styleNos: task.products.map((item) => normalizeStyleNo(item.styleNo)),
  })
}

const FIELD_SELECTOR = 'input, textarea, select'
// 开着的弹窗、弹层、菜单与放大图都按自己的方式用掉 Esc
const OPEN_LAYER_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]'

/** 没有弹窗、弹层或放大图开着，焦点也不在输入框里时，Esc 返回列表。 */
function useEscapeBack(onBack: () => void) {
  const back = useEffectEvent(onBack)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest(FIELD_SELECTOR) !== null)
      ) {
        return
      }
      if (document.querySelector(OPEN_LAYER_SELECTOR) !== null) return
      back()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
