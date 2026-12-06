import { useEffect, useState } from 'react'
import { Tag } from '@/shared/ui/tag'
import { toast } from '@/shared/ui/toast'
import { formatColorHex, measureContrast, sampleTokens, type Rgb } from './color-math'
import { SectionHeader, SpecimenCard } from './specimen-chrome'

type RoleBand = {
  family: string
  solidBg: string
  solidFg: string
  containerBg?: string
  containerFg?: string
}

const ROLE_BANDS: RoleBand[] = [
  {
    family: 'Primary · 品牌主色',
    solidBg: '--color-primary',
    solidFg: '--color-on-primary',
    containerBg: '--color-primary-container',
    containerFg: '--color-on-primary-container',
  },
  {
    family: 'Action Neutral · 中性主动作',
    solidBg: '--color-action-neutral',
    solidFg: '--color-on-action-neutral',
    containerBg: '--color-secondary-container',
    containerFg: '--color-on-secondary-container',
  },
  {
    family: 'Secondary · 中性强调',
    solidBg: '--color-secondary',
    solidFg: '--color-on-secondary',
  },
  {
    family: 'Tertiary / Warning · 运行与警告',
    solidBg: '--color-tertiary',
    solidFg: '--color-on-tertiary',
    containerBg: '--color-tertiary-container',
    containerFg: '--color-on-tertiary-container',
  },
  {
    family: 'Error · 错误与危险',
    solidBg: '--color-error',
    solidFg: '--color-on-error',
    containerBg: '--color-error-container',
    containerFg: '--color-on-error-container',
  },
  {
    family: 'Inverse · 反色提示层',
    solidBg: '--color-inverse-surface',
    solidFg: '--color-inverse-on-surface',
  },
]

const SURFACE_LADDER: Array<{ token: string; label: string }> = [
  { token: '--color-background', label: 'Background' },
  { token: '--color-surface', label: 'Surface' },
  { token: '--color-surface-container-lowest', label: 'Lowest' },
  { token: '--color-surface-container-low', label: 'Low' },
  { token: '--color-surface-container', label: 'Container' },
  { token: '--color-surface-container-high', label: 'High' },
  { token: '--color-surface-container-highest', label: 'Highest' },
  { token: '--color-card', label: 'Card' },
  { token: '--color-control-well', label: 'Well' },
]

const CHART_ORD: Array<{ bg: string; fg: string; step: string }> = [
  { bg: '--color-chart-ord-1', fg: '--color-on-chart-ord-1', step: 'Ord 1' },
  { bg: '--color-chart-ord-2', fg: '--color-on-chart-ord-2', step: 'Ord 2' },
  { bg: '--color-chart-ord-3', fg: '--color-on-chart-ord-3', step: 'Ord 3' },
  { bg: '--color-chart-ord-4', fg: '--color-on-chart-ord-4', step: 'Ord 4' },
  { bg: '--color-chart-ord-5', fg: '--color-on-chart-ord-5', step: 'Ord 5' },
]

const TONE_SLOTS: Array<{ token: string; label: string }> = [
  { token: '--color-tone-slate', label: 'Slate' },
  { token: '--color-tone-teal', label: 'Teal' },
  { token: '--color-tone-umber', label: 'Umber' },
  { token: '--color-tone-copper', label: 'Copper' },
  { token: '--color-tone-ochre', label: 'Ochre' },
]

const ACCENT_SLOTS: Array<{ token: string; label: string }> = [
  { token: '--color-accent-1', label: '珊瑚' },
  { token: '--color-accent-2', label: '橙' },
  { token: '--color-accent-3', label: '芥末' },
  { token: '--color-accent-4', label: '天蓝' },
  { token: '--color-accent-5', label: '紫' },
  { token: '--color-accent-6', label: '粉' },
  { token: '--color-accent-7', label: '青' },
  { token: '--color-accent-8', label: '靛蓝' },
]

