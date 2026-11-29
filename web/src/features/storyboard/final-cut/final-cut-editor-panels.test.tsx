import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  WRITE_URL,
  editorRoot,
  keepRealSaveDelay,
  openEditor,
  progress,
  previewPlayer,
  previewSettled,
  savedClips,
  savedFilm,
  setUpEditorCase,
  shot,
  tearDownEditorCase,
  toolbar,
  transport,
  twoVideos,
  waitSaved,
} from '@/testing/final-cut-editor'
import { itemFileContent, server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { mockWorkspaceFile } from '@/testing/mocks/workspace'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 组件、块页签', () => {
  const side = () =>
    screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  const openTab = (user: ReturnType<typeof userEvent.setup>, name: string) =>
    user.click(within(side()).getByRole('tab', { name }))
  const itemCard = (name: RegExp) =>
    within(within(side()).getByRole('list')).getByRole('group', { name })
  const cardNames = () =>
    within(within(side()).getByRole('list'))
      .getAllByRole('group')
      .map((element) => element.getAttribute('aria-label'))
  // 点一下卡片就加到播放头
  const addAtPlayhead = (user: ReturnType<typeof userEvent.setup>, name: RegExp) =>
    user.click(within(itemCard(name)).getByRole('button', { name }))
  const savedItems = () => savedFilm().match(/<div [^>]*class="clip component"[^>]*>/g) ?? []
  const previewHtml = () => previewPlayer().getAttribute('srcdoc') ?? ''
  const playerUp = previewSettled

  it('侧栏六个页签：镜头、元素、模板、配乐、字幕、属性；元素、模板各记着自己的搜索词和品牌，切走再回来还在', async () => {
    const user = userEvent.setup()
    await openEditor()
    expect(
      within(side())
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['镜头', '元素', '模板', '配乐', '字幕', '属性'])
    await openTab(user, '元素')
    expect(within(side()).getByRole('list', { name: '元素' })).toBeVisible()
    await user.type(within(side()).getByRole('searchbox', { name: '搜索元素' }), '圆环')
    expect(cardNames()).toEqual(['测试叠加，4 秒'])

    await openTab(user, '模板')
    expect(within(side()).getByRole('searchbox', { name: '搜索模板' })).toHaveValue('')
    await user.click(within(side()).getByRole('button', { name: '品牌：品牌' }))
    await user.click(await screen.findByRole('radio', { name: '示例品牌' }))
    expect(cardNames()).toEqual(['示例品牌 片尾，3 秒'])

    await openTab(user, '配乐')
    await openTab(user, '元素')
    expect(within(side()).getByRole('searchbox', { name: '搜索元素' })).toHaveValue('圆环')
    expect(cardNames()).toEqual(['测试叠加，4 秒'])
    await openTab(user, '模板')
    expect(within(side()).getByRole('button', { name: '品牌：示例品牌' })).toBeVisible()
    expect(cardNames()).toEqual(['示例品牌 片尾，3 秒'])
  })

  it('块页签里加到播放头：条目文件先拷进工程；第一行那段时间有片段，就在它下面新开一行；固定尺寸的块缩进画面', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await openTab(user, '模板')
    await addAtPlayhead(user, /^测试画面/)

    await waitSaved(() => expect(savedItems()).toHaveLength(1))
    expect(
      mockWorkspaceFile(CONVERSATION, 'final-cut/compositions/fixtures/fixture-scene.html')
        ?.content,
    ).toBe(itemFileContent('compositions/fixtures/fixture-scene.html'))
    const [clip] = savedItems()
    expect(clip).toContain('data-label="测试画面"')
    expect(clip).toContain('data-composition-id="fixture-scene"')
    expect(clip).toContain('data-start="0" data-duration="6" data-track-index="1"')
    expect(clip).toContain('data-variable-values="{}"')
    expect(clip).toContain(
      'left: 50%; top: 50%; width: 1920px; height: 1080px; translate: -50% -50%; scale: 0.375',
    )
    expect(
      within(screen.getByRole('group', { name: '画面 2' })).getByRole('group'),
    ).toHaveAccessibleName('测试画面，6.0 秒')

    await playerUp()
    expect(previewHtml()).toContain(
      'data-composition-src="compositions/fixtures/fixture-scene.html"',
    )
    expect(previewHtml()).toContain('scale: 0.375')
  })

  it('组件页签里加到播放头：第一行空着也放在画面区最下面新开的一行，从播放头开始；撤销回去', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    progress().focus()
    await user.keyboard('{End}')
    expect(within(transport()).getByText('00:03.50')).toBeVisible()
    await openTab(user, '元素')
    await addAtPlayhead(user, /^测试叠加/)

    await waitSaved(() => expect(savedItems()).toHaveLength(1))
    expect(savedItems()[0]).toContain('data-start="3.5" data-duration="4" data-track-index="1"')
    await user.click(within(toolbar()).getByRole('button', { name: '撤销' }))
    await waitSaved(() => expect(savedItems()).toHaveLength(0))
    expect(savedClips()).toHaveLength(2)
  })

  it('上一个还没加完又点「加到播放头」：只加一个，提示稍后再加', async () => {
    await openEditor()
    await openTab(userEvent.setup(), '元素')
    const add = within(itemCard(/^测试叠加/)).getByRole('button', { name: '加到播放头' })
    fireEvent.click(add)
    fireEvent.click(add)
    await waitSaved(() => expect(savedItems()).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(savedItems()).toHaveLength(1)
    expect(screen.getByText('上一个元素或模板正在加入轨道，请稍后再试')).toBeVisible()
  })
})

