import { useRef, useState } from 'react'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Input } from '@/shared/ui/field'
import { useFileDropTarget } from '@/shared/ui/file-drop'
import {
  MAX_REFERENCE_URLS,
  MAX_URL_CHARS,
  referenceLinkError,
  referenceOf,
  type ReferenceForm,
} from '../task-form'
import type { ChangeReferences } from './reference-upload'
import { PlayableDeliveryThumb } from './task-delivery-videos'
import { FieldLabel } from './task-field-controls'
import { EntrySlot, MediaField, UploadEntry } from './task-media-field'
import { FileInput, OverlayButton, REVEAL } from './task-product-wall'

type TaskReferenceFieldProps = {
  references: readonly ReferenceForm[]
  /** 「粘贴视频链接」框里的字。 */
  draft: string
  /** 点过保存后，框里那条链接的错误。 */
  draftError: string | undefined
  onDraftChange: (draft: string) => void
  onChange: ChangeReferences
  onUpload: (files: readonly File[]) => void
}

// 与交付视频封面同为 16:9
const TILE_CLASS = 'relative aspect-video w-36 shrink-0 overflow-hidden rounded-md'

/**
 * 弹窗里的「参考视频」：左边是已加的参考项（能播放的是视频小图，其余是链接小块，上传中带进度），右边是
 * 「上传视频」和「粘贴视频链接」（回车加入）。合计不超过 16 条。
 */
export function TaskReferenceField({
  draft,
  draftError,
  onChange,
  onDraftChange,
  onUpload,
  references,
}: TaskReferenceFieldProps) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [tooMany, setTooMany] = useState<string | null>(null)
  const room = MAX_REFERENCE_URLS - references.length
  const upload = (files: readonly File[]) => {
    if (files.length === 0) return
    if (files.length > room) {
      setTooMany(`最多 ${MAX_REFERENCE_URLS} 条参考视频，还可添加 ${Math.max(room, 0)} 条`)
      return
    }
    setTooMany(null)
    onUpload(files)
  }
  const drop = useFileDropTarget({ blocked: room <= 0, onDirectory: upload, onFiles: upload })
  const addLink = () => {
    const error = referenceLinkError(draft, references)
    if (error !== undefined) {
      setLinkError(error)
      return
    }
    const url = draft.trim()
    if (url === '') return
    onChange((items) => [...items, referenceOf(url)])
    onDraftChange('')
  }
  const remove = (key: string) => {
    setTooMany(null)
    onChange((items) => items.filter((item) => item.key !== key))
  }

  const shownLinkError = linkError ?? draftError
  const errors = [
    ...references.flatMap((item) =>
      item.upload?.error == null ? [] : [`${item.upload.name}：${item.upload.error}`],
    ),
    ...(tooMany === null ? [] : [tooMany]),
    ...(shownLinkError === undefined ? [] : [shownLinkError]),
  ]

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <FieldLabel>参考视频</FieldLabel>
        {references.length > 1 ? (
          <span className="text-caption text-on-surface-muted tabular-nums">
            {references.length}
          </span>
        ) : null}
      </div>
      <MediaField
        drop={drop}
        entries={
          <>
            <UploadEntry
              disabled={room <= 0}
              icon="video"
              label="上传视频"
              onClick={() => fileRef.current?.click()}
            />
            <EntrySlot>
              <Input
                aria-invalid={shownLinkError !== undefined || undefined}
                aria-label="参考视频链接"
                autoComplete="off"
                inputMode="url"
                leadingIcon="link"
                maxLength={MAX_URL_CHARS}
                onChange={(event) => {
                  setLinkError(null)
                  onDraftChange(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  addLink()
                }}
                placeholder="粘贴视频链接"
                spellCheck={false}
                value={draft}
                wrapperClassName="w-full"
              />
            </EntrySlot>
          </>
        }
        errors={errors}
        label="参考视频"
        tiles={references.map((item, index) => (
          <li className={cn(TILE_CLASS, 'group')} key={item.key}>
            <ReferenceTile item={item} name={`参考视频 ${index + 1}`} />
            <div className={cn('absolute top-1 right-1', REVEAL)}>
              <OverlayButton
                icon="close"
                label={`移除参考视频 ${index + 1}`}
                onClick={() => remove(item.key)}
              />
            </div>
          </li>
        ))}
      />
      <FileInput accept={MEDIA_VIDEO_ACCEPT} fileRef={fileRef} label="参考视频" onFiles={upload} />
    </section>
  )
}

/** 一条参考项的小块：能播放的是视频封面，上传中是进度，上传失败是失败图标，其余是链接。 */
function ReferenceTile({ item, name }: { item: ReferenceForm; name: string }) {
  if (item.upload !== null) {
    const percent = Math.round(item.upload.progress * 100)
    return item.upload.error === null ? (
      <div
        aria-label={`${item.upload.name} 上传进度`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="grid size-full place-items-center content-center gap-1 bg-surface-container-high text-caption text-on-surface-muted tabular-nums"
        role="progressbar"
        title={item.upload.name}
      >
        <Icon className="animate-spin" decorative name="loading" size="sm" />
        {percent}%
      </div>
    ) : (
      <div
        className="grid size-full place-items-center bg-surface-container-high text-error"
        title={item.upload.name}
      >
        <Icon label={`${item.upload.name} 上传失败`} name="failed" size="sm" />
      </div>
    )
  }
  if (item.playable) {
    return (
      <PlayableDeliveryThumb
        className="size-full"
        name={name}
        video={{ durationMs: item.durationMs, url: item.url }}
      />
    )
  }
  return (
    <a
      className="flex size-full flex-col justify-center gap-1 bg-surface-container-high px-2.5 text-on-surface-variant ui-focus ui-focus-inline"
      href={item.url}
      rel="noreferrer"
      target="_blank"
      title={item.url}
    >
      <Icon decorative name="link" size="sm" />
      <span className="line-clamp-2 text-caption break-all">
        {item.url.replace(/^https?:\/\//, '')}
      </span>
    </a>
  )
}
