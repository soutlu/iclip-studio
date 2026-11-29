import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/client'
import { Toaster, toast } from '@/shared/ui/toast'
import { addMockConversation } from '@/testing/mocks/conversations'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import type { ArtifactCreate, ArtifactEntry, ArtifactRendererProps } from './artifact'
import { useOpenArtifact } from './artifact-search'
import { ArtifactRegistry } from './registry'
import { useWorkbenchOpenRequest } from './use-workbench-open-request'
import { WorkbenchHeaderActions } from './workbench-header-actions'
import { WorkbenchHost } from './workbench-host'
import type { WorkbenchLayout } from './workbench-layout-context'
import { WorkbenchLayoutProvider } from './workbench-layout-provider'
import { WorkbenchRegistryProvider } from './workbench-registry-provider'

const CID = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
const OTHER_UID = '7d3e2f1a-0b9c-4d8e-8f7a-6b5c4d3e2f1a'
const EDIT_MAIN = 'edit/index.html'
const DELEGATE_URL = `/c/${CID}?artifact=frame:call_t2_delegate`

const Painted = ({ artifact, readOnly }: ArtifactRendererProps) => (
  <p>
    画着{artifact.title}
    {readOnly ? '（只读）' : ''}
  </p>
)
const WithAction = (p: ArtifactRendererProps) => (
  <>
    <Painted {...p} />
    <WorkbenchHeaderActions>
      <button type="button">页签操作</button>
    </WorkbenchHeaderActions>
  </>
)
const mk = (
  p: Partial<ArtifactEntry> & Pick<ArtifactEntry, 'label' | 'match' | 'type'>,
): ArtifactEntry => ({
  autoOpen: false,
  component: Painted,
  icon: 'grid',
  title: () => p.label,
  ...p,
})
const shots = mk({
  autoOpen: true,
  empty: '暂无',
  label: '分镜',
  match: { path: 'video_shot.json' },
  type: 'storyboard',
})
const ws = mk({
  empty: '暂无',
  icon: 'folder',
  label: '文件',
  match: { workspace: true },
  type: 'workspace',
})
const agent = mk({
  icon: 'agent',
  label: '委派任务',
  match: { displayKind: 'agent_call' },
  title: () => '委派任务 · 拆解',
  type: 'sub-agent',
})
const script = mk({ icon: 'video', label: '剧本', match: { path: 'script.md' }, type: 'script' })
const canvas = mk({
  empty: '无画布',
  label: '画布',
  match: { pattern: 'canvas/*.canvas.json' },
  title: (s) => `画布 ${s.kind === 'file' ? s.path : ''}`,
  type: 'canvas',
})
const creatable = (run?: ArtifactCreate['run']): ArtifactEntry =>
  mk({
    create: {
      agentCreatedNotice: 'agent 已创建剪辑目录',
      run:
        run ??
        (() => {
          served = [...served, EDIT_MAIN]
          return Promise.resolve(EDIT_MAIN)
        }),
    },
    hiddenWhenReadOnly: true,
    icon: 'film',
    label: '剪辑',
    match: { anyPath: [EDIT_MAIN] },
    type: 'editing',
  })
const regOf = (...entries: ArtifactEntry[]) => {
  const reg = new ArtifactRegistry()
  for (const e of entries) reg.register(e)
  return reg
}

let served: string[] = []
const serveFiles = (paths: string[]) => {
  served = paths
  server.use(
    http.get('*/api/conversations/:conversationId/workspace/files', () =>
      HttpResponse.json({
        files: served.map((path) => ({
          path,
          sizeBytes: 10,
          updatedAt: '2026-09-01T10:00:00Z',
          version: 1,
        })),
      }),
    ),
  )
}
type LayoutSize = Pick<WorkbenchLayout, 'compact' | 'sideBySide'>
const ROOMY: LayoutSize = { compact: false, sideBySide: true }

