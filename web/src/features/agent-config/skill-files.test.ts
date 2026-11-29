import { describe, expect, it } from 'vitest'
import {
  readDescription,
  referencePath,
  skillBody,
  sortSkillPaths,
  withDescription,
  withSkillBody,
} from './skill-files'

const SRC = '---\nname: director\ndescription: 原说明。\nlicense: MIT\n---\n\n# 标题\n\n正文'

describe('skill-files', () => {
  it('readDescription 与 withDescription 读写 YAML 写法、尾空格与 CRLF', () => {
    for (const [f, want] of [
      ['description: 原说明。', '原说明。'],
      ['description: 拆解 # 注释', '拆解'],
      ['description: "A：\\"B\\"\\nC"', 'A："B"\nC'],
      ["description: 'It''s ok'", "It's ok"],
      ['description: L1\n  L2', 'L1 L2'],
      ['description: >-\n  L1\n  L2\n\n  P2', 'L1 L2\nP2'],
      ['description: |\n  L1\n  L2', 'L1\nL2'],
    ] as const) {
      expect(readDescription(`---\nname: a\n${f}\nlicense: MIT\n---\n\n# T`)).toBe(want)
    }
    expect(readDescription('# 正文')).toBeNull()
    expect(readDescription('---\nname: a\n---\n')).toBeNull()
    expect(readDescription(withDescription(SRC, '带: 冒号 ', 'director'))).toBe('带: 冒号 ')
    expect(
      withDescription(
        '---\nname: a\ndescription: >\n  旧\n  行\nlicense: MIT\n---\n正文',
        '新',
        'a',
      ),
    ).toContain('description: "新"\nlicense: MIT')
    expect(withDescription('---\r\nname: a\r\n---\r\n正文', '说明', 'a')).toBe(
      '---\r\nname: a\r\ndescription: "说明"\r\n---\r\n正文',
    )
    const added = withDescription('\n# 标题\n', '说明', 'adapt')
    expect(added).toBe('---\nname: adapt\ndescription: "说明"\n---\n\n# 标题\n')
    expect(skillBody(added)).toBe('# 标题\n')
  })

  it('skillBody 往返、referencePath 校验与 sortSkillPaths 排序', () => {
    const updated = withSkillBody(SRC, '# 新\n\n改过')
    expect(readDescription(updated)).toBe('原说明。')
    expect(skillBody(updated)).toBe('# 新\n\n改过')
    for (const body of ['\n\n# T', '', '# T\r\n']) {
      expect(skillBody(withSkillBody(SRC, body))).toBe(body)
      expect(skillBody(withSkillBody(SRC.replaceAll('\n', '\r\n'), body))).toBe(body)
    }
    expect(withSkillBody('# T', '# N')).toBe('# N')
    const existing = ['SKILL.md', 'references/brief.md', 'references/sub/shots.json']
    expect(referencePath('  sub/notes.txt ', existing)).toEqual({
      path: 'references/sub/notes.txt',
    })
    expect(referencePath('brief.md', existing, 'references/brief.md')).toEqual({
      path: 'references/brief.md',
    })
    for (const bad of [
      '',
      'a\nb.md',
      '/etc/a.md',
      'sub\\a.md',
      '../a.md',
      'sub//a.md',
      'brief.md',
    ]) {
      expect('error' in referencePath(bad, existing)).toBe(true)
    }
    expect(sortSkillPaths(['references/b.md', 'SKILL.md', 'references/a.json'])).toEqual([
      'SKILL.md',
      'references/a.json',
      'references/b.md',
    ])
  })
})
