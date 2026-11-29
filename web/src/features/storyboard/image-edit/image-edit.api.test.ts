import { describe, expect, it } from 'vitest'
import { compileEditRequest, restoreEditParts } from './image-edit.api'
import type { EditDraftPart } from './image-edit-types'

const u = (n: string) => `https://cdn.test/${n}.png`
const [BASE, ANN, JKT, SHOE] = [u('frame'), u('annotated'), u('jacket'), u('shoe')]
const NOTE = '\n图中的编号和圈选只表示位置，输出干净的图片，不保留标注。'
const t = (text: string): EditDraftPart => ({ kind: 'text', text })
const img = (url: string, name = 'x.png'): EditDraftPart => ({ kind: 'image', name, url })
const mk = (id: string, number: number): EditDraftPart => ({ kind: 'annotation', id, number })
const num = (id: string) => ({ a1: 3, a2: 2 })[id]
const compile = (parts: EditDraftPart[], annotatedUrl?: string) =>
  compileEditRequest(parts, { annotatedUrl, baseUrl: BASE, numberOf: num })
const restore = (prompt: string, referenceImageUrls: string[]) =>
  restoreEditParts({ prompt, referenceImageUrls }, BASE)

describe('image-edit.api', () => {
  it('compileEditRequest 编排底图/标注图与去重编号，失效标注抛错', () => {
    expect(compile([t('换'), img(JKT), t('和'), img(SHOE)])).toEqual({
      prompt: '换@图片2和@图片3',
      referenceImageUrls: [BASE, JKT, SHOE],
    })
    expect(compile([t('把'), mk('a1', 1), t('换'), img(JKT)], ANN)).toEqual({
      prompt: `把@标注3换@图片2${NOTE}`,
      referenceImageUrls: [ANN, JKT],
    })
    expect(compile([t('保'), img(BASE, '帧 @1'), t('参'), img(SHOE)])).toEqual({
      prompt: '保@图片1参@图片2',
      referenceImageUrls: [BASE, SHOE],
    })
    expect(compile([mk('a2', 2), t('外'), img(BASE, '编辑底图')], ANN)).toEqual({
      prompt: `@标注2外@图片1${NOTE}`,
      referenceImageUrls: [ANN],
    })
    expect(compile([img(JKT), t('与'), img(SHOE), t('再'), img(JKT)])).toEqual({
      prompt: '@图片2与@图片3再@图片2',
      referenceImageUrls: [BASE, JKT, SHOE],
    })
    expect(() => compile([mk('a1', 1)])).toThrow()
    expect(() => compile([mk('gone', 4)], ANN)).toThrow()
  })

  it('restoreEditParts 还原图文/标注/越界/旧图并往返一致', () => {
    const p1 = restore('保@图片1参@图片2', [BASE, SHOE])
    expect(p1).toEqual([t('保'), img(BASE, '编辑底图'), t('参'), img(SHOE, 'shoe.png')])
    expect(restore(`把@标注1换@图片2${NOTE}`, [ANN, JKT])).toEqual([
      t('把@标注1换'),
      img(JKT, 'jacket.png'),
    ])
    expect(restore('参考@图片9', [BASE])).toEqual([t('参考@图片9')])
    const legacy = restore('换背景', [JKT, BASE, SHOE])
    expect(legacy).toEqual([t('换背景'), img(JKT, 'jacket.png'), img(SHOE, 'shoe.png')])
    const req = { prompt: '换@图片2参@图片3', referenceImageUrls: [BASE, JKT, SHOE] }
    expect(compile(restore(req.prompt, req.referenceImageUrls))).toEqual(req)
  })
})
