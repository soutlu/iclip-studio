import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { errorMessageOf } from '@/shared/api/client'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import { Icon } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { ListEmpty, ListError } from '@/shared/ui/list-state'
import type { PickerSource } from '@/shared/ui/search-picker'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { cardHeightFor, measuredRatioOf, PLACEHOLDER_VIDEO_RATIO } from '../library-layout'
import { hitShotOf, referenceShotsOf } from '../library-shots'
import { useLibraryTagScope } from '../library-tag-scope'
import { tagOptionsOf } from '../library-tags'
import { useLibraryTags } from '../library-tags.api'
import { useReferenceUpload, type PendingUpload } from '../reference-upload'
import {
  DEFAULT_REFERENCE_SCOPE,
  isDefaultReferenceScope,
  isReferenceBusy,
  useReferenceFilters,
  useReferences,
  type ReferenceItem,
  type ReferenceScope,
} from '../references.api'
import { focusCardOpener } from './card-focus'
import { CategoryTiles } from './category-tiles'
import { LibraryFilters } from './library-filters'
import { LibraryList } from './library-list'
import { useLoadNextPageWhen } from './library-next-page'
import { LibraryNoMatch } from './library-no-match'
import { LibraryPageHeader } from './library-page-header'
import { useLibraryPageScroll } from './library-page-scroll'
import { LibraryPageShell } from './library-page-shell'
import { LibraryTagAdmin, LibraryTagAdminBar, ManageTagsButton } from './library-tag-admin'
import { LibraryTagFilter } from './library-tag-filters'
import { ReferenceCard, UploadingCard } from './reference-card'
import { ReferenceViewer } from './reference-viewer'

// 品类单独排成磁贴，不进筛选行；没有叫这个名字的维度时不显示磁贴
const CATEGORY_DIMENSION = '品类'

type GridEntry =
  { kind: 'upload'; upload: PendingUpload } | { kind: 'reference'; item: ReferenceItem }

type ReferencesRouteProps = {
  scope: ReferenceScope
  onScopeChange: (next: ReferenceScope) => void
  myUserName: string | null
  referenceId: string | null
  onReferenceChange: (id: string | null, replace: boolean) => void
}

