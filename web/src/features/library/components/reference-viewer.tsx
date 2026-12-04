import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ApiError, errorMessageOf } from '@/shared/api/client'
import { useMediaDownload } from '@/shared/api/media-download'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { Button, IconButton } from '@/shared/ui/button'
import { DialogTitle } from '@/shared/ui/dialog'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { toast } from '@/shared/ui/toast'
import { VideoPlayer } from '@/shared/ui/video-player'
import { PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import { aiDimensionNamesOf, hasAiTags, tagNamesOf, type TagIndex } from '../library-tags'
import {
  isBreakdownBusy,
  isTaggingBusy,
  nearestTestAspectRatio,
  useReference,
  useRemoveReference,
  useReplaceReferenceTags,
  useRerunReference,
  useRetagReference,
  useStartTestVideo,
  useUpdateReference,
  type ReferenceDetail,
  type ReferenceItem,
} from '../references.api'
import { AuthorAvatar } from './author-avatar'
import { InlineConfirm } from './inline-confirm'
import { useCloseConfirms, useInlineConfirm } from './inline-confirm-scope'
import { DETAIL_CARD_CLASS } from './library-card-head'
import { TagSection } from './library-tag-section'
import { LibraryViewerFrame } from './library-viewer-frame'
import { ViewerCloseButton, ViewerPending, ViewerStage } from './library-viewer-stage'
import { BreakdownCard } from './reference-breakdown-card'
import { CompareOverlay, TestVideoCell } from './test-video-slot'

const CONFLICT_MESSAGE = '该拆解已被修改，刷新将丢弃本次修改'

const REMOVE_MESSAGE = '移除后该视频不再出现在资料库中，AI 导演仍可使用它的拆解'

const REFERENCE_AI_HINT = '由 AI 自动打标，重新拆解或重新打标时会重写该项标签'

/** `IconButton` 没有描边款，照 `Button` 的 outlined 补上描边与文字色。 */
const OUTLINED_ICON_CLASS = 'border border-hairline text-on-surface'

const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409

type Mode = 'view' | 'edit'

type ReferenceViewerProps = {
  referenceId: string
  listed: ReferenceItem | undefined
  tags: TagIndex
  onClose: () => void
  onAuthor: (userName: string) => void
  onRestoreFocus: () => boolean
}

export function ReferenceViewer({
  referenceId,
  listed,
  tags,
  onClose,
  onAuthor,
  onRestoreFocus,
}: ReferenceViewerProps) {
  const detail = useReference(referenceId)
  const [mode, setMode] = useState<Mode>('view')
  const reference: ReferenceItem | undefined = detail.data ?? listed

  return (
    <LibraryViewerFrame
      onClose={onClose}
      onEscapeKeyDown={(event) => {
        if (mode === 'view') return
        event.preventDefault()
        setMode('view')
      }}
      onRestoreFocus={onRestoreFocus}
    >
      {reference === undefined ? (
        <ViewerPending
          title="参考视频详情"
          error={detail.isError ? errorMessageOf(detail.error, '读取该参考视频失败') : null}
          onClose={onClose}
          onRetry={() => void detail.refetch()}
        />
      ) : (
        <ViewerBody
          detail={detail.data}
          mode={mode}
          onAuthor={onAuthor}
          onClose={onClose}
          onModeChange={setMode}
          onRefresh={() => void detail.refetch()}
          reference={reference}
          tags={tags}
        />
      )}
    </LibraryViewerFrame>
  )
}

type ViewerBodyProps = {
  reference: ReferenceItem
  detail: ReferenceDetail | undefined
  tags: TagIndex
  mode: Mode
  onModeChange: (mode: Mode) => void
  onRefresh: () => void
  onClose: () => void
  onAuthor: (userName: string) => void
}

type Preview = { media: LightboxMedia; player: 'original' | 'test' }

function ViewerBody({
  reference,
  detail,
  tags,
  mode,
  onModeChange,
  onRefresh,
  onClose,
  onAuthor,
}: ViewerBodyProps) {
  const navigate = useNavigate()
  const playerRef = useRef<HTMLVideoElement>(null)
  const testPlayerRef = useRef<HTMLVideoElement>(null)
  const [measuredRatio, setMeasuredRatio] = useState<number | null>(null)
  const ratio = measuredRatio ?? PLACEHOLDER_VIDEO_RATIO
  const [preview, setPreview] = useState<Preview | null>(null)
  const [draft, setDraft] = useState('')
  const [conflict, setConflict] = useState(false)
  const [rerunHover, setRerunHover] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const editTriggerRef = useRef<HTMLButtonElement>(null)
  const footerRef = useRef<HTMLElement>(null)
  const previousModeRef = useRef(mode)
  useEffect(() => {
    if (previousModeRef.current === mode) return
    previousModeRef.current = mode
    if (mode === 'edit') editorRef.current?.focus()
    else editTriggerRef.current?.focus()
  }, [mode])
  useEffect(() => {
    if (conflict)
      footerRef.current?.querySelector<HTMLButtonElement>('button:last-of-type')?.focus()
    else if (previousModeRef.current === 'edit') editorRef.current?.focus()
  }, [conflict])
  const closeConfirms = useCloseConfirms()
  const rerunTriggerRef = useRef<HTMLButtonElement>(null)
  const rerunConfirm = useInlineConfirm('rerun', rerunTriggerRef)
  const removeTriggerRef = useRef<HTMLButtonElement>(null)
  const removeConfirm = useInlineConfirm('remove', removeTriggerRef)
  const update = useUpdateReference(reference.id)
  const replaceTags = useReplaceReferenceTags(reference.id)
  const rerun = useRerunReference(reference.id)
  const retag = useRetagReference(reference.id)
  const remove = useRemoveReference(reference.id)
  const startTest = useStartTestVideo(reference.id)
  const { downloading, download } = useMediaDownload()

  const editing = mode === 'edit'
  const busy = isBreakdownBusy(reference.breakdownStatus)
  const tagging = isTaggingBusy(reference.tagStatus)
  const document = detail?.document ?? null
  const tagNames = tagNamesOf(tags, reference.tagIds)
  const title = tagNames.length === 0 ? '参考视频' : tagNames.join(' · ')
  const author = reference.userName
  const canRetag =
    reference.canEdit && detail !== undefined && document !== null && !busy && !tagging && !editing

  const startEdit = () => {
    if (document === null) return
    closeConfirms()
    setDraft(document)
    setConflict(false)
    onModeChange('edit')
  }

  const saveDocument = () => {
    if (detail === undefined) return
    update.mutate(
      { document: draft, version: detail.version },
      {
        onError: (error) => {
          if (isConflict(error)) setConflict(true)
          else toast.error(errorMessageOf(error, '保存失败'))
        },
        onSuccess: () => {
          toast.success('已保存')
          onModeChange('view')
        },
      },
    )
  }

  const submitRerun = () =>
    rerun.mutateAsync().catch((error: unknown) => {
      if (isConflict(error)) {
        toast.error('该视频正在拆解，无法重新拆解；请在拆解完成后重试')
        onRefresh()
      } else toast.error(errorMessageOf(error, '重新拆解提交失败'))
    })

  const submitRetag = () =>
    retag.mutateAsync().catch((error: unknown) => {
      if (isConflict(error)) {
        toast.error('该视频正在拆解或打标，无法重新打标；请在完成后重试')
        onRefresh()
      } else toast.error(errorMessageOf(error, '重新打标提交失败'))
    })

  const submitRemove = () =>
    remove.mutateAsync().then(
      () => {
        toast.success('已从资料库移除')
        onClose()
      },
      (error: unknown) => toast.error(errorMessageOf(error, '移除失败')),
    )

  const testReady = detail !== undefined && document !== null && !busy
  const submitTest = () => {
    if (measuredRatio === null || !testReady) return
    startTest.mutate(nearestTestAspectRatio(measuredRatio), {
      onError: (error) => {
        toast.error(errorMessageOf(error, '试生成失败'))
        if (isConflict(error)) onRefresh()
      },
    })
  }

  const poster = videoSnapshotUrl(reference.videoUrl, 720)
  const downloadVideo = () => void download(reference.videoUrl, '参考视频')
  const highlightRerun = rerunConfirm.open || rerunHover

  return (
    <>
      <ViewerStage label="播放" onClose={onClose}>
        <div className="relative min-h-0 flex-1 max-md:flex-none">
          <div className="[container-type:size] absolute inset-3 grid place-items-center max-md:[container-type:inline-size] max-md:static max-md:px-3 max-md:pt-16 max-md:pb-2 md:inset-6">
            <div
              className="reference-compare"
              data-orient={ratio > 1 ? 'landscape' : 'portrait'}
              style={{ '--reference-ratio': ratio } as CSSProperties}
            >
              <div className="reference-compare-cell">
                <VideoPlayer
                  autoPlay
                  className="absolute inset-0 bg-surface-container-low"
                  label="原片"
                  loop
                  onExpand={(at) =>
                    setPreview({
                      media: {
                        kind: 'video',
                        name: title,
                        poster,
                        startAt: at,
                        url: reference.videoUrl,
                      },
                      player: 'original',
                    })
                  }
                  onLoadedMetadata={(event) => {
                    const { videoWidth, videoHeight } = event.currentTarget
                    if (videoWidth > 0 && videoHeight > 0)
                      setMeasuredRatio(videoWidth / videoHeight)
                  }}
                  poster={poster}
                  ref={playerRef}
                  src={reference.videoUrl}
                />
                <CompareOverlay label="原片" />
              </div>
              <TestVideoCell
                canEdit={reference.canEdit}
                measured={measuredRatio !== null}
                onExpand={(url, at) =>
                  setPreview({
                    media: { kind: 'video', name: '试生成', startAt: at, url },
                    player: 'test',
                  })
                }
                onStart={submitTest}
                playerRef={testPlayerRef}
                poster={poster}
                ready={testReady}
                starting={startTest.isPending}
                testVideo={detail?.testVideo}
              />
            </div>
          </div>
        </div>
      </ViewerStage>

      <section
        aria-label="参考视频信息"
        className="flex min-h-0 w-full flex-col bg-surface max-md:flex-none md:w-95 md:shrink-0 md:border-l md:border-hairline lg:w-130"
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-3">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          {author === null ? null : (
            <button
              className="inline-flex min-w-0 ui-state cursor-pointer items-center gap-2.5 rounded-full py-1 pr-3 pl-1 text-left ui-focus"
              onClick={() => onAuthor(author)}
              title={`仅显示 ${author} 的参考视频`}
              type="button"
            >
              <AuthorAvatar className="size-8 text-label" name={author} />
              <span className="min-w-0">
                <span className="block truncate text-body font-semibold">{author}</span>
                <span className="block text-caption text-on-surface-faint">
                  {formatRelativeTime(reference.createdAt)}
                </span>
              </span>
            </button>
          )}
          <ViewerCloseButton onClose={onClose} />
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4 md:overflow-y-auto">
          <section aria-label="标签" className={`${DETAIL_CARD_CLASS} shrink-0 p-4`}>
            <TagSection
              aiHint={REFERENCE_AI_HINT}
              breakdownPending={busy}
              canRetag={canRetag}
              editable={reference.canEdit && !editing}
              highlightAi={highlightRerun}
              index={tags}
              library="references"
              onRetag={submitRetag}
              onSaveConflict={onRefresh}
              retagPending={retag.isPending}
              save={(tagIds) => replaceTags.mutateAsync(tagIds)}
              tagError={reference.tagError}
              tagStatus={reference.tagStatus}
              value={reference.tagIds}
            />
          </section>
          <BreakdownCard
            aiNames={aiDimensionNamesOf(tags)}
            confirm={rerunConfirm}
            detail={detail}
            draft={draft}
            editTriggerRef={editTriggerRef}
            editing={editing}
            editorRef={editorRef}
            highlighted={highlightRerun}
            onDraftChange={setDraft}
            onEdit={startEdit}
            onRerun={submitRerun}
            onRerunHover={setRerunHover}
            reference={reference}
            rerunTriggerRef={rerunTriggerRef}
            rerunPending={rerun.isPending}
            retryOverwrites={document !== null || hasAiTags(tags, reference.tagIds)}
            saving={update.isPending}
          />
        </div>

        <footer
          className="flex shrink-0 items-center gap-2 border-t border-hairline bg-surface px-4 py-3 max-md:sticky max-md:bottom-0 max-md:pb-[calc(12px+env(safe-area-inset-bottom))]"
          ref={footerRef}
        >
          {editing && conflict ? (
            <>
              <span
                className="min-w-0 flex-1 text-body-sm text-balance text-on-surface"
                role="alert"
              >
                {CONFLICT_MESSAGE}
              </span>
              <Button className="shrink-0" onClick={() => setConflict(false)} variant="outlined">
                取消
              </Button>
              <Button
                className="shrink-0"
                onClick={() => {
                  setConflict(false)
                  onRefresh()
                  onModeChange('view')
                }}
                variant="inverted"
              >
                刷新
              </Button>
            </>
          ) : editing ? (
            <>
              <span className="min-w-0 flex-1 text-body-sm text-balance text-on-surface-faint">
                只改文字，不会重新拆解
              </span>
              <Button className="shrink-0" onClick={() => onModeChange('view')} variant="outlined">
                取消
              </Button>
              <Button
                className="shrink-0"
                disabled={draft.trim() === '' || draft === document}
                loading={update.isPending}
                onClick={saveDocument}
                variant="inverted"
              >
                保存
              </Button>
            </>
          ) : removeConfirm.open ? (
            <InlineConfirm
              action="移除"
              className="flex-1"
              label={REMOVE_MESSAGE}
              message={REMOVE_MESSAGE}
              onCancel={removeConfirm.cancel}
              onConfirm={() => removeConfirm.settle(submitRemove)}
              pending={remove.isPending}
              size="regular"
            />
          ) : (
            <>
              <Button
                className="min-w-0 flex-1"
                leadingIcon="edit-image"
                onClick={() => void navigate({ search: { reference: reference.id }, to: '/' })}
                variant="inverted"
              >
                做同款
              </Button>
              <IconButton
                className={OUTLINED_ICON_CLASS}
                disabled={downloading}
                label={downloading ? '正在准备下载…' : '下载视频'}
                name={downloading ? 'loading' : 'download'}
                onClick={downloadVideo}
              />
              {reference.canEdit ? (
                <IconButton
                  className={OUTLINED_ICON_CLASS}
                  label="从资料库移除"
                  name="delete"
                  onClick={removeConfirm.ask}
                  ref={removeTriggerRef}
                />
              ) : null}
            </>
          )}
        </footer>
      </section>

      <MediaLightbox
        media={preview?.media ?? null}
        onClose={(at) => {
          const player = (preview?.player === 'test' ? testPlayerRef : playerRef).current
          setPreview(null)
          if (at !== undefined && player !== null) player.currentTime = at
        }}
      />
    </>
  )
}
