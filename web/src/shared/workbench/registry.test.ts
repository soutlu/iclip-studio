import { describe, expect, it } from 'vitest'
import type { ArtifactEntry } from './artifact'
import { ArtifactRegistry, composeArtifacts } from './registry'

type Min = Partial<ArtifactEntry> & Pick<ArtifactEntry, 'label' | 'match' | 'type'>
const mk = (p: Min): ArtifactEntry => ({
  autoOpen: false,
  component: () => null,
  icon: 'grid',
  title: () => p.label,
  ...p,
})
const shots = mk({
  autoOpen: true,
  empty: '无',
  label: '分镜',
  match: { path: 'video_shot.json' },
  type: 'storyboard',
})
const agent = mk({
  icon: 'agent',
  label: '派活',
  match: { displayKind: 'agent_call' },
  type: 'sub-agent',
})
const ws = mk({
  empty: '无',
  icon: 'folder',
  label: '文件',
  match: { workspace: true },
  type: 'workspace',
})
const editing = mk({
  hiddenWhenReadOnly: true,
  label: '剪辑',
  match: { anyPath: ['video_shot.json', 'film.icml'] },
  type: 'editing',
})
const glob = (pattern: string, type = 'canvas') =>
  mk({
    empty: '无',
    label: '画布',
    match: { pattern },
    title: (s) => (s.kind === 'file' ? s.path : '画布'),
    type,
  })
const regOf = (...entries: ArtifactEntry[]) => {
  const reg = new ArtifactRegistry()
  for (const e of entries) reg.register(e)
  return reg
}
const f = (path: string, version = 1) => ({ path, version })
const matched = (reg: ArtifactRegistry, paths: string[]) =>
  reg
    .matchFiles(paths.map((p) => f(p)))
    .map((a) => `${a.type}:${a.source.kind === 'file' ? a.source.path : ''}`)

describe('ArtifactRegistry', () => {
  it('path/displayKind/workspace/anyPath 匹配与 composeArtifacts 顺序及只读/standing/creatable', () => {
    expect(regOf(shots).matchFiles([f('video_shot.json', 3), f('other.json')])).toMatchObject([
      { id: 'file:video_shot.json', source: { version: 3 }, type: 'storyboard' },
    ])
    expect(
      regOf(agent).matchFrames([
        { display: { kind: 'agent_call' }, toolCallId: 'call_d1', view: 'generic' },
        { display: { kind: 'file_io' }, toolCallId: 'call_r', view: 'generic' },
      ]),
    ).toMatchObject([{ id: 'frame:call_d1', type: 'sub-agent' }])
    expect(regOf(ws).matchWorkspace([f('a.md')])).toMatchObject([
      { id: 'workspace', source: { fileCount: 1 } },
    ])
    expect(regOf(editing).matchAnyPath([f('video_shot.json'), f('film.icml', 2)])).toMatchObject([
      { id: 'editing', source: { paths: ['video_shot.json', 'film.icml'] } },
    ])

    const create = { agentCreatedNotice: '', run: () => Promise.resolve('') }
    const reg = regOf(agent, ws, { ...editing, create }, shots, {
      ...glob('canvas/*.json'),
      create,
    })
    const frames = [{ display: { kind: 'agent_call' }, toolCallId: 'call_f', view: 'generic' }]
    expect(composeArtifacts(reg, [f('video_shot.json')], frames, false).map((a) => a.id)).toEqual([
      'file:video_shot.json',
      'editing',
      'workspace',
      'frame:call_f',
    ])
    expect(composeArtifacts(reg, [f('video_shot.json')], [], true).map((a) => a.id)).toEqual([
      'file:video_shot.json',
      'workspace',
    ])
    expect(reg.standing().map((e) => e.type)).toEqual([
      'workspace',
      'editing',
      'storyboard',
      'canvas',
    ])
    expect(reg.creatable().map((e) => e.type)).toEqual(['editing', 'canvas'])
  })

  it('glob 匹配与优先级、ownerOf 归属及 anyPath.dir 非文档附属语义', () => {
    expect(matched(regOf(glob('canvas/*.json')), ['canvas/a.json', 'canvas/sub/b.json'])).toEqual([
      'canvas:canvas/a.json',
    ])
    expect(
      matched(regOf(glob('canvas/**/*.json')), ['canvas/a.json', 'canvas/x/y/b.json']),
    ).toEqual(['canvas:canvas/a.json', 'canvas:canvas/x/y/b.json'])
    expect(matched(regOf(glob('notes/(v1).md')), ['notes/(v1).md', 'notes/v1.md'])).toEqual([
      'canvas:notes/(v1).md',
    ])

    const anyJson = glob('**/*.json', 'json-view')
    expect(matched(regOf(anyJson, shots), ['video_shot.json', 'frames/a.json'])).toEqual([
      'storyboard:video_shot.json',
      'json-view:frames/a.json',
    ])
    expect(
      matched(regOf(glob('canvas/*', 'first'), glob('**', 'second')), ['canvas/a.json', 'b.json']),
    ).toEqual(['first:canvas/a.json', 'second:b.json'])

    const reg = regOf(
      { ...editing, match: { anyPath: ['edit/index.html', 'film.icml'], dir: 'edit' } },
      anyJson,
      shots,
      ws,
    )
    for (const [path, expected] of [
      ['video_shot.json', { document: true, id: 'file:video_shot.json', type: 'storyboard' }],
      ['frames/a.json', { document: true, id: 'file:frames/a.json', type: 'json-view' }],
      ['film.icml', { document: true, id: 'editing', type: 'editing' }],
      ['edit/beats/a.txt', { document: false, id: 'editing', type: 'editing' }],
    ] as const)
      expect(reg.ownerOf(path)).toMatchObject(expected)
    expect(reg.ownerOf('editing.md')).toBeUndefined()
  })
})
