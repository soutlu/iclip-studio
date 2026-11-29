import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArtifactRegistry, WorkbenchRegistryProvider, workspaceQueryKeys } from '@/shared/workbench'
import { putMockWorkspaceFile, seedMockWorkspace } from '@/testing/mocks/workspace'
import { renderWithProviders } from '@/testing/render'
import { WorkspaceFilesPanel } from './workspace-files-panel'

const CID = '4d3a7f8e-1b2c-4d5e-8f90-a1b2c3d4e5f6'
const artifact = {
  id: 'workspace',
  source: { fileCount: 5, kind: 'workspace' },
  title: '文件',
  type: 'workspace',
} as const
const RECT = {
  bottom: 700,
  height: 700,
  left: 0,
  right: 900,
  top: 0,
  width: 900,
  x: 0,
  y: 0,
} as DOMRect
const widePanel = () => {
  const measure = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.querySelector(':scope > section') === null ? measure.call(this) : RECT
  })
}
afterEach(() => vi.restoreAllMocks())

const renderPanel = (initialPath = `/c/${CID}`, readOnly = false) => {
  const reg = new ArtifactRegistry()
  reg.register({
    autoOpen: true,
    component: () => null,
    icon: 'grid',
    label: '分镜',
    match: { path: 'video_shot.json' },
    title: () => '分镜',
    type: 'storyboard',
  })
  reg.register({
    autoOpen: false,
    component: () => null,
    hiddenWhenReadOnly: true,
    icon: 'film',
    label: 'final-cut',
    match: { anyPath: ['final-cut/index.html'], dir: 'final-cut' },
    title: () => 'final-cut',
    type: 'final-cut',
  })
  return renderWithProviders(
    <WorkbenchRegistryProvider registry={reg}>
      <WorkspaceFilesPanel artifact={artifact} conversationId={CID} readOnly={readOnly} />
    </WorkbenchRegistryProvider>,
    { initialPath },
  )
}
const treeLabels = (tree: HTMLElement) =>
  within(tree)
    .getAllByRole('treeitem')
    .map((i) => i.getAttribute('aria-label'))
const row = (name: string) => screen.findByRole('treeitem', { name })
const btn = (name: string) => screen.getByRole('button', { name })
const qBtn = (name: string) => screen.queryByRole('button', { name })

describe('WorkspaceFilesPanel', () => {
  it('目录树排序、路径筛选、键盘折展与窄屏进出阅读页恢复焦点', async () => {
    const user = userEvent.setup()
    seedMockWorkspace(CID)
    const { router, unmount } = await renderPanel()
    const tree = await screen.findByRole('tree', { name: '文件目录' })

    await waitFor(() =>
      expect(treeLabels(tree)).toEqual([
        'frames',
        'extraction.json',
        'video',
        'night-city-timelapse-9a3f2c1d.md',
        'storyboard.md',
        'video_shot.json',
        '口播文案.txt',
      ]),
    )
    const filter = screen.getByRole('textbox', { name: '筛选文件' })
    fireEvent.change(filter, { target: { value: 'JSON' } })
    await waitFor(() =>
      expect(treeLabels(tree)).toEqual(['frames', 'extraction.json', 'video_shot.json']),
    )
    fireEvent.change(filter, { target: { value: '没有' } })
    expect(await screen.findByText('暂无匹配的文件')).toBeVisible()
    fireEvent.change(filter, { target: { value: '' } })

    ;(await row('frames')).focus()
    await user.keyboard('{ArrowLeft}')
    expect(await row('frames')).toHaveAttribute('aria-expanded', 'false')
    await user.keyboard('{ArrowRight}{ArrowDown}')
    await waitFor(async () => expect(await row('extraction.json')).toHaveFocus())
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { name: 'frames/extraction.json' })).toBeVisible()
    expect(router.state.location.search).toMatchObject({ file: 'frames/extraction.json' })

    await user.click(btn('返回文件列表'))
    const last = await row('extraction.json')
    expect(last).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(last).toHaveFocus())
    expect(router.state.location.search).not.toHaveProperty('file')
    unmount()

    await renderPanel(`/c/${CID}?file=gone.md`)
    expect(await screen.findByText('该文件已不存在')).toBeVisible()
  })

  it('宽屏默认选中首文件或 final-cut 主文件，切换、复制原文与产物直达入口受权限约束', async () => {
    const user = userEvent.setup()
    widePanel()
    seedMockWorkspace(CID)
    putMockWorkspaceFile(CID, 'final-cut/locales/en.json', '{}')
    const first = await renderPanel()
    const preview = within(await screen.findByRole('region', { name: '文件预览' }))
    expect(await preview.findByRole('heading', { name: 'storyboard.md' })).toBeVisible()
    await user.click(await row('口播文案.txt'))
    expect(await preview.findByText(/开场：周末的早上/)).toBeVisible()
    await user.click(btn('复制原文'))
    await expect(navigator.clipboard.readText()).resolves.toMatch(/^开场：周末的早上/)

    await user.click(await row('video_shot.json'))
    await user.click(await screen.findByRole('button', { name: '打开分镜' }))
    expect(first.router.state.location.search).toMatchObject({ artifact: 'file:video_shot.json' })
    await user.click(await row('en.json'))
    expect(qBtn('打开 final-cut')).toBeNull()
    first.unmount()

    putMockWorkspaceFile(CID, 'final-cut/index.html', '<!doctype html>')
    const writable = await renderPanel()
    expect(await screen.findByRole('heading', { name: 'final-cut/index.html' })).toBeVisible()
    await user.click(await screen.findByRole('button', { name: '打开 final-cut' }))
    expect(writable.router.state.location.search).toMatchObject({ artifact: 'final-cut' })
    writable.unmount()

    await renderPanel(`/c/${CID}?file=final-cut/index.html`, true)
    expect(await screen.findByRole('heading', { name: 'final-cut/index.html' })).toBeVisible()
    expect(qBtn('打开 final-cut')).toBeNull()
  })

  it('JSON 格式化与折叠展开、损坏回退及文件被删同步提示', async () => {
    const user = userEvent.setup()
    widePanel()
    seedMockWorkspace(CID)
    putMockWorkspaceFile(CID, 'notes/compact.json', '{"shots":[{"id":"s1"}],"fps":5}')
    putMockWorkspaceFile(CID, 'broken.json', '{"shots": [')
    const { queryClient } = await renderPanel(`/c/${CID}?file=notes/compact.json`)

    const source = await screen.findByRole('textbox', { name: '文件内容' })
    await user.click(btn('全部收起'))
    expect(source).not.toHaveTextContent('"id": "s1"')
    expect(source).toHaveTextContent('"fps": 5')
    await user.click(await screen.findByRole('button', { name: '全部展开' }))
    expect(source).toHaveTextContent('"id": "s1"')

    await user.click(await row('broken.json'))
    expect(await screen.findByText('JSON 格式有误，已按原文显示')).toBeVisible()
    seedMockWorkspace(CID)
    putMockWorkspaceFile(CID, 'notes/final.md', '## 定稿')
    await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all(CID) })
    expect(await row('final.md')).toBeVisible()
    expect(await screen.findByText('该文件已不存在')).toBeVisible()
  })
})