describe('final-cut 编辑器 · 侧栏页签', () => {
  const side = () =>
    screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  const tab = (name: string) => within(side()).getByRole('tab', { name })
  const props = () => screen.getByRole('tabpanel', { name: '属性' })
  const shotsPanel = () => screen.getByRole('tabpanel', { name: '镜头' })
  const tabNames = () =>
    within(side())
      .getAllByRole('tab')
      .map((each) => each.getAttribute('aria-label') ?? each.textContent)
  const row = (number = 1) => screen.getByRole('group', { name: `画面 ${String(number)}` })
  // twoVideos 的两个片段同名，按时长认：第一个 2 秒，第二个 1.5 秒
  const FIRST = /2\.0 秒$/
  const SECOND = /1\.5 秒$/
  const clip = (name: RegExp) => within(row()).getByRole('button', { name })

  const openTwo = async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    return user
  }

  it('默认停在「镜头」，素材片只在这个页签里；选中片段切到「属性」（「属性」不带「已用」），取消选中回到「镜头」，选中的镜头范围还在', async () => {
    const user = await openTwo()
    expect(tab('镜头')).toHaveAttribute('aria-selected', 'true')
    expect(within(shotsPanel()).getByRole('region', { name: '视频素材区' })).toBeVisible()
    expect(screen.getAllByRole('region', { name: '视频素材区' })).toHaveLength(1)
    await user.click(await within(shotsPanel()).findByRole('button', { name: /^出片 A 镜头 2，/ }))
    const range = () =>
      within(shotsPanel()).getByRole('group', { name: /^选中的范围 2\.0–4\.5 秒/ })
    expect(range()).toBeVisible()

    await user.click(clip(FIRST))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')
    expect(tab('属性')).toHaveAccessibleName('属性')
    expect(screen.queryByRole('region', { name: '视频素材区' })).toBeNull()

    await user.keyboard('{Escape}')
    expect(tab('镜头')).toHaveAttribute('aria-selected', 'true')
    expect(range()).toBeVisible()

    await user.click(tab('元素'))
    expect(screen.queryByRole('region', { name: '视频素材区' })).toBeNull()
  })

  it('选中片段自动切到「属性」，换选别的片段仍在「属性」；选中着时点目录页签显示目录，选中不变', async () => {
    const user = await openTwo()
    await user.click(clip(FIRST))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')
    expect(within(within(props()).getByRole('banner')).getByText('0.00 – 2.00s')).toBeVisible()

    await user.click(tab('模板'))
    expect(within(side()).getByRole('searchbox', { name: '搜索模板' })).toBeVisible()
    expect(screen.queryByRole('tabpanel', { name: '属性' })).toBeNull()
    expect(clip(FIRST)).toHaveAttribute('aria-pressed', 'true')

    await user.click(clip(SECOND))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')
    expect(within(within(props()).getByRole('banner')).getByText('2.00 – 3.50s')).toBeVisible()
  })

  it('点时间线空白处取消选中：回到切走之前停的目录页签', async () => {
    const user = await openTwo()
    await user.click(tab('模板'))
    await user.click(clip(FIRST))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')

    await user.click(row())
    expect(clip(FIRST)).toHaveAttribute('aria-pressed', 'false')
    expect(tab('模板')).toHaveAttribute('aria-selected', 'true')
    expect(within(side()).getByRole('searchbox', { name: '搜索模板' })).toBeVisible()
  })

  it('按 Esc 取消选中：回到切走之前停的目录页签', async () => {
    const user = await openTwo()
    await user.click(tab('配乐'))
    await user.click(clip(FIRST))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{Escape}')
    expect(clip(FIRST)).toHaveAttribute('aria-pressed', 'false')
    expect(tab('配乐')).toHaveAttribute('aria-selected', 'true')
    expect(within(side()).getByRole('searchbox', { name: '搜索音频' })).toBeVisible()
  })

  it('撤销让选中的片段不存在了：回到切走之前停的目录页签', async () => {
    const user = await openTwo()
    await user.click(tab('模板'))
    await user.click(
      within(within(side()).getByRole('group', { name: /^测试画面/ })).getByRole('button', {
        name: '加到播放头',
      }),
    )
    const added = await within(row(2)).findByRole('button', { name: /^选中：测试画面，/ })
    await user.click(added)
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')

    await user.click(within(toolbar()).getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: '画面 2' })).toBeNull())
    expect(tab('模板')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tabpanel', { name: '属性' })).toBeNull()
  })

  it('时间线上用上了模板：「模板」页签带圆点、读作「模板，已用」，「镜头」和选中片段时的「属性」不带；撤销以后圆点没了', async () => {
    const user = await openTwo()
    const NONE = ['镜头', '元素', '模板', '配乐', '字幕', '属性']
    expect(tabNames()).toEqual(NONE)

    await user.click(tab('模板'))
    await user.click(
      within(within(side()).getByRole('group', { name: /^测试画面/ })).getByRole('button', {
        name: '加到播放头',
      }),
    )
    await user.click(await within(row(2)).findByRole('button', { name: /^选中：测试画面，/ }))
    expect(tabNames()).toEqual(['镜头', '元素', '模板，已用', '配乐', '字幕', '属性'])
    expect(tab('模板，已用')).toHaveAccessibleName('模板，已用')

    await user.click(within(toolbar()).getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: '画面 2' })).toBeNull())
    expect(tabNames()).toEqual(NONE)
  })

  it('自动切到「属性」再回来：目录页签里的搜索词、分类和品牌都还在', async () => {
    const user = await openTwo()
    await user.click(tab('模板'))
    await user.type(within(side()).getByRole('searchbox', { name: '搜索模板' }), '片尾')
    const chips = () => within(side()).getByRole('radiogroup', { name: '模板分类' })
    await user.click(within(chips()).getByRole('radio', { name: '通用' }))
    await user.click(within(side()).getByRole('button', { name: '品牌：品牌' }))
    await user.click(await screen.findByRole('radio', { name: '示例品牌' }))
    await user.click(clip(FIRST))
    expect(within(side()).queryByRole('searchbox', { name: '搜索模板' })).toBeNull()
    await user.keyboard('{Escape}')
    expect(within(side()).getByRole('searchbox', { name: '搜索模板' })).toHaveValue('片尾')
    expect(within(chips()).getByRole('radio', { name: '通用' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(within(side()).getByRole('button', { name: '品牌：示例品牌' })).toBeVisible()

    await user.click(tab('配乐'))
    await user.type(within(side()).getByRole('searchbox', { name: '搜索音频' }), '吉他')
    await user.click(clip(SECOND))
    expect(within(side()).queryByRole('searchbox', { name: '搜索音频' })).toBeNull()
    await user.keyboard('{Escape}')
    expect(within(side()).getByRole('searchbox', { name: '搜索音频' })).toHaveValue('吉他')
  })

  it('在目录的卡片上按 ] 选中片段、切到「属性」后：焦点交还编辑器的根节点，Delete 照常删掉选中的片段', async () => {
    const user = await openTwo()
    await user.click(tab('元素'))
    within(within(side()).getByRole('group', { name: /^测试叠加/ }))
      .getByRole('button', { name: '加到播放头' })
      .focus()
    await user.keyboard(']')
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')
    expect(within(props()).getByRole('heading', { name: '已选中 2 个片段' })).toBeVisible()
    expect(editorRoot()).toHaveFocus()

    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(0))
    expect(tab('元素')).toHaveAttribute('aria-selected', 'true')
  })
})

