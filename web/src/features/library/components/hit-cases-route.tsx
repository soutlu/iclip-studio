import { useHitCaseAuthorSource, useHitCases } from '../hit-cases.api'
import { FilmsPage, type FilmsRouteProps } from './films-page'

export function HitCasesRoute(props: FilmsRouteProps) {
  const query = useHitCases(props.scope)
  const authors = useHitCaseAuthorSource()
  return (
    <FilmsPage
      {...props}
      authors={authors}
      emptyText="暂无爆款素材"
      films={query.data?.items ?? []}
      note="播放达到账号平时的 5 倍后自动收录"
      noun="爆款素材"
      query={query}
      showMultiple
      total={query.data?.items.length}
    />
  )
}
