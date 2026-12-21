import type { ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { CardRuntimeProvider } from './card-runtime'
import type { useCard } from './use-card'

/**
 * 卡片里各个浅色块（规格、修改意见、确认步骤等）的底色：画在卡片底上是浅灰；在列表行展开的浅灰区
 * （带 `data-sunken` 的祖先，底是 `surface-container-low`）里换成最低一档，浅色、深色下都分得出层次。
 */
export const BLOCK_SURFACE = 'bg-surface-container in-data-[sunken]:bg-surface-container-lowest'

/** 卡片自己画的底：浮起卡片材质，发丝线描边，宽度变化时按容器宽度排版。 */
export function CardSurface({
  children,
  className,
  label,
}: {
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        '@container overflow-hidden rounded-panel border border-hairline bg-card text-body text-on-surface',
        className,
      )}
    >
      {children}
    </section>
  )
}

/**
 * 卡片头部一行：标题在左，`titleAction`（如清空搜索）贴着标题，再是 `meta`（如翻页条），其余（筛选、操作）
 * 排在右边，窄时折行；折到两行时 `meta` 靠右。标题与 `meta` 一行放不下时 `meta` 换到下一行。
 */
export function CardHeader({
  children,
  meta,
  title,
  titleAction,
}: {
  title: ReactNode
  titleAction?: ReactNode
  meta?: ReactNode
  children?: ReactNode
}) {
  const heading = (
    <h1 className="flex min-w-0 items-baseline gap-2 text-title font-semibold">{title}</h1>
  )
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-hairline px-4 py-3.5 @lg:px-5">
      <div className="flex min-w-0 grow flex-wrap items-center justify-between gap-x-3 gap-y-2 @2xl:grow-0 @2xl:justify-start">
        {titleAction === undefined ? (
          heading
        ) : (
          <div className="flex min-w-0 items-center gap-1.5">
            {heading}
            {titleAction}
          </div>
        )}
        {meta}
      </div>
      {children}
    </header>
  )
}

/** 卡片正文里一行居中的说明：读取中、出错、空状态。 */
export function CardNotice({
  children,
  tone = 'muted',
}: {
  children: ReactNode
  tone?: 'muted' | 'pending' | 'error'
}) {
  return (
    <p
      className={cn(
        'flex items-center justify-center gap-2 px-4 py-10 text-center text-body',
        tone === 'error' ? 'text-error' : 'text-on-surface-variant',
      )}
      role={tone === 'error' ? 'alert' : tone === 'pending' ? 'status' : undefined}
    >
      {tone === 'pending' ? (
        <Icon className="animate-spin" decorative name="loading" size="sm" />
      ) : null}
      {children}
    </p>
  )
}

type CardShellProps<V> = {
  title: string
  card: ReturnType<typeof useCard<V>>
  children: (view: V) => ReactNode
}

/** 连上宿主、拿到视图之后才渲染卡片本体；之前与出错时是带标题的一张空卡片和一句说明。 */
export function CardShell<V>({ card, children, title }: CardShellProps<V>) {
  const { app, connectError, host, state } = card
  if (app === null) {
    return (
      <CardSurface label={title}>
        <CardHeader title={title} />
        {connectError === null ? (
          <CardNotice tone="pending">正在连接…</CardNotice>
        ) : (
          <CardNotice tone="error">暂时无法连接对话，请稍后重试</CardNotice>
        )}
      </CardSurface>
    )
  }
  return (
    <CardRuntimeProvider app={app} host={host}>
      {state.kind === 'ready' ? (
        children(state.view)
      ) : (
        <CardSurface label={title}>
          <CardHeader title={title} />
          {state.kind === 'failed' ? (
            <CardNotice tone="error">{state.message}</CardNotice>
          ) : state.kind === 'cancelled' ? (
            <CardNotice>操作已取消</CardNotice>
          ) : (
            <CardNotice tone="pending">正在读取…</CardNotice>
          )}
        </CardSurface>
      )}
    </CardRuntimeProvider>
  )
}