describe('final-cut 编辑器 · 配乐页签的音频库', () => {
  const side = () =>
    screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })

  it('切到「音频库」列出参考音频库的配乐，右键「加到播放头」放进配乐行；切到「音效」只列音效', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(within(side()).getByRole('tab', { name: '配乐' }))
    await user.click(within(side()).getByRole('radio', { name: '音频库' }))
    const library = await within(side()).findByRole('list', { name: '音频库' })
    const guitar = await within(library).findByRole('button', { name: '轻快原声吉他' })
    expect(within(library).getByRole('button', { name: '城市夜景氛围' })).toBeVisible()
    expect(within(library).queryByRole('button', { name: '翻页声' })).toBeNull()

    fireEvent.contextMenu(guitar)
    await user.click(await screen.findByRole('menuitem', { name: '加到播放头' }))
    await waitSaved(() =>
      expect(savedFilm()).toMatch(
        /<audio [^>]*src="http:\/\/localhost\/mock-audio\/generated\.wav\?library=guitar"/,
      ),
    )
    expect(
      within(screen.getByRole('group', { name: '配乐' })).getByRole('group', {
        name: /^轻快原声吉他，/,
      }),
    ).toBeVisible()

    await user.click(within(side()).getByRole('radio', { name: '音效' }))
    expect(
      await within(within(side()).getByRole('list', { name: '音频库' })).findByRole('button', {
        name: '翻页声',
      }),
    ).toBeVisible()
    expect(within(side()).queryByRole('button', { name: /^轻快原声吉他/ })).toBeNull()
  })

  it('配乐按「情绪」筛：只列这种情绪的，点 × 清掉；换到「音效」时筛选换成「分类」、清掉情绪', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(within(side()).getByRole('tab', { name: '配乐' }))
    await user.click(within(side()).getByRole('radio', { name: '音频库' }))
    // 换了筛选会重新读：每次都重新找列表
    const library = () => within(side()).getByRole('list', { name: '音频库' })
    await within(await within(side()).findByRole('list', { name: '音频库' })).findByRole('button', {
      name: '轻快原声吉他',
    })
    expect(within(library()).getByRole('button', { name: '城市夜景氛围' })).toBeVisible()

    await user.click(within(side()).getByRole('button', { name: '情绪：情绪' }))
    await user.click(await screen.findByRole('radio', { name: '松弛' }))
    await waitFor(() =>
      expect(within(library()).queryByRole('button', { name: '轻快原声吉他' })).toBeNull(),
    )
    expect(within(library()).getByRole('button', { name: '城市夜景氛围' })).toBeVisible()
    expect(within(side()).getByRole('button', { name: '情绪：松弛' })).toBeVisible()

    await user.click(within(side()).getByRole('button', { name: '清除情绪筛选' }))
    expect(await within(library()).findByRole('button', { name: '轻快原声吉他' })).toBeVisible()
    expect(within(side()).getByRole('button', { name: '情绪：情绪' })).toHaveFocus()
    await user.click(within(side()).getByRole('button', { name: '情绪：情绪' }))
    await user.click(await screen.findByRole('radio', { name: '松弛' }))
    await waitFor(() =>
      expect(within(library()).queryByRole('button', { name: '轻快原声吉他' })).toBeNull(),
    )

    await user.click(within(side()).getByRole('radio', { name: '音效' }))
    expect(
      await within(within(side()).getByRole('list', { name: '音频库' })).findByRole('button', {
        name: '翻页声',
      }),
    ).toBeVisible()
    expect(within(side()).getByRole('button', { name: '分类：分类' })).toBeVisible()
    expect(within(side()).queryByRole('button', { name: /^情绪：/ })).toBeNull()
  })

  it('试听库里的一条：页签底部出现这条的试听条；切到「本对话」时停下、试听条收起', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(within(side()).getByRole('tab', { name: '配乐' }))
    await user.click(within(side()).getByRole('radio', { name: '音频库' }))
    const library = await within(side()).findByRole('list', { name: '音频库' })
    await user.click(await within(library).findByRole('button', { name: '试听：轻快原声吉他' }))

    const bar = within(side()).getByRole('region', { name: '试听：轻快原声吉他' })
    expect(within(bar).getByRole('button', { name: '暂停' })).toBeVisible()
    await user.click(within(side()).getByRole('radio', { name: '本对话' }))
    expect(within(side()).queryByRole('region', { name: /^试听：/ })).toBeNull()
  })
})

