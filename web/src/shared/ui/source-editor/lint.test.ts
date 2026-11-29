import { describe, expect, it } from 'vitest'
import { jsonProblems, markdownProblems } from './lint'

const marked = (text: string, problems: ReturnType<typeof markdownProblems>) =>
  problems.map(({ from, message, to }) => ({ message, text: text.slice(from, to) }))

describe('source-editor lint', () => {
  it('markdownProblems：干净文档不报、全文偏移准确、覆盖表格/链接/代码/加粗规则', () => {
    expect(
      markdownProblems(
        '# 照参考片做新视频\n\n| 镜号 | 景别 |\n| --- | --- |\n| 1 | 特写 |\n\n**画面**：见 [参考片](https://example.com) 与 `shot.json`。',
      ),
    ).toEqual([])

    const multi = '# 标题\n\n正文\n\n[空链接]()'
    expect(markdownProblems(multi)[0]?.from).toBe(multi.indexOf('[空链接]()'))

    for (const [text, mark, message] of [
      [
        '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 |',
        '| 1 | 2 |',
        '表格本行有 2 列，与表头的 3 列不一致',
      ],
      ['| a | b |\n| --- | --- |\n| 1 | 2', '2', '表格本行首尾竖线的写法与其他行不一致'],
      ['见 [参考片]() 的说明', '[参考片]()', '链接地址为空'],
      [
        '见 (参考片)[https://example.com]',
        '(参考片)[https://example.com]',
        '链接的方括号与圆括号顺序颠倒，应写作 [文字](地址)',
      ],
      ['运行 `npm run build `', '`npm run build `', '行内代码的反引号内侧有空格'],
      ['见 [ 参考片 ](https://example.com)', '[ 参考片 ]', '链接文字首尾有空格'],
    ] as const) {
      expect(marked(text, markdownProblems(text))).toEqual([{ message, text: mark }])
    }

    const bold = '这句话里的 ** 加粗 ** 不会生效'
    expect(marked(bold, markdownProblems(bold))).toEqual([
      { message: '加粗或斜体符号内侧有空格，无法生效', text: '** 加' },
      { message: '加粗或斜体符号内侧有空格，无法生效', text: '粗 **' },
    ])
  })

  it('jsonProblems：合法 JSON/空白不报，各类语法错误定位到非零宽区间', () => {
    expect(jsonProblems('{\n  "shots": [1, 2]\n}')).toEqual([])
    expect(jsonProblems('  \n')).toEqual([])

    for (const [text, mark, message] of [
      ['{"a": 1 "b": 2}', '"b"', '此处缺少逗号或结束括号'],
      ['[1 2]', '2', '此处缺少逗号或结束括号'],
      ['{"a": 1,}', '}', '属性名未使用双引号，或此前多一个逗号'],
      ['{"a": "abc', '"abc', '字符串缺少结束引号'],
      ['{"a":', ':', '内容不完整，缺少结束括号'],
      ['{"a": "一\n二"}', '二"', '字符串中含有未转义的换行或控制字符'],
      ["{'a': 1}", "'a'", '格式错误，此处含有无效字符'],
      ['{"a": 1} 多余', '多余', '格式错误，此处含有无效字符'],
      ['{"a": 1', '1', '此处缺少逗号或结束括号'],
    ] as const) {
      const problems = jsonProblems(text)
      expect(marked(text, problems)).toEqual([{ message, text: mark }])
      for (const { from, to } of problems) expect(to).toBeGreaterThan(from)
    }
  })
})
