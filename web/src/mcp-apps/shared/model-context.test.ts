import { describe, expect, it } from 'vitest'
import {
  changesRequestedLine,
  deliveryAcceptedLine,
  draftDeletedLine,
  draftSavedLine,
  draftSubmittedLine,
  modelContextText,
  withResult,
} from './model-context'

describe('同步给模型的操作结果', () => {
  it('修改草稿按表单顺序写改动项，清空的写未填', () => {
    expect(
      draftSavedLine(10031, {
        business_line: 'JF',
        deadline: '2026-12-30',
        description: '开场给鞋面特写',
        duration_seconds: null,
        platform: null,
        products: [
          { color: 'BLACK', style_no: 'A1001' },
          { color: '不限颜色', style_no: 'B2002' },
        ],
        reference_urls: ['https://a.example.test/1', 'https://a.example.test/2'],
      }),
    ).toBe(
      '#10031 已修改：商品 A1001 BLACK、B2002 不限颜色，业务线 JF，期望交付日 2026-12-30，' +
        '需求描述「开场给鞋面特写」，使用平台 未填，视频时长 未填，参考链接 2 条',
    )
  })

  it('长的描述和修改意见只写前 40 个字', () => {
    expect(draftSavedLine(1, { description: '一'.repeat(41) })).toBe(
      `#1 已修改：需求描述「${'一'.repeat(40)}…」`,
    )
    expect(changesRequestedLine(2, 1, '二'.repeat(40))).toBe(
      `#2 第 1 版已提修改意见：${'二'.repeat(40)}`,
    )
  })

  it('一张单一行，同一张单只留最新结果，按最近操作的先后排', () => {
    let lines: ReadonlyMap<number, string> = new Map()
    lines = withResult(lines, 10031, draftSavedLine(10031, { deadline: '2026-12-30' }))
    lines = withResult(lines, 10032, draftDeletedLine(10032))
    lines = withResult(
      lines,
      10031,
      draftSubmittedLine({ number: 10031, stage_label: '待认领', title: '20261230_A1001_10031' }),
    )
    lines = withResult(lines, 10021, deliveryAcceptedLine(10021, 2))
    expect(modelContextText(lines)).toBe(
      [
        '用户在卡片上完成了以下操作：',
        '#10032 已删除',
        '#10031 已提交，标题 20261230_A1001_10031，状态 待认领',
        '#10021 第 2 版已验收',
      ].join('\n'),
    )
  })
})
