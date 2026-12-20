import { momentShortLabel } from '@/features/tasks/task-dates'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { BLOCK_SURFACE } from './card-frame'
import { shortVersion } from './task-format'
import type { Delivery } from './views'

/**
 * 正在看的这一版要显示的意见。意见属于被评审的那一版（`own`）；它之前最近一版没撤回的交付若有意见，就是这一版的
 * 修改要求（`inherited`，只引用那一版）。这一版本身已撤回时不显示继承的要求。各版按版本号升序排列。
 */
const notesOf = (deliveries: readonly Delivery[], shown: Delivery) => {
  const own = shown.feedback === null ? null : shown
  const previous =
    shown.outcome === 'withdrawn'
      ? undefined
      : deliveries
          .filter((each) => each.version < shown.version && each.outcome !== 'withdrawn')
          .at(-1)
  const inherited = previous === undefined || previous.feedback === null ? null : previous
  return { inherited, own }
}

type DeliveryNotesProps = {
  deliveries: readonly Delivery[]
  shown: Delivery
  /** 切到另一版（「来自 VN」「查看 V最新」）。 */
  onPick: (version: number) => void
  /** 请求进行中，不能换版。 */
  locked: boolean
}

/**
 * 修改意见与上一轮要求：这一版自己的意见在前，看历史版本时可回到最新一版；继承来的要求注明来自哪一版、可切过去。
 * 时间是那一版得出结论的时间，没有就不写。都没有时整块不显示。
 */
export function DeliveryNotes({ deliveries, locked, onPick, shown }: DeliveryNotesProps) {
  const { inherited, own } = notesOf(deliveries, shown)
  const latest = deliveries.at(-1)
  if (own === null && inherited === null) return null
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {own === null ? null : (
        <Note
          delivery={own}
          jump={
            latest === undefined || latest.version === shown.version
              ? null
              : { label: `查看 ${shortVersion(latest.version)}`, version: latest.version }
          }
          locked={locked}
          onPick={onPick}
          title={`对 ${shortVersion(shown.version)} 的修改意见`}
        />
      )}
      {inherited === null ? null : (
        <Note
          delivery={inherited}
          jump={{ label: `来自 ${shortVersion(inherited.version)}`, version: inherited.version }}
          locked={locked}
          onPick={onPick}
          outlined={own !== null}
          title={own === null ? `${shortVersion(shown.version)} 修改要求` : '上一轮修改要求'}
        />
      )}
    </div>
  )
}

type NoteProps = {
  title: string
  /** 意见所属的那一版。 */
  delivery: Delivery
  jump: { label: string; version: number } | null
  onPick: (version: number) => void
  locked: boolean
  /** 排在自己的意见之后的上一轮要求：描边，与前一块区分。 */
  outlined?: boolean
}

function Note({ delivery, jump, locked, onPick, outlined = false, title }: NoteProps) {
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-w-0 flex-col gap-1 rounded-md px-4 py-3',
        outlined ? 'border border-hairline' : BLOCK_SURFACE,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Icon className="shrink-0 text-on-surface-variant" decorative name="message" size="sm" />
        <h3 className="text-body-sm font-semibold">{title}</h3>
        {delivery.resolved_at === null ? null : (
          <span className="text-label text-on-surface-muted tabular-nums">
            {momentShortLabel(delivery.resolved_at)}
          </span>
        )}
        {jump === null ? null : (
          <Button
            className="ml-auto"
            disabled={locked}
            onClick={() => onPick(jump.version)}
            size="compact"
            trailingIcon="disclosure"
            variant="ghost"
          >
            {jump.label}
          </Button>
        )}
      </div>
      <p className="pl-6 wrap-anywhere whitespace-pre-wrap">{delivery.feedback}</p>
    </section>
  )
}