function HostShell({ layout }: { layout: LayoutSize }) {
  const [collapsed, setCollapsed] = useState(true)
  const [railSlot, setRailSlot] = useState<HTMLElement | null>(null)
  const onOpen = useCallback<WorkbenchLayout['onOpen']>(() => setCollapsed(false), [])
  const { requestOpen } = useWorkbenchOpenRequest()
  const openArtifact = useOpenArtifact()
  return (
    <WorkbenchLayoutProvider
      layout={{ ...layout, collapsed, onCollapsedChange: setCollapsed, onOpen, railSlot }}
    >
      <button
        onClick={() => {
          requestOpen()
          void openArtifact('file:video_shot.json')
        }}
        type="button"
      >
        从对话查看分镜
      </button>
      {collapsed ? (
        <section aria-label="收起的工作台">
          <button onClick={() => onOpen('explicit')} type="button">
            展开工作台
          </button>
          {layout.compact ? null : <div ref={setRailSlot} />}
        </section>
      ) : layout.compact ? (
        <button onClick={() => setCollapsed(true)} type="button">
          回到对话
        </button>
      ) : null}
      <div hidden={collapsed}>
        <WorkbenchHost conversationId={CID} />
      </div>
      <Toaster />
    </WorkbenchLayoutProvider>
  )
}
const renderHost = (layout: LayoutSize = ROOMY, registry = regOf(shots, ws), initialPath = '/') =>
  renderWithProviders(
    <WorkbenchRegistryProvider registry={registry}>
      <HostShell layout={layout} />
    </WorkbenchRegistryProvider>,
    { initialPath },
  )
const fsEv = (path: string, change: 'created' | 'deleted') => ({
  payload: { changes: [{ change, path }] },
  session_id: CID,
  timestamp: '2026-10-30T08:00:00+00:00',
  type: 'event.fs.changed',
})
const rows = (el: HTMLElement) =>
  within(el)
    .getAllByRole('button')
    .map((b) => b.textContent)
const btn = (name: string | RegExp, root?: HTMLElement) =>
  (root ? within(root) : screen).getByRole('button', { name })
const findBtn = (name: string) => screen.findByRole('button', { name })
const findTab = (name: string) => screen.findByRole('tab', { name, selected: true })

