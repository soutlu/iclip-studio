import type { CSSProperties } from 'react'
import { Icon } from '@/shared/icons'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { PlayMark } from '@/shared/ui/play-mark'
import { PORTRAIT_RATIO, useMediaRatios } from '../media-ratios'
import { MAX_REFERENCE_URLS, referenceOf, type ReferenceForm } from '../task-form'
import type { ChangeReferences } from './change-references'
import { OverlayButton, REVEAL } from './overlay-button'
import { ReferencePopup } from './reference-popup'
import { referenceSiteOf } from './reference-site'

const POSTER_WIDTH = 320

type EditorReferencesProps = {
  references: readonly ReferenceForm[]
  onChange: ChangeReferences
  /** 放大播放一条能播放的；不给时只显示画面。 */
  onPlay?: ((reference: ReferenceForm, name: string) => void) | undefined
  /** 打开选文件框；不能上传的地方不给。 */
  onUpload?: (() => void) | undefined
}

/** 描述框底部的一排参考视频，等高、按原比例，末尾一格添加。 */
export function EditorReferences({
  onChange,
  onPlay,
  onUpload,
  references,
}: EditorReferencesProps) {
  const ratios = useMediaRatios()
  return (
    <ul aria-label="参考视频" className="task-editor-references">
      {references.map((item, index) => {
        const name = `参考视频 ${index + 1}`
        const poster = item.playable ? videoSnapshotUrl(item.url, POSTER_WIDTH) : undefined
        const face =
          poster === undefined ? (
            <Icon className="text-on-surface-muted" decorative name="video" size="sm" />
          ) : (
            <img
              alt=""
              className="absolute inset-0 size-full object-cover"
              onLoad={(event) => ratios.measure(poster, event.currentTarget)}
              src={poster}
            />
          )
        return (
          <li
            className="group task-editor-reference"
            key={item.key}
            style={
              item.playable
                ? ({ '--ratio': ratios.ratioOf(poster, PORTRAIT_RATIO) } as CSSProperties)
                : undefined
            }
          >
            {!item.playable ? (
              <PendingReference item={item} name={name} />
            ) : onPlay === undefined ? (
              <span className="task-editor-reference-face">{face}</span>
            ) : (
              <button
                aria-label={`播放${name}`}
                className="task-editor-reference-face cursor-pointer ui-focus"
                onClick={() => onPlay(item, name)}
                type="button"
              >
                {face}
                <PlayMark className="size-6" />
              </button>
            )}
            <span className={`absolute top-1 right-1 ${REVEAL}`}>
              <OverlayButton
                icon="close"
                label={`移除${name}`}
                onClick={() => onChange((items) => items.filter((each) => each.key !== item.key))}
              />
            </span>
          </li>
        )
      })}
      {references.length >= MAX_REFERENCE_URLS ? null : (
        <li className="task-editor-reference">
          <ReferencePopup
            onAdd={(url) => onChange((items) => [...items, referenceOf(url)])}
            onUpload={onUpload}
            references={references}
          >
            <button
              aria-label="添加参考视频"
              className="task-editor-reference-add ui-state ui-focus"
              type="button"
            >
              <Icon decorative name="add" size="md" />
              <span className="text-label">参考视频</span>
            </button>
          </ReferencePopup>
        </li>
      )}
    </ul>
  )
}

/** 没有画面的一条：正在上传、上传失败，或只有链接（含转存失败）。 */
function PendingReference({ item, name }: { item: ReferenceForm; name: string }) {
  const { failure, source, upload } = item
  if (upload !== null && upload.error === null) {
    const percent = Math.round(upload.progress * 100)
    return (
      <span
        aria-label={`${upload.name} 上传进度`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="task-editor-reference-face text-label text-on-surface-variant tabular-nums"
        role="progressbar"
        title={upload.name}
      >
        <Icon className="animate-spin" decorative name="loading" size="sm" />
        {percent}%
      </span>
    )
  }
  const site = referenceSiteOf(source)
  const problem = upload?.error ?? failure
  return (
    <span
      aria-label={`${name}：${problem ?? (source === '' ? '' : site.name)}`}
      className="task-editor-reference-face px-2 text-label text-on-surface-variant"
      role="group"
      title={[problem, upload?.name ?? source].filter((part) => part != null).join('\n')}
    >
      <Icon decorative name={upload === null ? site.icon : 'video'} size="sm" />
      {problem === null ? (
        <span className="max-w-full truncate">{site.name}</span>
      ) : (
        <span className="line-clamp-2 text-center break-all text-error">{problem}</span>
      )}
    </span>
  )
}
