import { useState } from 'react'
import { Input } from '@/shared/ui/field'
import { SectionHeader, SpecimenCard } from './specimen-chrome'

const TYPE_SCALE: Array<{
  name: string
  spec: string
  role: string
  className: string
}> = [
  {
    name: 'display',
    spec: '57 / 64',
    role: '大屏展示标题',
    className: 'text-display font-semibold',
  },
  {
    name: 'display-sm',
    spec: '45 / 52',
    role: '紧凑 Hero 标题',
    className: 'text-display-sm font-semibold',
  },
  {
    name: 'headline-lg',
    spec: '32 / 40',
    role: '品牌字标与画布大字',
    className: 'text-headline-lg font-semibold',
  },
  {
    name: 'headline',
    spec: '28 / 36',
    role: '页面主标题',
    className: 'text-headline font-semibold',
  },
  {
    name: 'title-lg',
    spec: '22 / 28',
    role: '弹窗头与分区主标',
    className: 'text-title-lg font-medium',
  },
  { name: 'title', spec: '16 / 24', role: '卡片标题与小节标', className: 'text-title font-medium' },
  { name: 'body', spec: '14 / 20', role: '正文与常规控件', className: 'text-body' },
  { name: 'ui', spec: '13 / 18', role: '工作台与属性面板', className: 'text-ui' },
  { name: 'body-sm', spec: '12 / 16', role: '辅助说明与时间戳', className: 'text-body-sm' },
  { name: 'label', spec: '12 / 16', role: '标签与元数据', className: 'text-label font-medium' },
  { name: 'caption', spec: '11 / 16', role: '全站最小刻度与角标', className: 'text-caption' },
]

const ELEVATIONS: Array<{ name: string; usage: string; className: string }> = [
  {
    name: 'shadow-control-well',
    usage: '凹陷控件槽',
    className: 'bg-control-well shadow-control-well',
  },
  { name: 'shadow-card', usage: '常规浮起卡片', className: 'bg-card shadow-card' },
  { name: 'shadow-1', usage: '轻度海拔层', className: 'bg-card shadow-1' },
  { name: 'shadow-2', usage: '提示与菜单浮层', className: 'bg-card shadow-2' },
  { name: 'shadow-3', usage: '模态弹窗层', className: 'bg-card shadow-3' },
  { name: 'shadow-panel', usage: '工作台侧栏', className: 'bg-card shadow-panel' },
  { name: 'shadow-float', usage: '悬浮工具条', className: 'bg-card shadow-float' },
]

const RADII: Array<{ name: string; spec: string; className: string }> = [
  { name: 'rounded-xs', spec: '4px', className: 'rounded-xs' },
  { name: 'rounded-sm', spec: '8px', className: 'rounded-sm' },
  { name: 'rounded-control', spec: '12px', className: 'rounded-control' },
  { name: 'rounded-lg', spec: '16px', className: 'rounded-lg' },
  { name: 'rounded-panel', spec: '20px', className: 'rounded-panel' },
  { name: 'rounded-2xl', spec: '28px', className: 'rounded-2xl' },
  { name: 'rounded-full', spec: '9999px', className: 'rounded-full' },
]

export function ScaleSections() {
  const [sampleText, setSampleText] = useState('影像创作工作台 · 01:24:08 · MiSans 400 / 500 / 600')

  return (
    <section className="flex scroll-mt-20 flex-col gap-6" id="typography">
      <SectionHeader
        description="字阶清空了 Tailwind 默认档，仅保留受控的 11 级排版标尺与海拔圆角。"
        eyebrow="Typography & Spatial Scale"
        index="03"
        title="排版字阶、海拔与圆角"
      />

      <SpecimenCard
        bodyClassName="p-0"
        importPath="globals.css @theme"
        title="实时字阶标本（可编辑预览文案）"
        toolbar={
          <Input
            aria-label="自定义字阶预览文案"
            onChange={(event) => setSampleText(event.target.value)}
            placeholder="输入自定义预览文字"
            value={sampleText}
            wrapperClassName="w-64 sm:w-80"
          />
        }
      >
        <div className="divide-y divide-hairline">
          {TYPE_SCALE.map((item) => (
            <div
              className="grid grid-cols-1 items-baseline gap-2 px-5 py-3.5 md:grid-cols-[176px_1fr]"
              key={item.name}
            >
              <div className="flex flex-col gap-0.5">
                <code className="font-mono text-label font-medium text-on-surface">
                  text-{item.name}
                </code>
                <span className="font-mono text-caption text-on-surface-muted tabular-nums">
                  {item.spec} · {item.role}
                </span>
              </div>
              <p className={`truncate text-on-surface ${item.className}`}>
                {sampleText || '影像创作工作台'}
              </p>
            </div>
          ))}
        </div>
      </SpecimenCard>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <SpecimenCard dotGrid importPath="base.css --shadow-*" title="海拔材质与投影层级">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {ELEVATIONS.map((item) => (
              <div
                className={`flex h-24 flex-col items-start justify-between rounded-md border border-hairline p-3 ${item.className}`}
                key={item.name}
              >
                <span className="text-caption text-on-surface-muted">{item.usage}</span>
                <code className="font-mono text-caption font-medium text-on-surface">
                  {item.name}
                </code>
              </div>
            ))}
          </div>
        </SpecimenCard>

        <SpecimenCard dotGrid importPath="globals.css --radius-*" title="圆角标尺">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {RADII.map((item) => (
              <div className="flex flex-col items-start gap-2" key={item.name}>
                <div
                  className={`flex h-16 w-full items-center justify-center border border-outline-variant bg-card font-mono text-caption text-on-surface-muted tabular-nums ${item.className}`}
                >
                  {item.spec}
                </div>
                <code className="font-mono text-caption text-on-surface">{item.name}</code>
              </div>
            ))}
          </div>
        </SpecimenCard>
      </div>
    </section>
  )
}
