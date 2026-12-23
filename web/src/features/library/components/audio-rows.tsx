import { useRef, useState, type ReactNode } from 'react'
import { useMediaDownload } from '@/shared/api/media-download'
import type { ReferenceAudio } from '@/shared/api/reference-audios'
import { formatDuration } from '@/shared/lib/duration'
import { fileNameOfUrl } from '@/shared/lib/media-url'
import {
  AUDIO_FILTER_LABELS,
  AudioCover,
  AuditionBuffering,
  bpmText,
  localeLabel,
  scenariosText,
  sfxCategoryText,
  voiceToneText,
  type Audition,
} from '@/shared/ui/audition'
import { IconButton } from '@/shared/ui/button'
import { MenuItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { RowClock, RowWaveform } from './audio-row-progress'
import './audio-rows.css'

/** 每行能做的：试听（同一时间只放一条）、从波形上的某处开始试听、改、移除。 */
export type AudioRowActions = {
  audition: Audition
  onToggle: (audio: ReferenceAudio) => void
  onPlayFrom: (audio: ReferenceAudio, ratio: number) => void
  onEdit: (audio: ReferenceAudio) => void
  onRemove: (audio: ReferenceAudio) => void
}

type AudioRowsProps = {
  items: readonly ReferenceAudio[]
  actions: AudioRowActions
  label: string
}

/** 一列音频；音色、配乐、音效共用一套列，几类排在一起时波形上下对齐。 */
export function AudioRows({ items, actions, label }: AudioRowsProps) {
  return (
    <ul aria-label={label} className="audio-rows">
      {items.map((audio) => (
        <AudioRow actions={actions} audio={audio} key={audio.id} />
      ))}
    </ul>
  )
}

function AudioRow({ audio, actions }: { audio: ReferenceAudio; actions: AudioRowActions }) {
  const { audition } = actions
  const [expanded, setExpanded] = useState(false)
  const current = audition.current === audio.id
  const state = audition.playing === audio.id ? 'playing' : current ? 'paused' : 'idle'
  return (
    <li className="audio-row" data-current={current || undefined}>
      <div className="audio-row-main audition-cover-host" data-kind={audio.audioKind}>
        <AudioCover
          id={audio.id}
          onToggle={() => actions.onToggle(audio)}
          state={state}
          title={audio.title}
          traits={audio}
        >
          {current ? <AuditionBuffering audition={audition} /> : null}
        </AudioCover>
        <div className="min-w-0">
          <p className="truncate text-body font-medium text-on-surface" title={audio.title}>
            {audio.title}
          </p>
          {audio.description === null ? null : (
            <p className="truncate text-label text-on-surface-faint" title={audio.description}>
              {audio.description}
            </p>
          )}
        </div>
        <div className="audio-row-wave" title="点击从这里试听">
          <RowWaveform
            audio={audio}
            audition={audition}
            current={current}
            onPick={(ratio) => actions.onPlayFrom(audio, ratio)}
          />
        </div>
        <Traits audio={audio} />
        <div className="audio-row-actions" data-shown={current || expanded || undefined}>
          {audio.audioKind === 'voice' ? (
            <IconButton
              aria-expanded={expanded}
              className={expanded ? 'bg-state-active text-on-surface' : undefined}
              label={`台词：${audio.title}`}
              name="captions"
              onClick={() => setExpanded((open) => !open)}
              size="sm"
            />
          ) : null}
          <DownloadButton audio={audio} />
          {audio.canEdit ? <MoreMenu actions={actions} audio={audio} /> : null}
        </div>
        <span className="audio-row-time">
          {current ? (
            <RowClock audio={audio} audition={audition} />
          ) : (
            formatDuration(audio.durationMs / 1000)
          )}
        </span>
      </div>
      {expanded ? <Transcript audio={audio} /> : null}
    </li>
  )
}

/** 三列属性，没填的留空；`minor` 的几列在窄处先收起。 */
function Traits({ audio }: { audio: ReferenceAudio }) {
  switch (audio.audioKind) {
    case 'voice':
      return (
        <>
          <Trait minor>{localeLabel(audio.locale)}</Trait>
          <Trait minor>{voiceToneText(audio)}</Trait>
          <Trait>{scenariosText(audio)}</Trait>
        </>
      )
    case 'bgm':
      return (
        <>
          <Trait minor>
            {audio.genre === null ? null : AUDIO_FILTER_LABELS.genre.values[audio.genre]}
          </Trait>
          <Trait>{audio.mood === null ? null : AUDIO_FILTER_LABELS.mood.values[audio.mood]}</Trait>
          <Trait minor>{bpmText(audio)}</Trait>
        </>
      )
    case 'sfx':
      return <Trait>{sfxCategoryText(audio)}</Trait>
  }
}

function Trait({ children, minor = false }: { children: ReactNode; minor?: boolean }) {
  return (
    <span className="audio-row-trait" data-minor={minor || undefined}>
      {children}
    </span>
  )
}

function DownloadButton({ audio }: { audio: ReferenceAudio }) {
  const { download, downloading } = useMediaDownload()
  const extension = /\.\w+$/.exec(fileNameOfUrl(audio.url))?.[0] ?? ''
  return (
    <IconButton
      aria-busy={downloading}
      className={downloading ? '[&>svg]:animate-spin' : undefined}
      disabled={downloading}
      label={downloading ? `正在准备下载：${audio.title}` : `下载：${audio.title}`}
      name={downloading ? 'loading' : 'download'}
      onClick={() => void download(audio.url, audio.title, `${audio.title}${extension}`)}
      size="sm"
    />
  )
}

function MoreMenu({ audio, actions }: { audio: ReferenceAudio; actions: AudioRowActions }) {
  // 等菜单收起再开弹窗：弹窗关上后焦点才会回到这个按钮
  const afterCloseRef = useRef<(() => void) | null>(null)
  const later = (action: () => void) => {
    afterCloseRef.current = action
  }
  return (
    <MenuRoot>
      <MenuTrigger asChild>
        <IconButton label={`更多操作：${audio.title}`} name="more" size="sm" />
      </MenuTrigger>
      <MenuSurface
        align="end"
        onCloseAutoFocus={() => {
          afterCloseRef.current?.()
          afterCloseRef.current = null
        }}
      >
        <MenuItem icon="edit" onSelect={() => later(() => actions.onEdit(audio))}>
          修改
        </MenuItem>
        <MenuItem destructive icon="delete" onSelect={() => later(() => actions.onRemove(audio))}>
          移除
        </MenuItem>
      </MenuSurface>
    </MenuRoot>
  )
}

/** 音色展开后的参考台词和上传人。 */
function Transcript({ audio }: { audio: ReferenceAudio }) {
  return (
    <div className="audio-row-transcript">
      {audio.transcript === null ? (
        <p className="text-on-surface-faint">暂无参考台词</p>
      ) : (
        <p className="break-words whitespace-pre-wrap text-on-surface">{audio.transcript}</p>
      )}
      {audio.userName === null ? null : (
        <p className="mt-1 text-label text-on-surface-faint">上传人 {audio.userName}</p>
      )}
    </div>
  )
}
