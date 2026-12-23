import { useState, type ReactNode } from 'react'
import {
  MODELS_PENDING_TEXT,
  UNASSIGNED_MODELS_TEXT,
  useVideoModels,
  videoModelsStatusOf,
} from '@/shared/api/video-models'
import { Icon } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { cn } from '@/shared/lib/utils'
import { orderVideoModels, videoModelShortName } from '@/shared/lib/video-model-support'
import { Button } from '@/shared/ui/button'
import { useElapsed } from '@/shared/ui/media-preview'
import { MenuRadioGroup, MenuRadioItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { testOutcomeOf, testResolutionOf, type TestVideo } from '../references.api'
import { CardHead } from './library-card-head'

const THUMB_WIDTH = 96

type TestVideoSectionProps = {
  /** 最新一次试生成；还没有试生成过时不给。 */
  testVideo: TestVideo | undefined
  /** 标题行右侧的操作，用 `TestVideoControls`；只读时不给。 */
  controls?: ReactNode
}

/** 试生成区：标题行选模型与「生成」，下面是最新一次的结果。 */
export function TestVideoSection({ controls, testVideo }: TestVideoSectionProps) {
  return (
    <div className="grid gap-2">
      <CardHead title="试生成">{controls}</CardHead>
      {testVideo === undefined ? null : <LatestTest testVideo={testVideo} />}
    </div>
  )
}

function LatestTest({ testVideo }: { testVideo: TestVideo }) {
  const outcome = testOutcomeOf(testVideo)
  const cover = outcome.kind === 'ready' ? videoSnapshotUrl(outcome.url, THUMB_WIDTH) : undefined
  return (
    <div className="flex min-w-0 items-center gap-2" title={testVideo.model}>
      <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-sm bg-surface-container text-on-surface-faint">
        {outcome.kind === 'running' ? (
          <Icon className="animate-spin" decorative name="spinner" size="md" />
        ) : outcome.kind === 'failed' ? (
          <Icon className="text-error" decorative name="alert" size="md" />
        ) : cover === undefined ? (
          <Icon decorative name="video" size="md" />
        ) : (
          <img alt="" className="size-full object-cover" src={cover} />
        )}
      </span>
      <div className="min-w-0">
        <p className="truncate text-ui font-medium">{videoModelShortName(testVideo.model)}</p>
        <p className="text-body-sm whitespace-nowrap text-on-surface-faint">
          {outcome.kind === 'running' ? (
            <Elapsed since={testVideo.createdAt} />
          ) : outcome.kind === 'failed' ? (
            <span className="text-error">失败</span>
          ) : (
            formatRelativeTime(testVideo.createdAt)
          )}
        </p>
      </div>
    </div>
  )
}

function Elapsed({ since }: { since: string }) {
  return <span className="tabular-nums">{useElapsed(since)}</span>
}

const START_HINT = '仅用拆解文字生成一条视频，与原片对照可检查拆解是否完整'

type TestVideoControlsProps = {
  /** 选过的模型；没选过，或所在组不能用它时用组的默认模型。 */
  wantedModel: string | null
  onModelChange: (model: string) => void
  /** 拆解完成了没有。 */
  ready: boolean
  /** 原片的比例量出来了没有。 */
  measured: boolean
  /** 正在提交，或已有一次在跑。 */
  running: boolean
  onStart: (model: string) => void
}

export function TestVideoControls({
  measured,
  onModelChange,
  onStart,
  ready,
  running,
  wantedModel,
}: TestVideoControlsProps) {
  const models = useVideoModels()
  const status = videoModelsStatusOf(models)
  const items = models.data?.items ?? []
  const model =
    wantedModel !== null && items.includes(wantedModel)
      ? wantedModel
      : (models.data?.default ?? undefined)
  const blockedReason = running
    ? '试生成进行中，完成后可再次生成'
    : !ready
      ? '拆解尚未完成，无法试生成'
      : status === 'unassigned'
        ? UNASSIGNED_MODELS_TEXT
        : status === 'ready'
          ? undefined
          : MODELS_PENDING_TEXT[status]

  return (
    <>
      <ModelMenu
        detailOf={(item) => {
          const maxSeconds = models.data?.clipModels.find((clip) => clip.id === item)?.image
            .maxSeconds
          const resolution = `按 ${testResolutionOf(item)} 生成`
          return maxSeconds === undefined ? resolution : `最长 ${maxSeconds} 秒 · ${resolution}`
        }}
        items={orderVideoModels(items)}
        onChange={onModelChange}
        pendingText={status === 'ready' ? undefined : MODELS_PENDING_TEXT[status]}
        value={model}
      />
      <StartButton
        blocked={blockedReason !== undefined || !measured || model === undefined}
        hint={blockedReason ?? START_HINT}
        onStart={() => {
          if (model !== undefined) onStart(model)
        }}
        running={running}
      />
    </>
  )
}

const SIZED_TEXT_CLASS = 'col-start-1 row-start-1'

function ModelMenu({
  detailOf,
  items,
  onChange,
  pendingText,
  value,
}: {
  detailOf: (model: string) => string
  items: readonly string[]
  onChange: (model: string) => void
  /** 模型还不能选时键上的文字；能选时不给。 */
  pendingText: string | undefined
  value: string | undefined
}) {
  const text = pendingText ?? (value === undefined ? '' : videoModelShortName(value))
  return (
    <MenuRoot>
      <MenuTrigger asChild disabled={pendingText !== undefined}>
        <Button
          aria-label={`视频模型：${text}`}
          className="text-on-surface-variant"
          size="compact"
          trailingIcon="expand"
          variant="ghost"
        >
          {/* 所有短名叠在同一格里撑出键宽，换模型时旁边的「生成」不挪位 */}
          <span className="grid justify-items-end">
            <span className={SIZED_TEXT_CLASS}>{text}</span>
            {items.map((item) => (
              <span aria-hidden className={cn(SIZED_TEXT_CLASS, 'invisible')} key={item}>
                {videoModelShortName(item)}
              </span>
            ))}
          </span>
        </Button>
      </MenuTrigger>
      <MenuSurface
        align="start"
        aria-label="视频模型"
        aria-labelledby={undefined}
        collisionPadding={16}
      >
        <MenuRadioGroup onValueChange={onChange} value={value ?? ''}>
          {items.map((item) => (
            <MenuRadioItem
              className="gap-3"
              key={item}
              textValue={videoModelShortName(item)}
              title={item}
              value={item}
            >
              <span className="grid min-w-0 flex-1 gap-1 text-body-sm">
                <span className="font-semibold">{videoModelShortName(item)}</span>
                <span className="text-on-surface-variant">{detailOf(item)}</span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSurface>
    </MenuRoot>
  )
}

function StartButton({
  blocked,
  hint,
  onStart,
  running,
}: {
  blocked: boolean
  hint: string
  onStart: () => void
  running: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <TooltipRoot onOpenChange={setOpen} open={open}>
      <TooltipTrigger
        asChild
        onClick={(event) => {
          if (!blocked) return
          event.preventDefault()
          setOpen(true)
        }}
      >
        <Button
          aria-disabled={blocked ? true : undefined}
          onClick={() => {
            if (!blocked) onStart()
          }}
          size="compact"
          variant="tonal"
        >
          <Icon
            className={cn(running && 'animate-spin')}
            decorative
            name={running ? 'spinner' : 'video'}
            size="xs"
          />
          生成
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{hint}</TooltipContent>
    </TooltipRoot>
  )
}
