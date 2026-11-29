import { describe, expect, it } from 'vitest'
import * as G from './annotation-geometry'
import type { ImageAnnotation } from './image-edit-types'

const pt = (x: number, y: number) => ({ x, y })
const pts = (xs: readonly { x: number; y: number }[]) => xs.map((p) => `${p.x},${p.y}`).join(' ')
const rect: ImageAnnotation = {
  id: 'j',
  number: 3,
  kind: 'rectangle',
  points: [pt(0.2, 0.3), pt(0.6, 0.8)],
}

describe('annotation-geometry', () => {
  it('imagePoint 排除留白、支持夹紧且缩放一致', () => {
    const vp = { left: 100, top: 50, width: 800, height: 600 }
    const tall = { width: 400, height: 800 }
    expect(G.imagePoint(pt(500, 350), vp, tall)).toEqual(pt(0.5, 0.5))
    expect(G.imagePoint(pt(120, 350), vp, tall)).toBeNull()
    expect(G.imagePoint(pt(120, 900), vp, tall, true)).toEqual(pt(0, 1))
    const land = { width: 1600, height: 800 }
    const box = (s: number) => ({ left: 0, top: 0, width: s, height: s })
    expect(G.imagePoint(pt(200, 300), box(800), land)).toEqual(pt(0.25, 0.25))
    expect(G.imagePoint(pt(100, 150), box(400), land)).toEqual(pt(0.25, 0.25))
  })

  it('移动、缩放、句柄与可用性覆盖各类标注', () => {
    const moved = G.moveAnnotation(rect, pt(1, -1)).points
    expect(moved[0]?.x).toBeCloseTo(0.6)
    expect([moved[0]?.y, moved[1], rect.points[0]]).toEqual([0, pt(1, 0.5), pt(0.2, 0.3)])
    expect(pts(G.resizeAnnotation(rect, 0, pt(0.9, 1)).points)).toBe('0.9,1 0.6,0.8')

    const ellipse: ImageAnnotation = { ...rect, kind: 'ellipse' }
    expect(pts(G.annotationHandles(ellipse))).toBe('0.4,0.3 0.6,0.55 0.4,0.8 0.2,0.55')
    expect(pts(G.resizeAnnotation(ellipse, 1, pt(0.9, 0)).points)).toBe('0.2,0.3 0.9,0.8')
    expect(pts(G.resizeAnnotation({ ...rect, kind: 'arrow' }, 1, pt(1.2, -1)).points)).toBe(
      '0.2,0.3 1,0',
    )
    const pen: ImageAnnotation = {
      ...rect,
      kind: 'pen',
      points: [pt(0.2, 0.2), pt(0.4, 0.3), pt(0.6, 0.6)],
    }
    const point: ImageAnnotation = { ...rect, kind: 'point', points: [pt(0.5, 0.5)] }
    expect(G.resizeAnnotation(pen, 2, pt(1, 1))).toBe(pen)
    expect(G.resizeAnnotation(point, 0, pt(1, 1))).toBe(point)
    expect([
      G.annotationHandles(pen),
      G.annotationHandles(point),
      G.isUsableAnnotation(point),
    ]).toEqual([[], [], true])
    for (const kind of ['rectangle', 'ellipse', 'arrow', 'pen'] as const)
      expect(G.isUsableAnnotation({ ...rect, kind, points: [pt(0.4, 0.4), pt(0.4, 0.4)] })).toBe(
        false,
      )
  })

  it('annotationVisual 屏幕尺寸、点连线与图形锚点', () => {
    const v = G.annotationVisual(rect, { width: 1000, height: 2000 }, 2)
    expect([v.left, v.top, v.height, v.anchor]).toEqual([200, 600, 1000, pt(200, 600)])
    expect(v.width).toBeCloseTo(400)
    expect([
      v.label.width / 2,
      v.label.fontSize / 2,
      (2 * v.targetRadius + v.strokeWidth + v.haloWidth) / 2,
    ]).toEqual([20, 14, 24])
    const dot = (p: { x: number; y: number }): ImageAnnotation => ({
      ...rect,
      kind: 'point',
      points: [p],
    })
    const pv = G.annotationVisual(dot(pt(0.5, 0.5)), { width: 1000, height: 800 }, 2)
    expect(pv.connector).toEqual({ start: pt(500, 376), end: pt(500, 362.5) })
    for (const corner of [pt(0, 0), pt(1, 0), pt(0, 1), pt(1, 1)]) {
      const c = G.annotationVisual(dot(corner), { width: 600, height: 800 })
      const { x, y, width: w, height: h } = c.label
      expect(x - w / 2 >= 0 && y - h / 2 >= 0 && x + w / 2 <= 600 && y + h / 2 <= 800).toBe(true)
      const [sx, sy] = [c.connector.start.x - c.anchor.x, c.connector.start.y - c.anchor.y]
      const [ex, ey] = [c.connector.end.x - c.anchor.x, c.connector.end.y - c.anchor.y]
      expect(Math.hypot(sx, sy)).toBeCloseTo(c.targetRadius + (c.strokeWidth + c.haloWidth) / 2)
      expect(sx * ey - sy * ex).toBeCloseTo(0)
    }
    const sq = { width: 1000, height: 1000 }
    const penV = G.annotationVisual(
      { ...rect, kind: 'pen', points: [pt(0.8, 0.6), pt(0.2, 0.1), pt(0.5, 0.4)] },
      sq,
    )
    expect(penV.anchor).toEqual(pt(800, 600))
    expect(penV.penPath).toBe('M 800 600 Q 200 100 350 250 L 500 400')
    expect(G.annotationVisual({ ...rect, kind: 'arrow' }, sq).anchor).toEqual(pt(200, 300))
    expect(G.annotationVisual({ ...rect, kind: 'ellipse' }, sq).anchor).toEqual(pt(400, 300))
  })

  it('placeAnnotationToolbar 避让、翻转、贴边夹紧与窄屏收窄', () => {
    const vp = { width: 800, height: 600 }
    const image = { width: 400, height: 300, scale: 2 }
    const lbl = (x: number, y: number) => ({ x, y, width: 20, height: 20 })
    const sel = { top: 100, height: 50, label: lbl(100, 90) }
    const place = (selected = sel, labels = [selected.label], viewport = vp) =>
      G.placeAnnotationToolbar({ viewport, image, selected, labels })
    expect(place()).toEqual({ left: 80, top: 100, width: 240 })
    expect(place({ top: 10, height: 50, label: lbl(100, 20) }).top).toBe(132)
    expect(place(sel, [sel.label, lbl(100, 55)]).top).toBe(30)
    const crowded = [sel.label, lbl(100, 40), lbl(100, 160)]
    const below = place(sel, crowded)
    expect(below.top).toBe(348)
    for (const b of crowded)
      expect(
        below.left < (b.x + 10) * 2 &&
          below.left + below.width > (b.x - 10) * 2 &&
          below.top < (b.y + 10) * 2 &&
          below.top + 44 > (b.y - 10) * 2,
      ).toBe(false)
    expect(place({ top: 10, height: 290, label: lbl(100, 20) }).top).toBe(548)
    expect(place({ ...sel, label: lbl(5, 90) }, []).left).toBe(8)
    expect(place({ ...sel, label: lbl(395, 90) }, []).left).toBe(552)
    expect(place(sel, [], { width: 200, height: 600 })).toMatchObject({ left: 8, width: 184 })
  })
})
