import { describe, expect, it } from 'vitest'
import { referenceOf } from '@/features/tasks/task-form'
import drafts from '../../../../contract/mcp-views/drafts.json'
import { type DraftView, draftsViewSchema } from '../shared/views'
import { draftChangesOf, formOfDraft } from './draft-form'

const DRAFTS = draftsViewSchema.parse(drafts).drafts
const draftOf = (number: number): DraftView => {
  const found = DRAFTS.find((draft) => draft.number === number)
  if (found === undefined) throw new Error(`样例里没有 #${number}`)
  return found
}

describe('表单到 update_video_task_draft 的 changes', () => {
  it('没改动时为空', () => {
    for (const draft of DRAFTS) expect(draftChangesOf(draft, formOfDraft(draft))).toEqual({})
  })

  it('只带改动过的字段，标签按界面写法发，平台与时长清空时为 null', () => {
    const draft = draftOf(1205)
    const form = {
      ...formOfDraft(draft),
      businessLine: 'jf' as const,
      deliveryType: 'finished_video' as const,
      description: '  开场给鞋面特写  ',
      duration: '',
      platform: ' ',
      productionMethod: 'live' as const,
    }
    expect(draftChangesOf(draft, form)).toEqual({
      business_line: 'JF',
      delivery_type: '成片',
      description: '开场给鞋面特写',
      duration_seconds: null,
      platform: null,
      production_method: '实拍',
    })
  })

  it('商品的增删与改色发整组，款号转大写', () => {
    const draft = draftOf(1205)
    const form = formOfDraft(draft)
    const [first] = form.products
    if (first === undefined) throw new Error('样例草稿没有商品')
    const products = [
      { ...first, color: 'WHITE' },
      { color: 'GREY', imageUrls: [], key: 'new', styleNo: ' d4004 ' },
    ]
    expect(draftChangesOf(draft, { ...form, products })).toEqual({
      products: [
        { color: 'WHITE', style_no: 'A1001' },
        { color: 'GREY', style_no: 'D4004' },
      ],
    })
  })

  it('参考链接发保留项原来的地址加新地址，链接框里没按回车的也算', () => {
    const draft = draftOf(1205)
    const form = formOfDraft(draft)
    const kept = form.references.filter((reference) => !reference.url.endsWith('/1001'))
    expect(
      draftChangesOf(draft, {
        ...form,
        referenceDraft: 'https://video.example.test/@shop/video/2002',
        references: [...kept, referenceOf('https://video.example.test/@shop/video/2001')],
      }),
    ).toEqual({
      reference_urls: [
        'https://brief.example.test/brief.pdf',
        'https://cdn.example.test/iclip/agent/task-references/ready.mp4',
        'https://video.example.test/@shop/video/1003',
        'https://video.example.test/@shop/video/2001',
        'https://video.example.test/@shop/video/2002',
      ],
    })
  })

  it('选了新的期望交付日才带上', () => {
    const draft = draftOf(1204)
    expect(draftChangesOf(draft, { ...formOfDraft(draft), deadline: '2026-12-30' })).toEqual({
      deadline: '2026-12-30',
    })
  })
})