const TEXT_BORDER_TOKENS: Array<{ token: string; label: string }> = [
  { token: '--color-on-surface', label: '主文字' },
  { token: '--color-on-surface-variant', label: '次级文字' },
  { token: '--color-on-surface-muted', label: '第三档文字' },
  { token: '--color-on-surface-faint', label: '弱文字' },
  { token: '--color-focus-ring', label: '焦点环' },
  { token: '--color-outline', label: '强边框' },
  { token: '--color-outline-variant', label: '默认边框' },
  { token: '--color-hairline', label: '发丝线' },
  { token: '--color-code-key', label: 'Code Key' },
  { token: '--color-code-string', label: 'Code String' },
  { token: '--color-code-literal', label: 'Code Literal' },
]

const CONTRAST_AUDIT: Array<{ label: string; fg: string; bg: string; min: number }> = [
  { label: '主操作按钮', fg: '--color-on-primary', bg: '--color-primary', min: 4.5 },
  { label: '中性主动作', fg: '--color-on-action-neutral', bg: '--color-action-neutral', min: 4.5 },
  { label: '主文字 / 卡片', fg: '--color-on-surface', bg: '--color-card', min: 4.5 },
  {
    label: '弱文字 / 表面容器',
    fg: '--color-on-surface-faint',
    bg: '--color-surface-container',
    min: 4.5,
  },
  { label: '危险提示 / 危险底', fg: '--color-danger-text', bg: '--color-danger-bg', min: 4.5 },
  { label: '图表色阶 3', fg: '--color-on-chart-ord-3', bg: '--color-chart-ord-3', min: 4.5 },
  { label: '分类色板 / 白字', fg: '--color-on-tone', bg: '--color-tone-slate', min: 4.5 },
  { label: '焦点环 / 卡片', fg: '--color-focus-ring', bg: '--color-card', min: 3.0 },
]

const ALL_SAMPLED_TOKENS = new Set<string>([
  '--color-background',
  '--color-on-tone',
  ...ROLE_BANDS.flatMap((b) =>
    [b.solidBg, b.solidFg, b.containerBg, b.containerFg].filter((v): v is string => Boolean(v)),
  ),
  ...SURFACE_LADDER.map((s) => s.token),
  ...CHART_ORD.flatMap((c) => [c.bg, c.fg]),
  ...TONE_SLOTS.map((t) => t.token),
  ...ACCENT_SLOTS.map((a) => a.token),
  ...TEXT_BORDER_TOKENS.map((t) => t.token),
  ...CONTRAST_AUDIT.flatMap((p) => [p.fg, p.bg]),
])

function copyToken(token: string) {
  void navigator.clipboard?.writeText(`var(${token})`)
  toast.success(`已复制 ${token}`)
}

type TokenSectionsProps = {
  themeVersion: number
}

