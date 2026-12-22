import { useId, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { maxOf } from '@/shared/api/contract-limits'
import { zPublishIn } from '@/shared/api/generated/zod.gen'
import { Icon, type IconName } from '@/shared/icons'
import { formatLocalDate, parseLocalDate } from '@/shared/lib/date-range'
import { formatLocalClock } from '@/shared/lib/date-time'
import { cn } from '@/shared/lib/utils'
import {
  usePublish,
  usePublishingChannels,
  type Publication,
  type PublishingChannel,
} from '@/shared/publications'
import { Button } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import {
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogRoot,
  DialogSurface,
} from '@/shared/ui/dialog'
import { Input, Textarea } from '@/shared/ui/field'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { MenuRadioGroup, MenuRadioItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { Switch } from '@/shared/ui/switch'
import { toast } from '@/shared/ui/toast'
import { UserAvatar } from '@/shared/ui/user-avatar'
import { taskNameOf, type Task, type TaskDelivery } from '../tasks.api'
import { PlayableDeliveryThumb } from './task-delivery-videos'
import { DateField, FIELD_BUTTON, FieldError, FieldLabel } from './task-field-controls'

const MAX_CAPTION_CHARS = maxOf(zPublishIn.shape.caption)
const MINUTE = 60_000
const MIN_LEAD = 15 * MINUTE
const TOO_SOON = `请选择至少 ${MIN_LEAD / MINUTE} 分钟后的时间`

type Timing = 'now' | 'later'
const TIMINGS = {
  now: { icon: 'send', label: '立即发布' },
  later: { icon: 'calendar', label: '定时发布' },
} as const satisfies Record<Timing, { icon: IconName; label: string }>
const isTiming = (value: string): value is Timing => value in TIMINGS

type DeliveryVideo = NonNullable<TaskDelivery['video']>

type TaskPublishDialogProps = {
  task: Task
  /** 验收通过的那一版。 */
  delivery: TaskDelivery
  video: DeliveryVideo
  /** 上次发布失败的记录，重新发布时带出上次填的内容；第一次发布为 undefined。 */
  failed: Publication | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** 把验收通过的交付视频发布到 TikTok：选账号、写文案、标 AI 生成，立即或定时发布。 */
export function TaskPublishDialog({
  delivery,
  failed,
  onOpenChange,
  open,
  task,
  video,
}: TaskPublishDialogProps) {
  const publish = usePublish()
  return (
    <DialogRoot
      onOpenChange={(next) => {
        if (!publish.isPending) onOpenChange(next)
      }}
      open={open}
    >
      <DialogSurface aria-describedby={undefined} className="max-w-md" returnFocus>
        <DialogHeader
          closeLabel="关闭"
          title={failed === undefined ? '发布到 TikTok' : '重新发布到 TikTok'}
        />
        {open ? (
          <PublishForm
            delivery={delivery}
            failed={failed}
            onClose={() => onOpenChange(false)}
            publish={publish}
            task={task}
            video={video}
          />
        ) : null}
      </DialogSurface>
    </DialogRoot>
  )
}

/** 定时发布的默认时间：当前加 1 小时，向上取整到 5 分钟，按本机时区拆成日期与时刻。 */
const defaultSchedule = (now: number) => {
  const step = 5 * MINUTE
  const at = new Date(Math.ceil((now + 60 * MINUTE) / step) * step)
  return { date: formatLocalDate(at), time: formatLocalClock(at) }
}

/** 本机时区的日期（`YYYY-MM-DD`）与时刻（`HH:MM`）合成的时间；填得不全为 null。 */
const scheduleOf = (date: string, time: string): Date | null => {
  const day = parseLocalDate(date)
  const match = /^(\d{2}):(\d{2})$/.exec(time)
  if (day === null || match === null) return null
  day.setHours(Number(match[1]), Number(match[2]), 0, 0)
  return day
}

type PublishFormProps = {
  task: Task
  delivery: TaskDelivery
  video: DeliveryVideo
  failed: Publication | undefined
  publish: ReturnType<typeof usePublish>
  onClose: () => void
}

function PublishForm({ delivery, failed, onClose, publish, task, video }: PublishFormProps) {
  const aiId = useId()
  const dateId = useId()
  const channels = usePublishingChannels(true)
  const [picked, setPicked] = useState<string | null>(null)
  const [caption, setCaption] = useState(failed?.caption ?? '')
  const [aiGenerated, setAiGenerated] = useState(
    failed?.aiGenerated ?? task.productionMethod === 'ai',
  )
  const [timing, setTiming] = useState<Timing>('now')
  // 校验「晚于当前 15 分钟」用的当前时刻：改时间和提交时更新，渲染里不直接读时钟
  const [now, setNow] = useState(() => Date.now())
  const [schedule, setSchedule] = useState(() => defaultSchedule(now))
  const [failure, setFailure] = useState<string | null>(null)

  const items = channels.data
  // 只有一个账号时直接选中；重新发布时按名称选上次的账号，对不上就照默认
  const channel =
    items?.find((item) => item.id === picked) ??
    items?.find((item) => item.name === failed?.account) ??
    (items?.length === 1 ? items[0] : undefined)
  const due = timing === 'later' ? scheduleOf(schedule.date, schedule.time) : null
  const scheduleError =
    timing === 'now'
      ? undefined
      : due === null
        ? '请选择定时发布时间'
        : due.getTime() < now + MIN_LEAD
          ? TOO_SOON
          : undefined
  const ready = channel !== undefined && scheduleError === undefined
  const name = `${taskNameOf(task)}_V${delivery.version}`

  const changeSchedule = (patch: Partial<typeof schedule>) => {
    setSchedule((current) => ({ ...current, ...patch }))
    setNow(Date.now())
  }

  return (
    <form
      className="flex min-h-0 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        const at = Date.now()
        setNow(at)
        if (!ready || publish.isPending) return
        if (due !== null && due.getTime() < at + MIN_LEAD) return
        setFailure(null)
        publish.mutate(
          {
            aiGenerated,
            caption: caption.trim(),
            channelId: channel.id,
            deliveryId: delivery.id,
            ...(due === null ? {} : { scheduledAt: due.toISOString() }),
          },
          {
            onError: (cause) => setFailure(errorMessageOf(cause, '发布失败')),
            onSuccess: () => {
              toast.success(due === null ? '已开始发布' : '已排期发布')
              onClose()
            },
          },
        )
      }}
    >
      <DialogBody className="flex flex-col gap-4">
        {failed === undefined ? null : (
          <InlineAlert
            message={failed.error === null ? '上次发布失败' : `上次发布失败：${failed.error}`}
          />
        )}
        <div aria-label="要发布的视频" className="flex min-w-0 items-start gap-4" role="group">
          <PlayableDeliveryThumb className="w-32" name={name} video={video} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <p className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-body font-semibold text-on-surface" title={name}>
                {name}
              </span>
              <span className="shrink-0 text-label text-on-surface-muted tabular-nums">
                #{task.number}
              </span>
            </p>
            {channels.isPending ? (
              <p className="text-body-sm text-on-surface-muted" role="status">
                正在读取 TikTok 账号…
              </p>
            ) : channels.isError ? (
              <InlineAlert
                action={{ label: '重试', onClick: () => void channels.refetch() }}
                message={errorMessageOf(channels.error, '读取 TikTok 账号失败')}
              />
            ) : items === undefined || items.length === 0 ? (
              <p className="text-body-sm text-on-surface-muted" role="status">
                没有可用的 TikTok 账号
              </p>
            ) : (
              <ChannelField channel={channel} channels={items} onChange={setPicked} />
            )}
          </div>
        </div>
        <div className="relative">
          <Textarea
            aria-label="文案"
            className="block min-h-28 pb-8"
            maxLength={MAX_CAPTION_CHARS}
            onChange={(event) => setCaption(event.target.value)}
            placeholder="发布文案（选填）"
            rows={4}
            value={caption}
          />
          <span className="pointer-events-none absolute right-3.5 bottom-2.5 text-caption text-on-surface-faint tabular-nums">
            {caption.length} / {MAX_CAPTION_CHARS}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <FieldLabel htmlFor={aiId}>标记为 AI 生成内容</FieldLabel>
          <Switch checked={aiGenerated} id={aiId} onCheckedChange={setAiGenerated} />
        </div>
        <div className="flex flex-col gap-2">
          <ChipGroup
            aria-label="发布时间"
            onValueChange={(value) => {
              if (!isTiming(value)) return
              setTiming(value)
              setNow(Date.now())
            }}
            type="single"
            value={timing}
            variant="segmented"
          >
            {Object.entries(TIMINGS).map(([value, { icon, label }]) => (
              <FilterChip key={value} leadingIcon={icon} value={value} variant="segmented">
                {label}
              </FilterChip>
            ))}
          </ChipGroup>
          {timing === 'later' ? (
            <>
              <label className="sr-only" htmlFor={dateId}>
                定时发布日期
              </label>
              <div className="grid grid-cols-2 gap-3">
                <DateField
                  id={dateId}
                  invalid={scheduleError !== undefined}
                  label="选择定时发布日期"
                  onChange={(date) => changeSchedule({ date })}
                  today={formatLocalDate(new Date(now))}
                  value={schedule.date}
                />
                <Input
                  aria-invalid={scheduleError !== undefined || undefined}
                  aria-label="定时发布时刻"
                  onChange={(event) => changeSchedule({ time: event.target.value })}
                  type="time"
                  value={schedule.time}
                />
              </div>
              <FieldError message={scheduleError} />
            </>
          ) : null}
        </div>
        {failure === null ? null : <InlineAlert message={failure} />}
      </DialogBody>
      <DialogFooter>
        <span />
        <span className="flex items-center gap-2">
          <Button disabled={publish.isPending} onClick={onClose} variant="outlined">
            取消
          </Button>
          <Button disabled={!ready} loading={publish.isPending} type="submit" variant="inverted">
            {timing === 'later' ? '定时发布' : failed === undefined ? '发布' : '重新发布'}
          </Button>
        </span>
      </DialogFooter>
    </form>
  )
}

type ChannelFieldProps = {
  channels: readonly PublishingChannel[]
  /** 选中的账号，还没选为 undefined。 */
  channel: PublishingChannel | undefined
  onChange: (channelId: string) => void
}

/** 发布账号：输入槽样子的按钮，点开菜单选，每项是头像加名称。 */
function ChannelField({ channel, channels, onChange }: ChannelFieldProps) {
  return (
    <MenuRoot modal={false}>
      <MenuTrigger asChild>
        <button aria-label="账号" className={FIELD_BUTTON} type="button">
          {channel === undefined ? null : (
            <UserAvatar
              avatarUrl={channel.avatarUrl ?? ''}
              className="size-6 text-caption"
              name={channel.name}
            />
          )}
          <span
            className={cn(
              'min-w-0 flex-1 truncate',
              channel === undefined && 'text-on-surface-faint',
            )}
          >
            {channel?.name ?? '选择 TikTok 账号'}
          </span>
          <Icon className="shrink-0 text-on-surface-variant" decorative name="dropdown" />
        </button>
      </MenuTrigger>
      <MenuSurface align="start" className="w-(--radix-dropdown-menu-trigger-width)">
        <MenuRadioGroup onValueChange={onChange} value={channel?.id ?? ''}>
          {channels.map((item) => (
            <MenuRadioItem key={item.id} value={item.id}>
              <span className="flex min-w-0 items-center gap-2">
                <UserAvatar
                  avatarUrl={item.avatarUrl ?? ''}
                  className="size-5 text-caption"
                  name={item.name}
                />
                <span className="truncate">{item.name}</span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSurface>
    </MenuRoot>
  )
}