describe('final-cut 编辑器 · 切走再切回', () => {
  const row = () => screen.getByRole('group', { name: '画面 1' })
  const labels = () =>
    within(row())
      .getAllByRole('button', { name: /^选中：/ })
      .map((button) => /^选中：(.+?)，/.exec(button.getAttribute('aria-label') ?? '')?.[1])

  /** 接下来的 `count` 次保存各自先压着，`release` 按到达的先后放行一次，放行后照常存。 */
  const holdSaves = (count: number) => {
    const waiting: (() => void)[] = []
    let held = 0
    server.use(
      http.put(WRITE_URL, async () => {
        if (held >= count) return undefined
        held += 1
        await new Promise<void>((resolve) => waiting.push(resolve))
        return undefined
      }),
    )
    return { held: () => held, release: () => waiting.shift()?.() }
  }

  const stillReading = async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.getByRole('status')).toHaveTextContent('正在读取 final-cut…')
    expect(screen.queryByRole('toolbar', { name: '剪辑工具' })).toBeNull()
  }

  /** 在别的页签上停一会儿再切回来。 */
  const switchBack = async (reopen: () => void) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    reopen()
  }

  it('改完马上切走、保存还没回来时切回：等保存完才读主文件，读到改过的，接着改照常保存', async () => {
    keepRealSaveDelay()
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          video({ label: '甲', src: URL_A, duration: 2_000 }),
          video({ id: 'clip-2', label: '乙', src: URL_B, start: 2_000 }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    const user = userEvent.setup()
    const { close, reopen } = await openEditor()
    await user.click(within(row()).getByRole('button', { name: /^选中：甲，/ }))
    await user.keyboard('{Delete}')
    expect(labels()).toEqual(['乙'])

    const saves = holdSaves(1)
    close()
    await waitFor(() => expect(saves.held()).toBe(1))
    await switchBack(reopen)
    await stillReading()
    saves.release()
    await screen.findByRole('toolbar', { name: '剪辑工具' })
    expect(labels()).toEqual(['乙'])

    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(2))
    expect(labels()).toEqual(['乙', 'A · 镜头 1'])
    expect(screen.queryByText(/已在别处修改/)).toBeNull()
  })

  it('一次保存还在途时又改了一处再切走：切回时等两次保存都完成才读主文件', async () => {
    keepRealSaveDelay()
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          video({ label: '甲', src: URL_A, duration: 2_000 }),
          video({ id: 'clip-2', label: '乙', src: URL_B, start: 2_000 }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    const user = userEvent.setup()
    const { close, reopen } = await openEditor()
    const saves = holdSaves(2)
    await user.click(within(row()).getByRole('button', { name: /^选中：甲，/ }))
    await user.keyboard('{Delete}')
    await waitFor(() => expect(saves.held()).toBe(1), { timeout: 4000 })
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(labels()).toEqual(['乙', 'A · 镜头 1']))

    close()
    await switchBack(reopen)
    await stillReading()
    saves.release()
    await waitFor(() => expect(saves.held()).toBe(2))
    await stillReading()
    saves.release()
    await screen.findByRole('toolbar', { name: '剪辑工具' })
    expect(labels()).toEqual(['乙', 'A · 镜头 1'])
    expect(savedClips()).toHaveLength(2)
    expect(screen.queryByText(/已在别处修改/)).toBeNull()
  })
})
