import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { Tag } from '@/shared/ui/tag'
import { DELIVERY_TYPE_LABELS, PRODUCTION_METHOD_LABELS } from '../task-labels'
import type { Task } from '../tasks.api'
import { TaskInfoProducts } from './task-info-products'
import type { ProductImageEditing } from './use-product-image-drafts'

/** 「需求信息」页签：描述与规格、各款商品与产品图、参考链接。`editing` 给了就能改产品图（先只存在前端）。 */
export function TaskInfo({ editing, task }: { editing: ProductImageEditing | null; task: Task }) {
  const specs = [
    DELIVERY_TYPE_LABELS[task.deliveryType],
    task.country,
    task.platform,
    task.durationSeconds === null ? null : `${task.durationSeconds} 秒`,
    PRODUCTION_METHOD_LABELS[task.productionMethod],
  ].filter((spec) => spec !== null && spec !== '')

  return (
    <div className="flex flex-col gap-8 pt-6">
      <Section title="需求描述">
        <p className="text-body whitespace-pre-wrap text-on-surface">
          {task.description.trim() === '' ? '暂未填写' : task.description}
        </p>
        <ul aria-label="规格" className="mt-3 flex flex-wrap gap-2">
          {specs.map((spec) => (
            <li key={spec}>
              <Tag>{spec}</Tag>
            </li>
          ))}
        </ul>
      </Section>

      <Section count={task.products.length} title="需求商品">
        <TaskInfoProducts editing={editing} task={task} />
      </Section>

      {task.referenceUrls.length > 0 ? (
        <Section title="参考链接">
          <ul className="flex flex-col gap-2">
            {task.referenceUrls.map((url) => (
              <li className="min-w-0" key={url}>
                <a
                  className="inline-flex max-w-full items-center gap-2 rounded-xs text-body text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface"
                  href={url}
                  rel="noreferrer"
                  target="_blank"
                >
                  <Icon
                    className="shrink-0 text-on-surface-variant"
                    decorative
                    name="link"
                    size="sm"
                  />
                  <span className="truncate">{url}</span>
                </a>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  )
}

function Section({
  children,
  count,
  title,
}: {
  children: ReactNode
  count?: number
  title: string
}) {
  return (
    <section aria-label={title}>
      <h3 className="mb-3 flex items-baseline gap-2 text-body font-semibold text-on-surface">
        {title}
        {count === undefined ? null : (
          <span className="text-label font-normal text-on-surface-muted tabular-nums">{count}</span>
        )}
      </h3>
      {children}
    </section>
  )
}
