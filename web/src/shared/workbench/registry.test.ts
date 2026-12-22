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
const regOf = (...entries: ArtifactEntry[]) => {
  const reg = new ArtifactRegistry()
  for (const e of entries) reg.register(e)
  return reg
}
const f = (path: string, version = 1) => ({ path, version })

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
    const reg = regOf(agent, ws, { ...editing, create }, shots)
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
    expect(reg.standing().map((e) => e.type)).toEqual(['workspace', 'editing', 'storyboard'])
    expect(reg.creatable().map((e) => e.type)).toEqual(['editing'])
  })

  it('ownerOf 归属及 anyPath.dir 非文档附属语义', () => {
    const reg = regOf(
      { ...editing, match: { anyPath: ['edit/index.html', 'film.icml'], dir: 'edit' } },
      shots,
      ws,
    )
    for (const [path, expected] of [
      ['video_shot.json', { document: true, id: 'file:video_shot.json', type: 'storyboard' }],
      ['film.icml', { document: true, id: 'editing', type: 'editing' }],
      ['edit/beats/a.txt', { document: false, id: 'editing', type: 'editing' }],
    ] as const)
      expect(reg.ownerOf(path)).toMatchObject(expected)
    expect(reg.ownerOf('editing.md')).toBeUndefined()
  })
})
