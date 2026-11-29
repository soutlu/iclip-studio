import { parseAutomation } from '@hyperframes/core/audio-automation'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { audio, host, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  URL_SILENT,
  URL_UNREADABLE,
  WRITE_URL,
  editorRoot,
  openEditor,
  previewPages,
  previewSettled,
  progress,
  quietTakes,
  savedClips,
  savedFilm,
  savedVersion,
  serveGenerations,
  setUpEditorCase,
  shot,
  TAKE_A,
  takes,
  tearDownEditorCase,
  toolbar,
  transport,
  twoVideos,
  waitSaved,
} from '@/testing/final-cut-editor'
import { files } from '@/testing/final-cut-media'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { renderWithProviders } from '@/testing/render'
import { FinalCutEditor } from './final-cut-editor'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 加入素材', () => {
  it('空的 final-cut：播放、进度条、导出置灰并说明原因，没选镜头时按 Enter 提示先选，打开不保存', async () => {
    const user = userEvent.setup()
    await openEditor()
    expect(screen.getByText('final-cut 暂无内容，加入内容后可在此预览')).toBeVisible()
    expect(within(transport()).getByRole('button', { name: '播放' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(progress()).toHaveAttribute('data-disabled')
    expect(within(toolbar()).queryByRole('button', { name: '加入轨道' })).toBeNull()
    editorRoot().focus()
    await user.keyboard('{Enter}')
    expect(
      await screen.findByText('尚未选中镜头，无法加入轨道；请先在「镜头」页签中选中镜头范围'),
    ).toBeVisible()
    const exportButton = screen.getByRole('button', { name: '导出' })
    expect(exportButton).toHaveAttribute('aria-disabled', 'true')
    await user.click(exportButton)
    expect(
      (await screen.findAllByText('final-cut 暂无内容，无法导出；请先加入内容')).length,
    ).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(savedVersion()).toBe(1)
  })

  it('选一个镜头按 Enter：按版本写进主文件，画幅不变，片段的 src 直接写素材片的地址', async () => {
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 2，/))
    await user.keyboard('{Enter}')

    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedFilm()).toContain('data-width="1080" data-height="1920"')
    const [clip] = savedClips()
    expect(clip).toContain(`src="${URL_A}"`)
    expect(clip).not.toContain('data-var-src')
    expect(clip).toMatch(/data-start="0" data-duration="2.5"[^>]* data-media-start="2"/)
    expect(savedVersion()).toBe(2)
    expect(clip).toContain('data-label="A · 镜头 2"')
    expect(within(transport()).getByText('/ 00:02.50')).toBeVisible()
  })

  it('再选别的镜头按 Enter：接在末尾；选几个镜头一次加入时一个镜头一个片段', async () => {
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Shift>}')
    await user.click(await shot(/^出片 A 镜头 2，/))
    await user.keyboard('{/Shift}{Enter}')

    await waitSaved(() => expect(savedClips()).toHaveLength(4))
    // 新加的片段写在根下第一个：后加的在前面
    const [fourth, third] = savedClips()
    expect(third).toMatch(/data-start="3.5" data-duration="2"[^>]* data-media-start="0"/)
    expect(fourth).toMatch(/data-start="5.5" data-duration="2.5"[^>]* data-media-start="2"/)
  })

  it('在两条原作上各点一个镜头：底下显示已选 2 段，点「加入轨道」按面板里的先后首尾相接，加完选区清空', async () => {
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.click(await shot(/^出片 A 镜头 2，/))
    const dock = screen.getByRole('group', { name: '已选 2 段 · 4.0s' })
    expect(dock).toHaveTextContent(/^已选 2 段 · 4\.0s清空加入轨道$/)

    await user.click(within(dock).getByRole('button', { name: '加入轨道' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    // 新加的片段写在根下第一个：后加的在前面
    const [second, first] = savedClips()
    expect(first).toContain(`src="${URL_A}"`)
    expect(first).toMatch(/data-start="0" data-duration="2.5"[^>]* data-media-start="2"/)
    expect(second).toContain(`src="${URL_B}"`)
    expect(second).toMatch(/data-start="2.5" data-duration="1.5"[^>]* data-media-start="0"/)
    expect(screen.queryByRole('group', { name: /^已选/ })).toBeNull()
    expect(await shot(/^出片 A 镜头 2，/)).toHaveAttribute('aria-pressed', 'false')
  })

  it('「清空」去掉所有选区；Esc 先退出素材预览，再按一下清空选区', async () => {
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.click(await shot(/^出片 A 镜头 2，/))
    await user.click(screen.getByRole('button', { name: '清空' }))
    expect(screen.queryByRole('group', { name: /^已选/ })).toBeNull()
    expect(screen.queryByRole('region', { name: /^素材 · / })).toBeNull()

    await user.click(await shot(/^出片 A 镜头 2，/))
    expect(screen.getByRole('region', { name: /^素材 · / })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: /^素材 · / })).toBeNull()
    expect(screen.getByRole('group', { name: '已选 1 段 · 2.5s' })).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: /^已选/ })).toBeNull()
    expect(await shot(/^出片 A 镜头 2，/)).toHaveAttribute('aria-pressed', 'false')
  })

  it('素材确认有声音才写成有声音：没有音轨、读不出有没有音轨时都写成静音', async () => {
    const user = userEvent.setup()
    await openEditor([...takes, ...quietTakes])
    for (const [count, take] of [
      [1, 'A'],
      [2, 'C'],
      [3, 'D'],
    ] as const) {
      await user.click(await shot(new RegExp(`^出片 ${take} 镜头 1，`)))
      await user.keyboard('{Enter}')
      await waitSaved(() => expect(savedClips()).toHaveLength(count))
    }
    const clipOf = (url: string) => savedClips().find((clip) => clip.includes(`src="${url}"`))
    expect(clipOf(URL_A)).toContain(' data-has-audio="true"')
    expect(clipOf(URL_A)).not.toContain('muted')
    for (const url of [URL_SILENT, URL_UNREADABLE]) {
      expect(clipOf(url)).toContain(' muted="true"')
      expect(clipOf(url)).not.toContain('data-has-audio')
    }
  })

  it('撤销退回加之前，重做再加回来；⌘Z 也可以', async () => {
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    await user.click(await shot(/^出片 B 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(3))

    await user.click(within(toolbar()).getByRole('button', { name: '撤销' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    await user.click(within(toolbar()).getByRole('button', { name: '重做' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    await user.keyboard('{Meta>}z{/Meta}')
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
  })

  it('保存被拒：说明原因，可以重新保存', async () => {
    const user = userEvent.setup()
    server.use(
      http.put(
        WRITE_URL,
        () => HttpResponse.json({ detail: '工作区暂时写不进去' }, { status: 503 }),
        { once: true },
      ),
    )
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/工作区暂时写不进去$/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重新保存' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
  })

  it('工程主文件读取失败：说明原因，重试后打开', async () => {
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    server.use(
      http.get(WRITE_URL, () => HttpResponse.json({ detail: '服务暂时不可用' }, { status: 503 }), {
        once: true,
      }),
    )
    serveGenerations(takes)
    await renderWithProviders(<FinalCutEditor conversationId={CONVERSATION} />)
    expect(await screen.findByText(/服务暂时不可用$/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('toolbar', { name: '剪辑工具' })).toBeVisible()
  })
})

describe('final-cut 编辑器 · 「镜头」页签', () => {
  // 镜头组 1：出片 A 有原片（V1）和合成的一版（V2，最新、默认显示），出片 B 只有原片（V1，版本号按出片各自排）；
  // 镜头组 2：出片 A 只有原片
  const URL_A_EDIT = 'https://media.test/take-a-edit.mp4'
  const URL_C = 'https://media.test/take-c.mp4'
  files.set(URL_A_EDIT, { keyframes: [0, 1.5], duration: 3 })
  files.set(URL_C, { keyframes: [0, 1], duration: 2 })
  const records = [
    ...takes,
    makeGenerationJob({
      operation: 'compose',
      createdAt: '2026-09-01T10:10:00Z',
      outputUrl: URL_A_EDIT,
      shotIndex: 1,
      rootJobId: TAKE_A,
      sourceJobId: TAKE_A,
      durationMs: 3000,
    }),
    makeGenerationJob({
      createdAt: '2026-09-01T10:15:00Z',
      outputUrl: URL_C,
      shotIndex: 2,
      durationMs: 2000,
    }),
  ]
  const group = (index: number) => screen.getByRole('group', { name: `镜头组 ${index}` })
  const card = (index: number, take: string) =>
    within(group(index)).getByRole('article', { name: `出片 ${take}` })
  const filterButton = (name: string) =>
    within(screen.getByRole('radiogroup', { name: '素材筛选' })).getByRole('radio', { name })
  const takesIn = (index: number) =>
    within(group(index))
      .getAllByRole('article')
      .map((each) => each.getAttribute('aria-label'))
  // 镜头组 1 出片 A 的原片（没在显示的那版）放在时间线上
  const openWithOriginalInTrack = async () => {
    putMockProjectMain(CONVERSATION, mainFile([video({ src: URL_A, duration: 2_000 })]))
    await openEditor(records)
    await shot(/^出片 A 镜头 1，0\.0–1\.5 秒/)
  }

  it('出片按「全部 / 未用 / 已用」筛，一条不剩的组不显示；不写组数和条数', async () => {
    const user = userEvent.setup()
    await openWithOriginalInTrack()
    expect(screen.queryByText(/\d+ 组 · \d+ 条/)).toBeNull()
    expect(filterButton('全部')).toBeChecked()
    expect(takesIn(1)).toEqual(['出片 A', '出片 B'])
    expect(takesIn(2)).toEqual(['出片 A'])

    await user.click(filterButton('未用'))
    expect(filterButton('未用')).toBeChecked()
    expect(takesIn(1)).toEqual(['出片 B'])
    expect(takesIn(2)).toEqual(['出片 A'])

    await user.click(filterButton('已用'))
    expect(takesIn(1)).toEqual(['出片 A'])
    expect(screen.queryByRole('group', { name: '镜头组 2' })).toBeNull()
  })

  it('没有一条用上时，「已用」下说明暂无', async () => {
    const user = userEvent.setup()
    await openEditor(records)
    await user.click(filterButton('已用'))
    expect(screen.getByText('暂无已用的出片')).toBeVisible()
    expect(screen.queryByRole('group', { name: /^镜头组/ })).toBeNull()
  })

  it('点组头收起这组的出片，组头只有组名；再点展开', async () => {
    const user = userEvent.setup()
    await openWithOriginalInTrack()
    const head = within(group(1)).getByRole('button', { name: /^镜头组 1/ })
    expect(head).toHaveAttribute('aria-expanded', 'true')
    expect(head).toHaveTextContent(/^镜头组 1$/)

    await user.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'false')
    expect(head).toHaveTextContent(/^镜头组 1$/)
    expect(within(group(1)).queryByRole('article')).toBeNull()
    expect(within(group(2)).getByRole('article', { name: '出片 A' })).toBeVisible()

    await user.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'true')
    expect(within(group(1)).getAllByRole('article')).toHaveLength(2)
  })

  it('有几个版本时是一排分段，点一下直接切：没在看的版本用上了时标着，看的这版用上了时常驻「已用」；不写镜头数', async () => {
    const user = userEvent.setup()
    await openWithOriginalInTrack()
    const versions = within(card(1, 'A')).getByRole('radiogroup', { name: '出片 A 的版本' })
    const original = within(versions).getByRole('radio', { name: 'V1 原片，已用' })
    const edited = within(versions).getByRole('radio', { name: 'V2' })
    expect(edited).toBeChecked()
    expect(original).not.toBeChecked()
    expect(within(card(1, 'A')).queryByText('已用')).toBeNull()
    expect(within(card(1, 'A')).getByText('3.0s')).toBeVisible()
    expect(card(1, 'A')).not.toHaveTextContent(/\d+ 镜/)

    await user.click(original)
    expect(original).toBeChecked()
    expect(edited).not.toBeChecked()
    expect(within(card(1, 'A')).getByText('已用')).toBeVisible()
    expect(within(card(1, 'A')).getByText('6.0s')).toBeVisible()
    expect(await shot(/^出片 A 镜头 3，4\.5–6\.0 秒/)).toBeVisible()

    // 只有一个版本时不写版本
    expect(within(card(1, 'B')).queryByRole('radiogroup')).toBeNull()
    expect(within(card(1, 'B')).queryByText('V1')).toBeNull()
    expect(within(card(1, 'B')).queryByText('已用')).toBeNull()
  })

  it('卡片上的「+」把显示着的版本整条接在末尾、一个镜头一个片段，别的出片上的选区不动', async () => {
    const user = userEvent.setup()
    await openWithOriginalInTrack()
    await user.click(await shot(/^出片 A 镜头 1，0\.0–1\.5 秒/))
    await user.click(within(card(1, 'B')).getByRole('button', { name: '整条加入轨道' }))

    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    const added = savedClips().filter((clip) => clip.includes(`src="${URL_B}"`))
    expect(added).toHaveLength(2)
    expect(added.find((clip) => clip.includes('data-label="B · 镜头 1"'))).toMatch(
      /data-start="2" data-duration="1.5"[^>]* data-media-start="0"/,
    )
    expect(added.find((clip) => clip.includes('data-label="B · 镜头 2"'))).toMatch(
      /data-start="3.5" data-duration="1.5"[^>]* data-media-start="1.5"/,
    )
    expect(within(card(1, 'B')).getByText('已用')).toBeVisible()
    expect(screen.getByRole('group', { name: '已选 1 段 · 1.5s' })).toBeVisible()
  })
})

describe('final-cut 编辑器 · 时间线', () => {
  const timeline = () => screen.getByRole('group', { name: '画面 1' })

  it('工程里只有组件或块的片段、没有视频片段：照样能播放', async () => {
    putMockProjectMain(CONVERSATION, mainFile([host()], { width: 720, height: 1280 }))
    await openEditor()
    expect(screen.queryByText('final-cut 暂无内容，加入内容后可在此预览')).toBeNull()
    expect(within(transport()).getByRole('button', { name: '播放' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('空的 final-cut：留一行空的，提示把镜头拖进来', async () => {
    await openEditor()
    expect(within(timeline()).getByText('将「镜头」页签中的镜头拖到此处可加入轨道')).toBeVisible()
    expect(screen.queryByRole('group', { name: '画面 2' })).toBeNull()
  })

  it('final-cut 里的片段排在一行里，行头只有行的图标（名字在无障碍名称里）和开关，不写片段的名字和片段数', async () => {
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          video({ label: 'A · 镜头 2', src: URL_A, duration: 2_000 }),
          video({
            id: 'clip-2',
            label: 'B · 镜头 1',
            src: URL_B,
            start: 2_000,
            duration: 1_500,
          }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    await openEditor()
    const clips = within(timeline()).getAllByRole('group')
    expect(clips.map((clip) => clip.getAttribute('aria-label'))).toEqual([
      'A · 镜头 2，2.0 秒',
      'B · 镜头 1，1.5 秒',
    ])
    const head = screen.getByRole('button', { name: '隐藏画面 1' }).parentElement
    if (head === null) throw new Error('开关不在行头里')
    expect(within(head).getByRole('img', { name: '画面 1' })).toBeVisible()
    // 画面区只有一行：图标旁不带编号
    expect(head).toHaveTextContent(/^$/)
    expect(screen.getByRole('slider', { name: '时间线播放位置' })).toBeEnabled()
  })

  it('两行的 final-cut：行号小的在上面，画面区的行从上往下叫「画面 1」「画面 2」', async () => {
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          video({ label: 'A · 镜头 2', src: URL_A, duration: 2_000, track: 1 }),
          video({
            id: 'clip-2',
            label: 'B · 镜头 1',
            src: URL_B,
            duration: 1_500,
          }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    await openEditor()
    expect(within(timeline()).getByRole('group')).toHaveAccessibleName('B · 镜头 1，1.5 秒')
    expect(
      within(screen.getByRole('group', { name: '画面 2' })).getByRole('group'),
    ).toHaveAccessibleName('A · 镜头 2，2.0 秒')
    expect(screen.getByRole('button', { name: '隐藏画面 2' })).toBeVisible()
    // 同种的行不止一行：行头的图标旁带编号，分得清是哪一行
    expect(screen.getByRole('img', { name: '画面 1' })).toHaveTextContent(/^1$/)
    expect(screen.getByRole('img', { name: '画面 2' })).toHaveTextContent(/^2$/)
  })

  it('声音区只有一行：行叫「配乐」，开关是「静音配乐」，点了换成「取消静音配乐」', async () => {
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ src: URL_A, duration: 2_000 }), audio({ duration: 2_000 })], {
        width: 720,
        height: 1280,
      }),
    )
    const user = userEvent.setup()
    await openEditor()
    expect(
      within(screen.getByRole('group', { name: '配乐' })).getByRole('group'),
    ).toHaveAccessibleName('配乐，2.0 秒')
    await user.click(screen.getByRole('button', { name: '静音配乐' }))
    expect(screen.getByRole('button', { name: '取消静音配乐' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await waitSaved(() => expect(savedFilm()).toContain('data-hidden'))
  })

  it('声音区不止一行：从上往下叫「配乐 1」「配乐 2」', async () => {
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          audio({ duration: 2_000 }),
          audio({ id: 'audio-2', label: '音效', duration: 1_000, track: 1 }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    await openEditor()
    expect(
      within(screen.getByRole('group', { name: '配乐 1' })).getByRole('group'),
    ).toHaveAccessibleName('配乐，2.0 秒')
    expect(
      within(screen.getByRole('group', { name: '配乐 2' })).getByRole('group'),
    ).toHaveAccessibleName('音效，1.0 秒')
    expect(screen.getByRole('button', { name: '静音配乐 2' })).toBeVisible()
  })

  it('点行头的眼睛：这一行的片段一起隐藏，存出的文件带着隐藏标记；再点显示回来', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(screen.getByRole('button', { name: '隐藏画面 1' }))
    expect(
      within(timeline())
        .getAllByRole('group')
        .map((clip) => clip.getAttribute('aria-label')),
    ).toEqual(['A · 镜头 1，2.0 秒，已隐藏', 'A · 镜头 1，1.5 秒，已隐藏'])
    await waitSaved(() => expect(savedFilm().match(/data-hidden=""/g)).toHaveLength(2))

    const eye = screen.getByRole('button', { name: '显示画面 1' })
    expect(eye).toHaveAttribute('aria-pressed', 'false')
    await user.click(eye)
    await waitSaved(() => expect(savedFilm()).not.toContain('data-hidden'))
    expect(screen.getByRole('button', { name: '隐藏画面 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  const clip = (name: RegExp) => within(timeline()).getByRole('button', { name })

  it('点一个片段选中它，按 Delete 删掉：开着波纹编辑，后面的片段往前补上，final-cut 变短', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(clip(/2\.0 秒$/))
    expect(clip(/2\.0 秒$/)).toHaveAttribute('aria-pressed', 'true')
    expect(within(timeline()).getAllByRole('slider')).toHaveLength(2)

    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedClips()[0]).toContain('data-start="0" data-duration="1.5"')
    expect(within(transport()).getByText('/ 00:01.50')).toBeVisible()
    expect(within(timeline()).queryAllByRole('slider')).toHaveLength(0)
  })

  it('关掉波纹编辑再删：后面的片段留在原处', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(within(toolbar()).getByRole('button', { name: '波纹编辑' }))
    expect(within(toolbar()).getByRole('button', { name: '波纹编辑' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await user.click(clip(/2\.0 秒$/))
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(1))
    expect(savedClips()[0]).toContain('data-start="2" data-duration="1.5"')
  })

  it('选中一个片段按 Esc：只取消选中', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(clip(/2\.0 秒$/))
    expect(clip(/2\.0 秒$/)).toHaveAttribute('aria-pressed', 'true')
    await user.keyboard('{Escape}')
    expect(clip(/2\.0 秒$/)).toHaveAttribute('aria-pressed', 'false')
  })

  it('选中以后在把手上按方向键裁剪：裁结尾只改长度，裁开头起点和入点一起动；不超出素材', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(clip(/1\.5 秒$/))
    const end = within(timeline()).getByRole('slider', { name: '裁剪结尾' })
    end.focus()
    await user.keyboard('{ArrowLeft}')
    /** 片段上的起点、时长、入点。 */
    const timed = (start: string, duration: string, mediaStart: string) =>
      new RegExp(
        `data-start="${start}" data-duration="${duration}"[^>]* data-media-start="${mediaStart}"`,
      )
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2', '1.4', '0')))
    // 素材 B 一共 3 秒：再怎么往外拉也只到 3 秒
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2', '3', '0')))

    const start = within(timeline()).getByRole('slider', { name: '裁剪开头' })
    start.focus()
    await user.keyboard('{ArrowRight}')
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2.1', '2.9', '0.1')))
    // 往前裁不能压到前一个片段
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    await waitSaved(() => expect(savedClips()[1]).toMatch(timed('2', '3', '0')))
    expect(within(transport()).getByText('/ 00:05.00')).toBeVisible()
  })

  /** 发给预览页的最后一次跳转（毫秒）。 */
  const lastSeekMs = () => {
    const seek = previewPages.latest().commands.findLast((command) => command.type === 'seek')
    return seek?.type === 'seek' ? seek.ms : undefined
  }
  /**
   * 播放头的竖线量出来在横坐标 `x` 处（默认 0，播放头在 0 秒；测试里一秒 100 像素）。测试里没有排版，竖线量不到
   * 高度时各行上不算按在竖线上。
   */
  const placeLine = (x = 0) =>
    vi.spyOn(screen.getByTestId('timeline-playhead'), 'getBoundingClientRect').mockReturnValue({
      x: x - 1,
      y: 0,
      left: x - 1,
      right: x + 1,
      top: 0,
      bottom: 400,
      width: 2,
      height: 400,
      toJSON: () => ({}),
    })
  /**
   * 在第一个片段的身体上按住穿过它的竖线（播放头在 0 秒），拖到第 `ms` 毫秒处（测试里一秒 100 像素），不松手；
   * 返回松手。
   */
  const dragPlayhead = (ms: number) => {
    placeLine()
    const body = clip(/2\.0 秒$/)
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerMove(body, { pointerId: 1, clientX: ms / 10, clientY: 60 })
    return () => fireEvent.pointerUp(body, { pointerId: 1, clientX: ms / 10, clientY: 60 })
  }

  it('按住播放头拖到片段的边附近：吸到边上，画吸附线，松手后吸附线收起', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    const release = dragPlayhead(2_060)
    expect(screen.getByTestId('snap-guide')).toHaveStyle({ left: '200px' })
    await waitFor(() => expect(lastSeekMs()).toBe(2_000))
    release()
    expect(screen.queryByTestId('snap-guide')).toBeNull()
  })

  it('关掉吸附再拖播放头：停在拖到的地方，不画吸附线', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(within(toolbar()).getByRole('button', { name: '吸附' }))
    dragPlayhead(2_060)
    expect(screen.queryByTestId('snap-guide')).toBeNull()
    await waitFor(() => expect(lastSeekMs()).toBe(2_060))
  })

  it('播放头停在选中片段的开头：按开头的把手拖是裁剪，播放头不动', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(clip(/2\.0 秒$/))
    placeLine()
    const start = within(timeline()).getByRole('slider', { name: '裁剪开头' })
    fireEvent.pointerDown(start, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerMove(start, { pointerId: 1, clientX: 30, clientY: 60 })
    fireEvent.pointerUp(start, { pointerId: 1, clientX: 30, clientY: 60 })
    await waitSaved(() => expect(savedClips()[0]).toContain('data-start="0.3" data-duration="1.7"'))
    expect(progress()).toHaveAttribute('aria-valuetext', '00:00.00 / 00:03.50')
  })

  it('音量关键帧的点在播放头的竖线下面：按住拖的是这个点，播放头不动', async () => {
    const lane = JSON.stringify({
      version: 1,
      lanes: [
        {
          target: 'volume',
          points: [
            { t: 0, v: 2 },
            { t: 2, v: 2 },
          ],
        },
      ],
    })
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ src: URL_A, duration: 2_000, automation: lane })], {
        width: 720,
        height: 1280,
      }),
    )
    const user = userEvent.setup()
    await openEditor()
    await user.click(clip(/2\.0 秒$/))
    placeLine()
    const point = within(timeline()).getByRole('slider', { name: '音量关键帧 1' })
    fireEvent.pointerDown(point, { button: 0, pointerId: 1, clientX: 0, clientY: 10 })
    fireEvent.pointerMove(point, { pointerId: 1, clientX: 0, clientY: 40 })
    fireEvent.pointerUp(point, { pointerId: 1, clientX: 0, clientY: 40 })
    /** 存下的主文件里视频片段音量曲线开头那个点的音量。 */
    const firstGain = () =>
      parseAutomation(
        new DOMParser()
          .parseFromString(savedFilm(), 'text/html')
          .getElementById('clip-1')
          ?.getAttribute('data-automation') ?? '{"version":1,"lanes":[]}',
      ).lanes.find((each) => each.target === 'volume')?.points[0]?.v
    await waitSaved(() => expect(firstGain()).not.toBe(2))
    expect(progress()).toHaveAttribute('aria-valuetext', '00:00.00 / 00:02.00')
  })

  it('右键按在播放头的竖线上：出下面那个片段的菜单', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    placeLine()
    const body = clip(/2\.0 秒$/)
    fireEvent.pointerDown(body, { button: 2, pointerId: 1, pointerType: 'mouse', clientX: 0 })
    fireEvent.contextMenu(body, { clientX: 0 })
    expect(await screen.findByRole('menu', { name: 'A · 镜头 1' })).toBeVisible()
    // 右键没有按住竖线：播放头没有在拖
    expect(screen.getByTestId('timeline-playhead')).not.toHaveAttribute('data-dragging')
  })

  it('播放头在选中的片段里：按住片段身体上竖线的位置拖，挪的是片段', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    // 点选第二个片段（2–3.5 秒），播放头挪到它正中 2.75 秒
    await user.click(clip(/1\.5 秒$/))
    await waitFor(() => expect(lastSeekMs()).toBe(2_750))
    placeLine(275)
    // 测试里片段的左边量成 0：拖 300 像素就是想挪到第 3 秒
    const body = clip(/1\.5 秒$/)
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 275, clientY: 60 })
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 575, clientY: 60 })
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 575, clientY: 60 })
    await waitSaved(() => expect(savedClips()[1]).toContain('data-start="3"'))
    expect(lastSeekMs()).toBe(2_750)
  })

  it('在竖线上点一下没选中的片段：选中它，播放头不动', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    placeLine()
    const body = clip(/2\.0 秒$/)
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 0, clientY: 60 })
    expect(body).toHaveAttribute('aria-pressed', 'true')
    expect(playheadText()).toBe('00:00.00')
  })

  it('在竖线上点一下空白处：取消选中', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(clip(/2\.0 秒$/))
    expect(clip(/2\.0 秒$/)).toHaveAttribute('aria-pressed', 'true')
    placeLine()
    fireEvent.pointerDown(timeline(), { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerUp(timeline(), { pointerId: 1, clientX: 0, clientY: 60 })
    expect(clip(/2\.0 秒$/)).toHaveAttribute('aria-pressed', 'false')
  })

  it('在竖线上按住：挪过一点点不动播放头，拖开了才拖播放头', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    placeLine()
    const body = clip(/2\.0 秒$/)
    const before = lastSeekMs()
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 0, clientY: 60 })
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 3, clientY: 60 })
    expect(screen.getByTestId('timeline-playhead')).not.toHaveAttribute('data-dragging')
    expect(lastSeekMs()).toBe(before)
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 50, clientY: 60 })
    expect(screen.getByTestId('timeline-playhead')).toHaveAttribute('data-dragging')
    await waitFor(() => expect(lastSeekMs()).toBe(500))
  })

  /** 时间线上播放位置的读数。 */
  const playheadText = () =>
    screen.getByRole('slider', { name: '时间线播放位置' }).getAttribute('aria-valuetext')

  it('点选播放头不在里面的片段：播放头挪进去（离开头 0.8 秒，短片段到正中）', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    // 第二个片段在 2–3.5 秒，不到 1.6 秒：挪到正中 2.75 秒
    await user.click(clip(/1\.5 秒$/))
    await waitFor(() => expect(lastSeekMs()).toBe(2_750))
  })

  it('正在播放时点选播放头不在里面的片段：跳过去以后接着播', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()
    await user.click(within(transport()).getByRole('button', { name: '播放' }))
    expect(await within(transport()).findByRole('button', { name: '暂停' })).toBeVisible()
    await user.click(clip(/1\.5 秒$/))
    await waitFor(() => {
      const commands = previewPages.latest().commands
      const seek = commands.findLastIndex((command) => command.type === 'seek')
      expect(commands[seek]).toMatchObject({ type: 'seek', ms: 2_750 })
      expect(commands.slice(seek + 1).map((command) => command.type)).toContain('play')
    })
  })

  it('拖动片段：松手后的那一下点击不算点选，播放头不动', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    // 第二个片段往后拖到 4 秒（测试里一秒 100 像素）
    const body = clip(/1\.5 秒$/)
    fireEvent.pointerDown(body, { button: 0, pointerId: 1, clientX: 10, clientY: 60 })
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 410, clientY: 60 })
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 410, clientY: 60 })
    fireEvent.click(body)
    await waitSaved(() => expect(savedClips()[1]).toContain('data-start="4"'))
    expect(playheadText()).toBe('00:00.00')
  })

  it('按住 Shift 加选播放头不在里面的片段：播放头不动', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.keyboard('{Shift>}')
    await user.click(clip(/1\.5 秒$/))
    await user.keyboard('{/Shift}')
    expect(clip(/1\.5 秒$/)).toHaveAttribute('aria-pressed', 'true')
    expect(playheadText()).toBe('00:00.00')
  })

  it('指针在时间尺和各行上移动：一条游标跟着，时间尺上写着这个位置的时间（开着吸附时是吸上去的时间），播放头不动；移出时间线就收起', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    await openEditor()
    const ruler = screen.getByRole('slider', { name: '时间线播放位置' })
    const seeked = lastSeekMs()
    fireEvent.pointerMove(ruler, { clientX: 120, pointerType: 'mouse' })
    expect(screen.getByTestId('timeline-skimmer')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-skimmer-time')).toHaveTextContent('00:01.20')
    // 不再出时间尺自己的「预览」气泡
    expect(screen.queryByText('预览')).toBeNull()

    // 各行上离第二个片段的开头（2 秒）只差 6 像素：读数吸到 2 秒
    fireEvent.pointerMove(clip(/1\.5 秒$/), { clientX: 206, clientY: 60, pointerType: 'mouse' })
    expect(screen.getByTestId('timeline-skimmer-time')).toHaveTextContent('00:02.00')
    expect(playheadText()).toBe('00:00.00')
    expect(lastSeekMs()).toBe(seeked)

    fireEvent.pointerOut(clip(/1\.5 秒$/), { relatedTarget: toolbar() })
    expect(screen.queryByTestId('timeline-skimmer')).toBeNull()
    expect(screen.queryByTestId('timeline-skimmer-time')).toBeNull()
  })

  it('静音的配乐片段上有「已静音」小标', async () => {
    putMockProjectMain(
      CONVERSATION,
      mainFile([video({ src: URL_A, duration: 2_000 }), audio({ duration: 2_000, hidden: true })], {
        width: 720,
        height: 1280,
      }),
    )
    await openEditor()
    const music = within(screen.getByRole('group', { name: '配乐' })).getByRole('group')
    expect(music).toHaveAccessibleName('配乐，2.0 秒，已静音')
    expect(within(music).getByText('已静音')).toBeVisible()
  })

  it('双击时间线上的片段：选中它，停在「字幕」时也切到「属性」', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    const side = screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
    await user.click(within(side).getByRole('tab', { name: /^字幕/ }))
    await user.dblClick(clip(/2\.0 秒$/))
    expect(clip(/2\.0 秒$/)).toHaveAttribute('aria-pressed', 'true')
    expect(within(side).getByRole('tab', { name: '属性' })).toHaveAttribute('aria-selected', 'true')
  })

  const materialPreview = () =>
    screen.queryByRole('region', { name: '素材 · 镜头组 1 · 出片 A · 镜头 2' })

  it('预览素材时在时间线上选中片段：回到 final-cut 的预览', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 2，/))
    expect(materialPreview()).toBeInTheDocument()
    await user.click(clip(/1\.5 秒$/))
    expect(materialPreview()).toBeNull()
  })

  it('预览素材时按 Esc：退出素材预览', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(await shot(/^出片 A 镜头 2，/))
    expect(materialPreview()).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(materialPreview()).toBeNull()
  })
})
