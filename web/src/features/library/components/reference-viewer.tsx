import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { errorMessageOf, isConflict } from '@/shared/api/client'
import { useMediaDownload } from '@/shared/api/media-download'
import { formatDuration } from '@/shared/lib/duration'
import { videoSnapshotUrl } from '@/shared/lib/media-url'
import { Button, IconButton } from '@/shared/ui/button'
import { MediaLightbox, type LightboxMedia } from '@/shared/ui/media-lightbox'
import { toast } from '@/shared/ui/toast'
import { PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import { aiDimensionNamesOf, hasAiTags, type TagIndex } from '../library-tags'
import { referenceTitleOf } from '../reference-labels'
import {
  isBreakdownBusy,
  isTaggingBusy,
  nearestTestAspectRatio,
  testResolutionOf,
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
import { InlineConfirm } from './inline-confirm'
import { useCloseConfirms, useInlineConfirm } from './inline-confirm-scope'
import { TagSection } from './library-tag-section'
import {
  LibraryWindow,
  WindowHead,
  WindowPanes,
  WindowPending,
  WindowVideo,
} from './library-window'
import { useCloseWindow } from './library-window-context'
import { ReferenceBreakdown } from './reference-breakdown'
import { ScreenLabel, TestVideoScreen } from './test-video-screen'
import { TestVideoControls, TestVideoSection } from './test-video-section'
import { useVideoMeasure } from './use-video-measure'

const CONFLICT_MESSAGE = '该拆解已被修改，刷新将丢弃本次修改'

const REMOVE_MESSAGE = '移除后该视频不再出现在资料库中，AI 导演仍可使用它的拆解'

type ReferenceViewerProps = {
  referenceId: string
  listed: ReferenceItem | undefined
  /** 原片从哪一秒播起；不指定时是 null。 */
  startAt: number | null
  previousId: string | null
  nextId: string | null
  tags: TagIndex
  onNavigate: (id: string) => void
  onClose: () => void
  onAuthor: (userName: string) => void
  onRestoreFocus: () => boolean
}

/** 灵感库参考视频的详情。 */
export function ReferenceViewer({
  referenceId,
  listed,
  startAt,
  previousId,
  nextId,
  tags,
  onNavigate,
  onClose,
  onAuthor,
  onRestoreFocus,
}: ReferenceViewerProps) {
  const detail = useReference(referenceId)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [testModel, setTestModel] = useState<string | null>(null)
  const editing = editingId === referenceId
  const reference: ReferenceItem | undefined = detail.data ?? listed

  return (
    <LibraryWindow
      cardId={referenceId}
      locked={editing}
      nextId={nextId}
      onClose={onClose}
      onEscapeKeyDown={(event) => {
        if (!editing) return
        event.preventDefault()
        setEditingId(null)
      }}
      onNavigate={onNavigate}
      onRestoreFocus={onRestoreFocus}
      previousId={previousId}
    >
      {reference === undefined ? (
        <WindowPending
          error={detail.isError ? errorMessageOf(detail.error, '读取该参考视频失败') : null}
          onRetry={() => void detail.refetch()}
          title="参考视频详情"
        />
      ) : (
        <ViewerBody
          detail={detail.data}
          editing={editing}
          key={referenceId}
          onAuthor={onAuthor}
          onEditingChange={(next) => setEditingId(next ? referenceId : null)}
          onRefresh={() => void detail.refetch()}
          onTestModelChange={setTestModel}
          reference={reference}
          startAt={startAt}
          tags={tags}
          testModel={testModel}
        />
      )}
    </LibraryWindow>
  )
}

type ViewerBodyProps = {
  reference: ReferenceItem
  detail: ReferenceDetail | undefined
  startAt: number | null
  tags: TagIndex
  editing: boolean
  onEditingChange: (editing: boolean) => void
  onRefresh: () => void
  onAuthor: (userName: string) => void
  /** 试生成选过的模型，翻到别的视频时沿用；没选过是 null。 */
  testModel: string | null
  onTestModelChange: (model: string) => void
}

type Preview = { media: LightboxMedia; player: 'original' | 'test' }

function ViewerBody({
  reference,
  detail,
  startAt,
  tags,
  editing,
  onEditingChange,
  onRefresh,
  onAuthor,
  testModel,
  onTestModelChange,
}: ViewerBodyProps) {
  const navigate = useNavigate()
  const close = useCloseWindow()
  const playerRef = useRef<HTMLVideoElement>(null)
  const testPlayerRef = useRef<HTMLVideoElement>(null)
  const { measured, onMeasured, ratio, seconds } = useVideoMeasure(
    reference.videoUrl,
    PLACEHOLDER_VIDEO_RATIO,
  )
  const [preview, setPreview] = useState<Preview | null>(null)
  const [draft, setDraft] = useState('')
  const [conflict, setConflict] = useState(false)
  const [rerunHover, setRerunHover] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const editTriggerRef = useRef<HTMLButtonElement>(null)
  const refreshRef = useRef<HTMLButtonElement>(null)
  const wasEditingRef = useRef(editing)
  useEffect(() => {
    if (wasEditingRef.current === editing) return
    wasEditingRef.current = editing
    if (editing) editorRef.current?.focus()
    else editTriggerRef.current?.focus()
  }, [editing])
  useEffect(() => {
    if (conflict) refreshRef.current?.focus()
    else if (wasEditingRef.current) editorRef.current?.focus()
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

  const busy = isBreakdownBusy(reference.breakdownStatus)
  const tagging = isTaggingBusy(reference.tagStatus)
  const document = detail?.document ?? null
  const title = referenceTitleOf(reference, tags).text
  const canRetag =
    reference.canEdit && detail !== undefined && document !== null && !busy && !tagging && !editing

  const startEdit = () => {
    if (document === null) return
    closeConfirms()
    setDraft(document)
    setConflict(false)
    onEditingChange(true)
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
          onEditingChange(false)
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
        close()
      },
      (error: unknown) => toast.error(errorMessageOf(error, '移除失败')),
    )

  const testReady = detail !== undefined && document !== null && !busy
  const testVideo = detail?.testVideo ?? undefined
  const testRunning = startTest.isPending || testVideo?.status === 'running'
  const submitTest = (model: string) => {
    if (!measured || !testReady || testRunning) return
    startTest.mutate(
      { aspectRatio: nearestTestAspectRatio(ratio), model, resolution: testResolutionOf(model) },
      {
        onError: (error) => {
          toast.error(errorMessageOf(error, '试生成失败'))
          if (isConflict(error)) onRefresh()
        },
      },
    )
  }
  const seek = (at: number) => {
    const player = playerRef.current
    if (player === null) return
    player.currentTime = at
    void player.play().catch(() => undefined)
  }

  const poster = videoSnapshotUrl(reference.videoUrl, 720)
  const downloadVideo = () => void download(reference.videoUrl, '参考视频')
  const highlightRerun = rerunConfirm.open || rerunHover
  const shotCount = reference.shots.length

  return (
    <>
      <WindowPanes
        actions={
          editing && conflict ? (
            <>
              <span
                className="min-w-0 flex-1 text-body-sm text-balance text-on-surface"
                role="alert"
              >
                {CONFLICT_MESSAGE}
              </span>
              <Button onClick={() => setConflict(false)} size="md" variant="ghost">
                取消
              </Button>
              <Button
                onClick={() => {
                  setConflict(false)
                  onRefresh()
                  onEditingChange(false)
                }}
                ref={refreshRef}
                size="md"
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
              <Button onClick={() => onEditingChange(false)} size="md" variant="ghost">
                取消
              </Button>
              <Button
                disabled={draft.trim() === '' || draft === document}
                loading={update.isPending}
                onClick={saveDocument}
                size="md"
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
                leadingIcon="edit-image"
                onClick={() => void navigate({ search: { reference: reference.id }, to: '/' })}
                size="md"
                variant="inverted"
              >
                做同款
              </Button>
              <IconButton
                disabled={downloading}
                label={downloading ? '正在准备下载…' : '下载视频'}
                name={downloading ? 'loading' : 'download'}
                onClick={downloadVideo}
                size="md"
              />
              {reference.canEdit ? (
                <IconButton
                  label="从资料库移除"
                  name="delete"
                  onClick={removeConfirm.ask}
                  ref={removeTriggerRef}
                  size="md"
                />
              ) : null}
            </>
          )
        }
        actionsRow={editing || removeConfirm.open}
        body={
          <div className={editing ? 'grid' : 'grid gap-6'}>
            {reference.canEdit || reference.testVideoStatus !== null ? (
              <section aria-label="试生成" hidden={editing}>
                <TestVideoSection
                  controls={
                    reference.canEdit ? (
                      <TestVideoControls
                        measured={measured}
                        onModelChange={onTestModelChange}
                        onStart={submitTest}
                        ready={testReady}
                        running={testRunning}
                        wantedModel={testModel}
                      />
                    ) : undefined
                  }
                  testVideo={testVideo}
                />
              </section>
            ) : null}
            <section aria-label="标签" hidden={editing}>
              <TagSection
                breakdownPending={busy}
                canRetag={canRetag}
                editable={reference.canEdit && !editing}
                highlightAi={highlightRerun}
                index={tags}
                onRetag={submitRetag}
                onSaveConflict={onRefresh}
                retagPending={retag.isPending}
                save={(tagIds) => replaceTags.mutateAsync(tagIds)}
                tagError={reference.tagError}
                tagStatus={reference.tagStatus}
                value={reference.tagIds}
              />
            </section>
            <ReferenceBreakdown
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
              onSeek={seek}
              playerRef={playerRef}
              reference={reference}
              rerunPending={rerun.isPending}
              rerunTriggerRef={rerunTriggerRef}
              retryOverwrites={document !== null || hasAiTags(tags, reference.tagIds)}
              saving={update.isPending}
            />
          </div>
        }
        bodyFill={editing}
        contentKey={`${document === null}-${testVideo === undefined}`}
        head={
          <WindowHead
            at={reference.createdAt}
            author={reference.userName}
            facts={[
              seconds === null ? null : formatDuration(seconds),
              shotCount === 0 ? null : `${shotCount} 个镜头`,
            ]}
            itemNoun="参考视频"
            onAuthor={onAuthor}
            title={title}
          />
        }
        ratio={ratio}
        screenCount={testVideo === undefined ? 1 : 2}
        screens={
          <>
            <WindowVideo
              autoPlay
              label="原片"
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
              onMeasured={onMeasured}
              playerRef={playerRef}
              poster={poster}
              src={reference.videoUrl}
              startAt={startAt ?? undefined}
            >
              {testVideo === undefined ? null : <ScreenLabel label="原片" />}
            </WindowVideo>
            {testVideo === undefined ? null : (
              <TestVideoScreen
                key={testVideo.jobId}
                onExpand={(url, at) =>
                  setPreview({
                    media: { kind: 'video', name: '试生成', startAt: at, url },
                    player: 'test',
                  })
                }
                onRetry={reference.canEdit ? () => submitTest(testVideo.model) : undefined}
                playerRef={testPlayerRef}
                poster={poster}
                retryDisabled={!testReady || !measured || testRunning}
                testVideo={testVideo}
              />
            )}
          </>
        }
      />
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