export function TokenSections({ themeVersion }: TokenSectionsProps) {
  const [colors, setColors] = useState<Record<string, Rgb>>({})

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      setColors(sampleTokens(ALL_SAMPLED_TOKENS))
    })
    return () => cancelAnimationFrame(frameId)
  }, [themeVersion])

  const baseBg: Rgb = colors['--color-background'] ?? { r: 255, g: 255, b: 255, a: 1 }

  const ratioOf = (fgToken: string, bgToken: string): number | null => {
    const fg = colors[fgToken]
    const bg = colors[bgToken]
    return fg && bg ? measureContrast(fg, bg, baseBg) : null
  }

  const hexOf = (token: string): string => {
    const rgb = colors[token]
    return rgb ? formatColorHex(rgb) : '...'
  }

  return (
    <>
      <section className="flex scroll-mt-20 flex-col gap-6" id="tokens">
        <SectionHeader
          description="点击任一色块复制 var(--token)；色值与对比度均由浏览器实时采样。"
          eyebrow="Color & Surface"
          index="01"
          title="语义色板与表面阶梯"
        />

        <SpecimenCard importPath="base.css :root / .dark" title="语义角色配对（前景 / 背景联动）">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {ROLE_BANDS.map((band) => {
              const solidRatio = ratioOf(band.solidFg, band.solidBg)
              const containerRatio =
                band.containerBg && band.containerFg
                  ? ratioOf(band.containerFg, band.containerBg)
                  : null
              return (
                <div
                  className="overflow-hidden rounded-md border border-hairline"
                  key={band.family}
                >
                  <button
                    className="flex w-full cursor-pointer flex-col gap-3 p-3.5 text-left ui-focus"
                    onClick={() => copyToken(band.solidBg)}
                    style={{
                      backgroundColor: `var(${band.solidBg})`,
                      color: `var(${band.solidFg})`,
                    }}
                    type="button"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ui font-medium">{band.family}</span>
                      <span className="font-mono text-caption tabular-nums opacity-90">
                        {solidRatio !== null ? `${solidRatio.toFixed(2)}:1` : '...'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 font-mono text-caption opacity-85">
                      <span className="truncate">{band.solidBg}</span>
                      <span className="shrink-0 tabular-nums">{hexOf(band.solidBg)}</span>
                    </div>
                  </button>
                  {band.containerBg && band.containerFg ? (
                    <button
                      className="flex w-full cursor-pointer items-center justify-between gap-2 border-t border-hairline px-3.5 py-2.5 text-left ui-focus"
                      onClick={() => copyToken(band.containerBg as string)}
                      style={{
                        backgroundColor: `var(${band.containerBg})`,
                        color: `var(${band.containerFg})`,
                      }}
                      type="button"
                    >
                      <span className="truncate font-mono text-caption">{band.containerBg}</span>
                      <span className="shrink-0 font-mono text-caption tabular-nums opacity-90">
                        {hexOf(band.containerBg)} ·{' '}
                        {containerRatio !== null ? `${containerRatio.toFixed(2)}:1` : '...'}
                      </span>
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        </SpecimenCard>

        <SpecimenCard
          bodyClassName="p-0"
          importPath="base.css --color-surface-*"
          title="表面梯度阶梯条"
        >
          <div className="grid grid-cols-3 divide-x divide-y divide-hairline sm:grid-cols-9 sm:divide-y-0">
            {SURFACE_LADDER.map((item) => (
              <button
                className="flex cursor-pointer flex-col justify-between gap-6 p-3 text-left ui-focus"
                key={item.token}
                onClick={() => copyToken(item.token)}
                style={{ backgroundColor: `var(${item.token})` }}
                type="button"
              >
                <span className="text-label font-medium text-on-surface">{item.label}</span>
                <span className="font-mono text-caption text-on-surface-muted tabular-nums">
                  {hexOf(item.token)}
                </span>
              </button>
            ))}
          </div>
        </SpecimenCard>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <SpecimenCard
            importPath="base.css --color-chart-ord-*"
            title="有序图表色阶与低饱和分类色"
          >
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-5 overflow-hidden rounded-md border border-hairline">
                {CHART_ORD.map((item) => {
                  const ratio = ratioOf(item.fg, item.bg)
                  return (
                    <button
                      className="flex cursor-pointer flex-col gap-1 px-2.5 py-3 text-left ui-focus"
                      key={item.bg}
                      onClick={() => copyToken(item.bg)}
                      style={{ backgroundColor: `var(${item.bg})`, color: `var(${item.fg})` }}
                      type="button"
                    >
                      <span className="text-caption font-medium">{item.step}</span>
                      <span className="font-mono text-caption tabular-nums opacity-90">
                        {hexOf(item.bg)}
                      </span>
                      <span className="font-mono text-caption tabular-nums opacity-80">
                        {ratio !== null ? `${ratio.toFixed(2)}:1` : '...'}
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className="grid grid-cols-5 overflow-hidden rounded-md border border-hairline">
                {TONE_SLOTS.map((item) => (
                  <button
                    className="flex cursor-pointer flex-col gap-1 px-2.5 py-2.5 text-left ui-focus"
                    key={item.token}
                    onClick={() => copyToken(item.token)}
                    style={{
                      backgroundColor: `var(${item.token})`,
                      color: 'var(--color-on-tone)',
                    }}
                    type="button"
                  >
                    <span className="text-caption font-medium">{item.label}</span>
                    <span className="font-mono text-caption tabular-nums opacity-90">
                      {hexOf(item.token)}
                    </span>
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
                {ACCENT_SLOTS.map((item) => (
                  <button
                    className="flex ui-state cursor-pointer flex-col items-center gap-1 rounded-sm border border-hairline bg-surface p-1.5 ui-focus"
                    key={item.token}
                    onClick={() => copyToken(item.token)}
                    type="button"
                  >
                    <span
                      className="h-4 w-full rounded-xs"
                      style={{ backgroundColor: `var(${item.token})` }}
                    />
                    <span className="text-caption text-on-surface-muted">{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </SpecimenCard>

          <SpecimenCard
            bodyClassName="p-0"
            importPath="base.css --color-on-surface / --color-code-*"
            title="文字、边界与代码着色"
          >
            <div className="grid grid-cols-1 divide-y divide-hairline sm:grid-cols-2 sm:divide-x">
              {TEXT_BORDER_TOKENS.map((item) => (
                <button
                  className="flex ui-state cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left ui-focus"
                  key={item.token}
                  onClick={() => copyToken(item.token)}
                  type="button"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="size-4 shrink-0 rounded-full border border-hairline"
                      style={{ backgroundColor: `var(${item.token})` }}
                    />
                    <div className="flex min-w-0 flex-col">
                      <span className="text-ui text-on-surface">{item.label}</span>
                      <code className="truncate font-mono text-caption text-on-surface-muted">
                        {item.token}
                      </code>
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-caption text-on-surface-faint tabular-nums">
                    {hexOf(item.token)}
                  </span>
                </button>
              ))}
            </div>
          </SpecimenCard>
        </div>
      </section>

      <section className="flex scroll-mt-20 flex-col gap-6" id="contrast">
        <SectionHeader
          description="实时计算当前主题下 8 组关键前景与背景配对（含 color-mix 透明合成），与 pnpm lint:design 保持同一口径。"
          eyebrow="Accessibility Audit"
          index="02"
          title="实时 WCAG 对比度对账表"
        />

        <SpecimenCard
          bodyClassName="p-0"
          importPath="scripts/check-design-system.mjs"
          title="双主题核心对比度探针"
        >
          <div className="divide-y divide-hairline">
            {CONTRAST_AUDIT.map((pair) => {
              const ratio = ratioOf(pair.fg, pair.bg)
              const passed = ratio !== null && ratio >= pair.min
              return (
                <div
                  className="grid grid-cols-1 items-center gap-3 px-4 py-3 sm:grid-cols-[180px_1fr_110px]"
                  key={pair.label}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-7 w-11 shrink-0 items-center justify-center rounded-xs border border-hairline font-mono text-caption font-medium"
                      style={{
                        backgroundColor: `var(${pair.bg})`,
                        color: `var(${pair.fg})`,
                      }}
                    >
                      Aa
                    </span>
                    <span className="text-ui font-medium text-on-surface">{pair.label}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-caption text-on-surface-muted">
                    <span>{pair.fg}</span>
                    <span className="text-on-surface-faint">on</span>
                    <span>{pair.bg}</span>
                  </div>
                  <div className="flex items-center justify-start gap-2 sm:justify-end">
                    <span className="font-mono text-caption text-on-surface-faint tabular-nums">
                      ≥{pair.min.toFixed(1)}
                    </span>
                    <Tag variant={passed ? 'success' : 'error'}>
                      <span className="font-mono tabular-nums">
                        {ratio !== null ? `${ratio.toFixed(2)}:1` : '...'}
                      </span>
                    </Tag>
                  </div>
                </div>
              )
            })}
          </div>
        </SpecimenCard>
      </section>
    </>
  )
}