export function ReferencesRoute({
  scope: requestedScope,
  onScopeChange,
  myUserName,
  referenceId,
  onReferenceChange,
}: ReferencesRouteProps) {
  const { mainRef, getScrollElement } = useLibraryPageScroll()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const tagTree = useLibraryTags()
  const tags = tagTree.data?.index
  const { data: user } = useUser()
  const canManageTags = hasPermission(user, PERMISSION.libraryTagsManage)
  const [managingTags, setManagingTags] = useState(false)
  const [tagQuery, setTagQuery] = useState('')
  const scope = useLibraryTagScope(requestedScope, tags, onScopeChange)
  const references = useReferences(
    scope,
    tags !== undefined || requestedScope.tags.length === 0 || tagTree.isError,
  )
  const loaded = references.data?.pages.flatMap((page) => page.items) ?? []
  const total = references.data?.pages[0]?.total ?? undefined
  const canUpload = references.data?.pages[0]?.canUpload ?? false
  const busyCount = loaded.filter(isReferenceBusy).length
  const lastBusyCountRef = useRef(busyCount)
  const refetchTags = tagTree.refetch
  useEffect(() => {
    if (busyCount < lastBusyCountRef.current) void refetchTags()
    lastBusyCountRef.current = busyCount
  }, [busyCount, refetchTags])
  const filters = useReferenceFilters()
  const filtersError = filters.isError ? errorMessageOf(filters.error, '读取筛选项失败') : undefined
  const owners: PickerSource = {
    error: filtersError,
    isPending: filters.isPending,
    onRetry: () => void filters.refetch(),
    options: (filters.data?.owners ?? []).map((owner) => ({
      id: owner.userName,
      label: owner.userName,
    })),
  }
  const upload = useReferenceUpload({
    enabled: canUpload,
    onOpenExisting: (id) => onReferenceChange(id, false),
  })

  const filtered = !isDefaultReferenceScope(scope)
  const clear = filtered ? () => onScopeChange(DEFAULT_REFERENCE_SCOPE) : undefined
  const mine = myUserName !== null && scope.userName === myUserName
  const administering = canManageTags && managingTags && tags !== undefined
  const dimensions = tags?.dimensions.filter((dimension) => dimension.children.length > 0) ?? []
  const category = dimensions.find((dimension) => dimension.name === CATEGORY_DIMENSION)
  const changeTags = (next: string[]) => onScopeChange({ ...scope, tags: next })
  const pickFiles = () => fileInputRef.current?.click()
  const backToTop = () => {
    if (mainRef.current !== null) mainRef.current.scrollTop = 0
  }
  const manageTags = (on: boolean) => {
    setManagingTags(on)
    setTagQuery('')
    backToTop()
  }
  const index = referenceId === null ? -1 : loaded.findIndex((item) => item.id === referenceId)
  const listed = loaded[index]
  useLoadNextPageWhen(references, index >= 0 && index === loaded.length - 1)

  const entries: GridEntry[] = [
    ...upload.pending.map((item) => ({ kind: 'upload' as const, upload: item })),
    ...loaded.map((item) => ({ item, kind: 'reference' as const })),
  ]

  const filterByAuthor = (userName: string) => onScopeChange({ ...scope, userName })

  const [startAt, setStartAt] = useState<{ id: string; at: number } | null>(null)
  const openReference = (id: string, at: number | null) => {
    setStartAt(at === null ? null : { at, id })
    onReferenceChange(id, false)
  }
  const heightOf = (entry: GridEntry, width: number) => {
    if (entry.kind === 'upload') return cardHeightFor(width, PLACEHOLDER_VIDEO_RATIO, false)
    const { item } = entry
    const hit = hitShotOf(referenceShotsOf(item), scope.q) !== null
    return cardHeightFor(width, measuredRatioOf(item.videoUrl) ?? PLACEHOLDER_VIDEO_RATIO, hit)
  }

  return (
    <LibraryPageShell
      {...upload.dragHandlers}
      attachments={
        <>
          {canUpload ? (
            <input
              accept={MEDIA_VIDEO_ACCEPT}
              aria-hidden
              className="hidden"
              multiple
              onChange={(event) => {
                upload.uploadVideos([...(event.currentTarget.files ?? [])])
                event.currentTarget.value = ''
              }}
              ref={fileInputRef}
              tabIndex={-1}
              type="file"
            />
          ) : null}

          {upload.dragOver
            ? createPortal(
                <div
                  aria-hidden
                  className="composer-drop-overlay layer-overlay animate-in duration-(--dur-s) fade-in"
                  data-testid="reference-drop-overlay"
                >
                  <div className="composer-drop-card">
                    <Icon decorative name="add-file" size="lg" />
                    松开鼠标上传视频
                  </div>
                </div>,
                document.body,
              )
            : null}

          {referenceId === null || tags === undefined ? null : (
            <ReferenceViewer
              listed={listed}
              nextId={(listed === undefined ? undefined : loaded[index + 1]?.id) ?? null}
              onAuthor={filterByAuthor}
              onClose={() => onReferenceChange(null, true)}
              onNavigate={(id) => {
                setStartAt(null)
                onReferenceChange(id, true)
              }}
              onRestoreFocus={() => focusCardOpener(mainRef.current, referenceId)}
              previousId={loaded[index - 1]?.id ?? null}
              referenceId={referenceId}
              startAt={startAt?.id === referenceId ? startAt.at : null}
              tags={tags}
            />
          )}
        </>
      }
      filters={
        administering ? (
          <LibraryTagAdminBar onClose={() => manageTags(false)} />
        ) : (
          <LibraryFilters
            myUserName={myUserName}
            onChange={(patch) => onScopeChange({ ...scope, ...patch })}
            onClear={clear}
            scope={scope}
            trailing={
              canManageTags ? <ManageTagsButton onOpen={() => manageTags(true)} /> : undefined
            }
          >
            {tags === undefined
              ? null
              : dimensions
                  .filter((dimension) => dimension !== category)
                  .map((dimension) => (
                    <LibraryTagFilter
                      dimension={dimension}
                      index={tags}
                      key={dimension.id}
                      onChange={changeTags}
                      value={scope.tags}
                    />
                  ))}
          </LibraryFilters>
        )
      }
      header={
        <LibraryPageHeader
          action={canUpload && !administering ? <UploadButton onPick={pickFiles} /> : undefined}
          filtered={filtered}
          search={
            administering
              ? {
                  label: '搜索标签名称',
                  onSearch: setTagQuery,
                  placeholder: '搜索标签名称',
                  value: tagQuery,
                }
              : {
                  label: '搜索拆解',
                  onSearch: (q) => onScopeChange({ ...scope, q }),
                  people: {
                    onClear: () => onScopeChange({ ...scope, userName: null }),
                    onPick: (userName) => onScopeChange({ ...scope, q: '', userName }),
                    source: owners,
                    value: mine ? null : scope.userName,
                  },
                  picks:
                    category === undefined
                      ? undefined
                      : {
                          noun: category.name,
                          onPick: (id) =>
                            onScopeChange({
                              ...scope,
                              q: '',
                              tags: [...new Set([...scope.tags, id])],
                            }),
                          options: tagOptionsOf(category).filter((option) => option.count > 0),
                        },
                  placeholder: '搜索拆解中的场景、动作、台词…',
                  value: scope.q,
                }
          }
          total={total}
        />
      }
      label="资料库"
      mainRef={mainRef}
    >
      {administering ? (
        <LibraryTagAdmin
          index={tags}
          onClearQuery={() => setTagQuery('')}
          onSee={(tagId) => {
            onScopeChange({ ...DEFAULT_REFERENCE_SCOPE, tags: [tagId] })
            manageTags(false)
          }}
          onSwitch={backToTop}
          query={tagQuery}
        />
      ) : (
        <>
          {tags === undefined || category === undefined ? null : (
            <CategoryTiles
              dimension={category}
              index={tags}
              onChange={changeTags}
              value={scope.tags}
            />
          )}
          <LibraryList
            blocker={
              tags === undefined ? (
                <ListError
                  message={errorMessageOf(tagTree.error, '读取标签失败')}
                  onRetry={() => void tagTree.refetch()}
                />
              ) : undefined
            }
            empty={
              clear !== undefined ? (
                <LibraryNoMatch noun="参考视频" onClear={clear} />
              ) : canUpload ? (
                <EmptyDropZone onPick={pickFiles} />
              ) : (
                <ListEmpty>暂无参考视频</ListEmpty>
              )
            }
            errorMessage="读取参考视频失败"
            estimateHeight={heightOf}
            getScrollElement={getScrollElement}
            items={entries}
            keyOf={(entry) => (entry.kind === 'upload' ? entry.upload.key : entry.item.id)}
            pending={tagTree.isPending}
            query={references}
            renderItem={(entry, width) =>
              entry.kind === 'upload' ? (
                <UploadingCard upload={entry.upload} />
              ) : tags === undefined ? null : (
                <ReferenceCard
                  item={entry.item}
                  onAuthor={filterByAuthor}
                  onOpen={openReference}
                  q={scope.q}
                  tags={tags}
                  width={width}
                />
              )
            }
            shown={loaded.length}
            skeletonLabel="正在读取参考视频"
            total={total}
          />
        </>
      )}
    </LibraryPageShell>
  )
}

function UploadButton({ onPick }: { onPick: () => void }) {
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>
        <Button
          className="shrink-0"
          leadingIcon="upload"
          onClick={onPick}
          size="md"
          variant="inverted"
          aria-label="上传视频"
        >
          <span className="library-action-text">上传视频</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">将视频拖入本页或在本页粘贴，也可上传</TooltipContent>
    </TooltipRoot>
  )
}

function EmptyDropZone({ onPick }: { onPick: () => void }) {
  return (
    <div className="flex min-h-85 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-outline-variant px-6 py-10 text-center">
      <Icon className="text-on-surface-variant" decorative name="add-file" size="lg" />
      <p className="text-title font-medium text-on-surface">
        将视频拖到此处或在本页粘贴，可直接上传
      </p>
      <p className="text-body-sm text-on-surface-faint">
        支持 MP4 或 MOV，单个不超过 512MB；上传后自动拆解并打标签
      </p>
      <Button className="mt-2" leadingIcon="upload" onClick={onPick} variant="outlined">
        选择文件
      </Button>
    </div>
  )
}