describe('WorkbenchHost', () => {
  afterEach(() =>
    act(() => {
      toast.dismiss()
    }),
  )

  it('选择页：空态灰置、无 empty 按需显示、多模式文件与派活卡按序展示并可打开', async () => {
    const reg = regOf(shots, script, canvas, ws, agent)
    serveFiles([])
    const v1 = await renderHost(ROOMY, reg)
    await userEvent.click(await findBtn('展开工作台'))
    const c1 = await screen.findByRole('navigation', { name: '可打开的产物' })
    expect(rows(c1)).toEqual(['分镜暂无', '画布无画布', '文件暂无', '委派任务 · 拆解'])
    expect(btn(/分镜/, c1)).toHaveAttribute('aria-disabled', 'true')
    v1.unmount()

    serveFiles(['canvas/a.canvas.json', 'video/a.md', 'canvas/b.canvas.json', 'script.md'])
    const v2 = await renderHost(ROOMY, reg)
    await userEvent.click(await findBtn('展开工作台'))
    const c2 = await screen.findByRole('navigation', { name: '可打开的产物' })
    await waitFor(() =>
      expect(rows(c2)).toEqual([
        '分镜暂无',
        '剧本',
        '画布 canvas/a.canvas.json',
        '画布 canvas/b.canvas.json',
        '文件',
        '委派任务 · 拆解',
      ]),
    )
    await userEvent.click(btn('画布 canvas/b.canvas.json', c2))
    expect(await screen.findByText('画着画布 canvas/b.canvas.json')).toBeVisible()
    expect(v2.router.state.location.search).toMatchObject({ artifact: 'file:canvas/b.canvas.json' })
  })

  it('展开态、实时 fs.changed、折叠保活、顶栏页签控件与紧凑布局', async () => {
    serveFiles(['video/a.md'])
    const reg = regOf({ ...shots, component: WithAction }, ws)
    const v1 = await renderHost(ROOMY, reg)
    await findBtn('展开工作台')
    serveFiles(['video/a.md', 'video_shot.json'])
    v1.socket.deliver(fsEv('video_shot.json', 'created'))
    const painted = await screen.findByText('画着分镜')
    expect(screen.getByRole('tabpanel')).not.toContainElement(btn('页签操作'))

    await userEvent.click(btn('折叠工作台'))
    expect(painted).not.toBeVisible()
    await userEvent.click(btn('展开工作台'))
    expect(screen.getByText('画着分镜')).toBe(painted)
    v1.unmount()

    await renderHost({ compact: true, sideBySide: false }, reg)
    const p2 = await screen.findByText('画着分镜')
    expect(p2).not.toBeVisible()
    await userEvent.click(btn('从对话查看分镜'))
    await waitFor(() => expect(p2).toBeVisible())
    expect(screen.queryByRole('button', { name: '折叠工作台' })).toBeNull()
    await userEvent.click(btn('回到对话'))
    expect(p2).not.toBeVisible()
  })

  describe('只读、新建流与临时页签', () => {
    beforeEach(() => loginAs(mockAuthUser))

    it('新建失败/成功、删除/agent 创建、折叠竖条与只读隐藏并拦直达', async () => {
      serveFiles(['video_shot.json', 'video/a.md'])
      let attempt = 0
      let finish = () => {}
      const run = () => {
        attempt += 1
        if (attempt === 1) return Promise.reject(new ApiError(503, '剪辑 新建失败：暂不可用'))
        return new Promise<string>((r) => {
          finish = () => {
            served = [...served, EDIT_MAIN]
            r(EDIT_MAIN)
          }
        })
      }
      const vc = await renderHost(ROOMY, regOf(shots, creatable(run), ws), `/c/${CID}`)
      await screen.findByText('画着分镜')
      await userEvent.click(await findBtn('新建'))
      await userEvent.click(await screen.findByRole('menuitem', { name: '新建 剪辑' }))
      expect(await screen.findByText('剪辑 新建失败：暂不可用')).toBeVisible()

      await userEvent.click(btn('新建'))
      await userEvent.click(await screen.findByRole('menuitem', { name: '新建 剪辑' }))
      expect(await screen.findByRole('status', { name: '正在新建 剪辑' })).toBeVisible()
      finish()
      expect(await findTab('剪辑')).toBeVisible()
      expect(screen.queryByText('agent 已创建剪辑目录')).not.toBeInTheDocument()

      serveFiles(['video_shot.json', 'video/a.md'])
      vc.socket.deliver(fsEv(EDIT_MAIN, 'deleted'))
      expect(await screen.findByText('画着分镜')).toBeVisible()
      await userEvent.click(btn('折叠工作台'))
      expect(btn('新建 剪辑', screen.getByRole('region', { name: '收起的工作台' }))).toBeVisible()
      await userEvent.click(btn('展开工作台'))
      served = [...served, EDIT_MAIN]
      vc.socket.deliver(fsEv(EDIT_MAIN, 'created'))
      expect(await screen.findByText('agent 已创建剪辑目录')).toBeVisible()
      vc.unmount()

      addMockConversation('别人', undefined, OTHER_UID, CID)
      serveFiles(['video_shot.json', EDIT_MAIN])
      await renderHost(ROOMY, regOf(shots, creatable(), ws), `/c/${CID}?artifact=editing`)
      expect(await screen.findByText('画着分镜（只读）')).toBeVisible()
      expect(screen.queryByRole('tab', { name: '剪辑' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '新建' })).not.toBeInTheDocument()
    })

    it('委派任务临时页签：Delete/× 关闭聚焦默认页签，无默认回选择页', async () => {
      const reg = regOf(shots, ws, agent)
      serveFiles(['video_shot.json'])
      const v1 = await renderHost(ROOMY, reg, DELEGATE_URL)
      ;(await findTab('委派任务 · 拆解')).focus()
      await userEvent.keyboard('{Delete}')
      expect(await findTab('分镜')).toHaveFocus()
      v1.unmount()

      serveFiles(['video/a.md'])
      await renderHost(ROOMY, reg, DELEGATE_URL)
      const close = (await findTab('委派任务 · 拆解')).querySelector(
        '[aria-hidden="true"]:has(svg)',
      )
      if (!(close instanceof HTMLElement)) throw new Error('missing close')
      await userEvent.click(close)
      expect(await screen.findByRole('navigation', { name: '可打开的产物' })).toBeVisible()
    })
  })
})
