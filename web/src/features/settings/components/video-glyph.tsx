import { DuoGlyph, type GlyphProps } from '@/shared/icons/duo-glyph'

const FILL = 'final-cut-glyph-fill'

/** 「设置 · 视频模型」头部双色摄像机图标：机身叠加浅色填充，镜头以半透明描边呈现。 */
export function VideoGlyph(props: GlyphProps) {
  return (
    <DuoGlyph {...props}>
      <rect className={FILL} height={12} rx={2.5} width={13} x={2.5} y={6} />
      <rect height={12} rx={2.5} width={13} x={2.5} y={6} />
      <path
        d="m15.5 10.5 4.7-2.9a.5.5 0 0 1 .8.4v8a.5.5 0 0 1-.8.4l-4.7-2.9"
        opacity={0.55}
        strokeWidth={1.5}
      />
    </DuoGlyph>
  )
}
