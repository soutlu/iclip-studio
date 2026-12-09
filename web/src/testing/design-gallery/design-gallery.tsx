import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { ComponentSections } from './component-sections'
import { FocusSection } from './focus-section'
import { IconSection } from './icon-section'
import { ScaleSections } from './scale-sections'
import { TokenSections } from './token-sections'

export function DesignGallery() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  )
  const [themeVersion, setThemeVersion] = useState(0)

  const handleThemeChange = (next: string) => {
    if (next !== 'light' && next !== 'dark') return
    document.documentElement.classList.toggle('dark', next === 'dark')
    setTheme(next)
    setThemeVersion((v) => v + 1)
  }

  return (
    <div className="min-h-screen bg-dashboard-bg text-on-surface">
      <header className="layer-sidebar sticky top-0 border-b border-hairline bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-6 sm:px-8">
          <h1 className="text-title font-semibold text-on-surface">iClip</h1>
          <ChipGroup
            aria-label="切换明暗主题"
            onValueChange={handleThemeChange}
            size="compact"
            type="single"
            value={theme}
            variant="segmented"
          >
            <FilterChip aria-label="浅色主题" value="light" variant="segmented">
              <Icon decorative name="theme-light" size="sm" />
            </FilterChip>
            <FilterChip aria-label="深色主题" value="dark" variant="segmented">
              <Icon decorative name="theme-dark" size="sm" />
            </FilterChip>
          </ChipGroup>
        </div>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-10 px-6 py-8 sm:px-8">
        <TokenSections themeVersion={themeVersion} />
        <ScaleSections />
        <ComponentSections />
        <FocusSection />
        <IconSection />
      </main>
    </div>
  )
}
