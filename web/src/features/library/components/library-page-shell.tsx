import {
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type RefObject,
} from 'react'

type LibraryPageShellProps = Omit<
  ComponentPropsWithoutRef<'main'>,
  'className' | 'children' | 'onScroll'
> & {
  label: string
  mainRef: RefObject<HTMLElement | null>
  header: ReactNode
  filters: ReactNode
  children: ReactNode
  attachments?: ReactNode
}

// 小于这个位移当作抖动，不改变页头的收放
const SCROLL_SLACK = 4

/** 资料库各页的外壳：往下滚时页头收起、只留筛选行，往回滚一点就整个露出来。 */
export function LibraryPageShell({
  label,
  mainRef,
  header,
  filters,
  children,
  attachments,
  ...mainProps
}: LibraryPageShellProps) {
  const [head, setHead] = useState({ revealed: false, scrolled: false })
  const lastTopRef = useRef(0)

  return (
    <main
      {...mainProps}
      aria-label={label}
      className="library-page flex min-h-0 flex-1 flex-col overflow-y-auto"
      onScroll={(event) => {
        if (event.target !== event.currentTarget) return
        const top = event.currentTarget.scrollTop
        const moved = top - lastTopRef.current
        if (top > 0 && Math.abs(moved) < SCROLL_SLACK) return
        lastTopRef.current = top
        const next = { revealed: moved < 0, scrolled: top > 0 }
        setHead((old) =>
          old.revealed === next.revealed && old.scrolled === next.scrolled ? old : next,
        )
      }}
      ref={mainRef}
    >
      <div
        className="library-head layer-content"
        data-revealed={head.revealed || undefined}
        data-scrolled={head.scrolled || undefined}
      >
        {header}
        {filters === null ? null : <div className="library-filter-row">{filters}</div>}
      </div>
      <div className="library-body">{children}</div>
      {attachments}
    </main>
  )
}
