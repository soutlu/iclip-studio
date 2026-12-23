import { errorMessageOf } from '@/shared/api/client'
import type { AudioKind, AudioTraitQuery } from '@/shared/api/reference-audios'
import { AUDIO_KIND_LABELS } from '@/shared/ui/audition'
import { Button } from '@/shared/ui/button'
import { ListEmpty, ListError, ListPending, NextPageFooter } from '@/shared/ui/list-state'
import { useLatestReferenceAudios, useReferenceAudios } from '../reference-audios.api'
import { AudioRows, type AudioRowActions } from './audio-rows'
import { LibraryNoMatch } from './library-no-match'

type ListProps = {
  actions: AudioRowActions
  canAdd: boolean
  /** 清掉关键词和属性筛选；没有筛选时不给。 */
  onClear: (() => void) | undefined
}

function NoAudios({ noun, canAdd, onClear }: { noun: string } & Omit<ListProps, 'actions'>) {
  if (onClear !== undefined) return <LibraryNoMatch noun={noun} onClear={onClear} />
  return <ListEmpty>{canAdd ? `暂无${noun}，请点击「添加音频」` : `暂无${noun}`}</ListEmpty>
}

type KindAudiosProps = ListProps & {
  kind: AudioKind
  q: string
  traits: AudioTraitQuery
  getScrollElement: () => HTMLElement | null
}

/** 一个子类的列表：按关键词和属性筛，往下滚接着读。 */
export function KindAudios({
  kind,
  q,
  traits,
  actions,
  canAdd,
  onClear,
  getScrollElement,
}: KindAudiosProps) {
  const audios = useReferenceAudios(kind, q, traits)
  const items = audios.data?.pages.flatMap((page) => page.items) ?? []
  const label = AUDIO_KIND_LABELS[kind]
  if (audios.isPending) return <ListPending label={`正在读取${label}`} />
  if (audios.isError && !audios.isFetchNextPageError)
    return (
      <ListError
        message={errorMessageOf(audios.error, '读取音频库失败')}
        onRetry={() => void audios.refetch()}
      />
    )
  if (items.length === 0) return <NoAudios canAdd={canAdd} noun={label} onClear={onClear} />
  return (
    <>
      <AudioRows actions={actions} items={items} label={label} />
      {audios.hasNextPage ? (
        audios.isFetchNextPageError && !audios.isFetchingNextPage ? (
          <ListError
            message={errorMessageOf(audios.error, '读取音频库失败')}
            onRetry={() => void audios.fetchNextPage()}
          />
        ) : (
          <NextPageFooter getScrollElement={getScrollElement} query={audios} />
        )
      ) : null}
    </>
  )
}

type AllAudiosProps = ListProps & {
  q: string
  onOpenKind: (kind: AudioKind) => void
}

/** 「全部」：音色、配乐、音效三段，每段列最新几条，还有更多时可以切到那个子类；没有的段不显示。 */
export function AllAudios({ q, actions, canAdd, onClear, onOpenKind }: AllAudiosProps) {
  const sections = useLatestReferenceAudios(q)
  if (sections.some(({ query }) => query.isPending)) return <ListPending label="正在读取音频" />
  const failed = sections.find(({ query }) => query.isError)
  if (failed !== undefined)
    return (
      <ListError
        message={errorMessageOf(failed.query.error, '读取音频库失败')}
        onRetry={() => void failed.query.refetch()}
      />
    )
  const shown = sections.flatMap(({ kind, query }) => {
    const items = query.data?.items ?? []
    return items.length === 0 ? [] : [{ items, kind, total: query.data?.total ?? items.length }]
  })
  if (shown.length === 0) return <NoAudios canAdd={canAdd} noun="音频" onClear={onClear} />
  return (
    <div className="flex flex-col gap-6">
      {shown.map(({ kind, items, total }) => (
        <section aria-label={AUDIO_KIND_LABELS[kind]} key={kind}>
          <header className="flex min-h-(--control-height-sm) items-center justify-between">
            <h2 className="text-title font-semibold text-on-surface">{AUDIO_KIND_LABELS[kind]}</h2>
            {total > items.length ? (
              <Button
                aria-label={`查看全部${AUDIO_KIND_LABELS[kind]}`}
                className="-mr-3"
                onClick={() => onOpenKind(kind)}
                size="md"
                variant="ghost"
              >
                查看全部 {total}
              </Button>
            ) : null}
          </header>
          <AudioRows actions={actions} items={items} label={AUDIO_KIND_LABELS[kind]} />
        </section>
      ))}
    </div>
  )
}
