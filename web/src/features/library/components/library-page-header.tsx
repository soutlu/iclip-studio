import type { ReactNode } from 'react'
import { useSearchDraft } from '@/shared/lib/search-debounce'
import { Input } from '@/shared/ui/field'
import { TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { LIBRARY_TABS } from '../library-tabs'

export function LibraryTabsList() {
  return (
    <TabsList
      aria-label="资料库内容"
      className="h-10 shrink-0 gap-4 overflow-x-auto border-b border-hairline sm:gap-6"
    >
      {LIBRARY_TABS.map((tab) => (
        <TabsTrigger className="px-0 after:inset-x-0" key={tab.value} value={tab.value}>
          {tab.label}
        </TabsTrigger>
      ))}
    </TabsList>
  )
}

type LibraryPageHeaderProps = {
  search?: { label: string; placeholder: string; value: string; onSearch: (q: string) => void }
  action?: ReactNode
  tabs: ReactNode
}

export function LibraryPageHeader({ search, action, tabs }: LibraryPageHeaderProps) {
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 pb-4">
        <h1 className="min-w-0 text-headline-lg font-semibold text-on-surface">资料库</h1>
        {search === undefined && action === undefined ? null : (
          <div className="flex w-full items-center gap-3 sm:w-auto">
            {search === undefined ? null : (
              <div className="min-w-0 flex-1 sm:w-80 sm:flex-none">
                <SearchBox {...search} />
              </div>
            )}
            {action}
          </div>
        )}
      </header>
      {tabs}
    </>
  )
}

function SearchBox({
  label,
  placeholder,
  value,
  onSearch,
}: {
  label: string
  placeholder: string
  value: string
  onSearch: (q: string) => void
}) {
  const [draft, setDraft] = useSearchDraft(value, onSearch)

  return (
    <Input
      aria-label={label}
      leadingIcon="search"
      onChange={(event) => setDraft(event.target.value)}
      placeholder={placeholder}
      value={draft}
    />
  )
}
