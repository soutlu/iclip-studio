import { Fragment, useEffect, useRef, useState } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { useCopyFeedback } from '@/shared/ui/copy-feedback'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS, TASK_COUNTRIES } from '../task-labels'
import { taskNameOf, type Task } from '../tasks.api'
import { TaskCover } from './task-row'

/** 规格一行：国家 · 平台 · 交付类型 · 制作方式 · 时长，没有的项跳过。 */
const specLineOf = (task: Task): string =>
  [
    TASK_COUNTRIES[task.country] ?? task.country,
    task.platform,
    DELIVERY_TYPE_LABELS[task.deliveryType],
    PRODUCTION_METHOD_LABELS[task.productionMethod],
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
  ]
    .filter((part) => part !== null && part !== '')
    .join(' · ')

/** 面板里描述最多显示几行；超出才给「查看全文」。 */
const CLAMP_CLASS = 'line-clamp-4'

/**
 * 面板里的需求信息：描述最多四行（保留换行，长串折行），被截断时标题右侧给「查看全文」开弹窗；下面是规格一行、
 * 参考链接、当前款的「品牌 · 颜色 · CT」。
 */
export function TaskBrief({ position, task }: { task: Task; position: number }) {
  const textRef = useRef<HTMLParagraphElement>(null)
  const clipped = useClipped(textRef, task.description)
  const [reading, setReading] = useState(false)
  const product = task.products[position]
  const productLine = [product?.brand?.name, product?.color, product?.ct?.name]
    .filter((part) => part !== undefined && part !== null && part !== '')
    .join(' · ')
  const empty = task.description.trim() === ''

  return (
    <section aria-label="需求信息" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-(--control-height-sm) items-center justify-between gap-2">
        <h3 className="text-body font-semibold text-on-surface">需求信息</h3>
        {clipped ? (
          <Button
            onClick={() => setReading(true)}
            size="compact"
            trailingIcon="external"
            variant="ghost"
          >
            查看全文
          </Button>
        ) : null}
      </div>
      <p
        className={cn(
          'text-body-sm',
          empty
            ? 'text-on-surface-muted'
            : [CLAMP_CLASS, 'wrap-anywhere whitespace-pre-wrap text-on-surface'],
        )}
        ref={textRef}
      >
        {empty ? '暂未填写' : task.description}
      </p>
      <p className="text-label text-on-surface-muted">{specLineOf(task)}</p>
      {task.referenceUrls.length > 0 ? (
        <ul aria-label="参考链接" className="flex flex-col gap-1">
          {task.referenceUrls.map((url) => (
            <ReferenceLink key={url} url={url} />
          ))}
        </ul>
      ) : null}
      {productLine === '' ? null : (
        <p className="truncate text-label text-on-surface-muted" title={productLine}>
          {productLine}
        </p>
      )}
      <TaskBriefDialog onOpenChange={setReading} open={reading} task={task} />
    </section>
  )
}

/** 描述是否被行数截断；内容或宽度变了重新量。 */
function useClipped(ref: React.RefObject<HTMLElement | null>, content: string): boolean {
  const [clipped, setClipped] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    // 开始观察时会先回调一次，不用另外先量
    const observer = new ResizeObserver(() =>
      setClipped(element.scrollHeight > element.clientHeight + 1),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [content, ref])
  return clipped
}

/** 一条参考链接：点了在新标签页打开，右侧复制。 */
function ReferenceLink({ url }: { url: string }) {
  const { copied, copy } = useCopyFeedback()
  return (
    <li className="flex min-w-0 items-center gap-1">
      <a
        className="inline-flex min-w-0 items-center gap-1.5 rounded-xs text-body-sm text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
        href={url}
        rel="noreferrer"
        target="_blank"
      >
        <Icon className="shrink-0 text-on-surface-variant" decorative name="link" size="sm" />
        <span className="truncate">{url}</span>
      </a>
      <IconButton
        label={copied ? '已复制链接' : '复制链接'}
        name={copied ? 'check' : 'copy'}
        onClick={() => void copy(url)}
        size="xs"
      />
    </li>
  )
}

// 独占一行、形如「0–3 秒 · 站台」的时间段小标题
const SEGMENT_HEADING = /^\s*\d+(?:\.\d+)?\s*[-–~～至]\s*\d+(?:\.\d+)?\s*秒\s*[·・:：]\s*\S.{0,30}$/

/** 「需求信息」全文弹窗：头部是封面、标题、编号与规格，正文是完整描述，可滚动、可用键盘滚动。 */
function TaskBriefDialog({
  onOpenChange,
  open,
  task,
}: {
  task: Task
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // 按行在全文里的起点做 key：行没有标识，内容也可能重复
  const lines = task.description
    .split('\n')
    .reduce<{ start: number; text: string }[]>((all, text) => {
      const last = all.at(-1)
      all.push({ start: last === undefined ? 0 : last.start + last.text.length + 1, text })
      return all
    }, [])
  return (
    <DialogRoot onOpenChange={onOpenChange} open={open}>
      <DialogSurface aria-describedby={undefined} className="max-w-2xl" returnFocus>
        <DialogHeader
          closeLabel="关闭"
          title={
            <span className="flex min-w-0 items-center gap-3">
              <TaskCover url={task.products[0]?.coverUrl ?? null} />
              <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate">{taskNameOf(task)}</span>
                  <span className="shrink-0 text-body-sm font-normal text-on-surface-muted tabular-nums">
                    #{task.number}
                  </span>
                </span>
                <span className="truncate text-label font-normal text-on-surface-muted">
                  {specLineOf(task)}
                </span>
              </span>
            </span>
          }
        />
        <DialogBody className="flex flex-col p-0">
          <div
            aria-label="需求描述全文"
            className="min-h-0 flex-1 overflow-y-auto p-6 text-body wrap-anywhere whitespace-pre-wrap text-on-surface ui-focus"
            role="region"
            // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- 能滚动的正文要能用键盘聚焦后滚动
            tabIndex={0}
          >
            {lines.map(({ start, text }) => (
              <Fragment key={start}>
                {start > 0 ? '\n' : null}
                {SEGMENT_HEADING.test(text) ? (
                  <strong className="font-semibold">{text}</strong>
                ) : (
                  text
                )}
              </Fragment>
            ))}
          </div>
        </DialogBody>
      </DialogSurface>
    </DialogRoot>
  )
}
