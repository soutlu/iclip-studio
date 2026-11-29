import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bufferedVideos,
  clearFailedVideos,
  downloadingVideos,
  emitFrom,
  finishBuffering,
  starvedVideos,
  type FakeParentMedia,
} from '@/testing/hyperframes-player'
import { FONT_BLOCK_END, FONT_BLOCK_START } from './composition/film'
import { createPreviewPage, type PreviewPage } from './preview-page'
import type { PreviewCommand, PreviewEvent } from './preview-protocol'

type PatchCommand = Extract<PreviewCommand, { type: 'patch' }>

const RUNTIME = 'https://preview.example.com/hyperframes/v1/vendor/runtime.js'

const FIRST = 'https://oss/first.mp4'
const SECOND = 'https://oss/second.mp4'

const film = (suffix = '') =>
  `<!doctype html><html><head></head><body>${suffix}` +
  `<video src="${FIRST}" data-start="0" data-duration="2"></video>` +
  `<video src="${SECOND}" data-start="2" data-duration="2"></video></body></html>`

type Player = HTMLElement & {
  paused: boolean
  currentTime: number
  duration: number
  playbackRate: number
  muted: boolean
  loop: boolean
  seek: (seconds: number) => void
  iframeElement: HTMLIFrameElement
  _media: FakeParentMedia
  loadedRuntimeSrc: string | null
  runtimeTime: number
}

const mounts: HTMLElement[] = []
// 用例结束时还在加载的那一份不再换上来
const pages: PreviewPage[] = []

const newMount = () => {
  const mount = document.createElement('div')
  document.body.append(mount)
  mounts.push(mount)
  return mount
}

/** 建一个预览页，记下它报出的每条消息；`reported('buffering')` 是报过的缓冲状态，依次排开。 */
const createPage = () => {
  const mount = newMount()
  const sent: PreviewEvent[] = []
  const page = createPreviewPage(mount, (event) => sent.push(event))
  pages.push(page)
  const playerOf = () => {
    const player = mount.querySelector('hyperframes-player')
    if (player === null) throw new Error('没有播放器')
    return player as Player
  }
  const of = <T extends PreviewEvent['type']>(type: T) =>
    sent.filter((event): event is Extract<PreviewEvent, { type: T }> => event.type === type)
  const buffering = () => of('buffering').map((event) => event.buffering)
  const playing = () => of('playing').map((event) => event.playing)
  const send = (command: PreviewCommand) => page.handle(command)
  // 和编辑器一样：整份加载、打补丁共用一个序号
  let seq = 0
  const load = (html: string, captions?: string) =>
    send(
      captions === undefined
        ? { type: 'load', html, runtimeSrc: RUNTIME, seq: (seq += 1) }
        : { type: 'load', html, runtimeSrc: RUNTIME, captions, seq: (seq += 1) },
    )
  const patch = (patches: PatchCommand['patches'], at = (seq += 1)) =>
    send({ type: 'patch', seq: at, patches })
  /** 一步编辑里字幕场景的补丁 `captions`（和主文件的 `patches`）。 */
  const patchCaptions = (
    captions: NonNullable<PatchCommand['captions']>,
    patches: PatchCommand['patches'] = [],
  ) => send({ type: 'patch', seq: (seq += 1), patches, captions })
  return { page, mount, sent, playerOf, of, buffering, playing, send, load, patch, patchCaptions }
}

const firstLoaded = (opened: ReturnType<typeof createPage>) =>
  waitFor(() => expect(opened.of('loaded')).toHaveLength(1))

const openPage = async (html = film(), captions?: string) => {
  const opened = createPage()
  opened.send({ type: 'size', width: 180, height: 320 })
  opened.load(html, captions)
  await firstLoaded(opened)
  /** 换一份 final-cut，等它换上来。 */
  const showFilm = async (next: string) => {
    const old = opened.playerOf()
    const loaded = opened.of('loaded').length
    opened.load(next)
    await waitFor(() => expect(opened.of('loaded')).toHaveLength(loaded + 1))
    expect(opened.playerOf()).not.toBe(old)
  }
  return { ...opened, showFilm }
}

afterEach(() => {
  vi.unstubAllGlobals()
  starvedVideos.clear()
  downloadingVideos.clear()
  bufferedVideos.clear()
  clearFailedVideos()
  for (const page of pages.splice(0)) page.dispose()
  for (const mount of mounts.splice(0)) mount.remove()
})

describe('一步编辑的补丁直接打进正在播的那一份', () => {
  // 编辑器存出的主文件里每个元素都写着 data-hf-id
  const stage = (clips: string) =>
    '<!doctype html><html><head></head><body>' +
    `<div id="film" data-hf-id="film" data-composition-id="film" data-start="0" data-duration="4">${clips}</div>` +
    '</body></html>'
  const CLIPS =
    `<video id="a" data-hf-id="a" src="${FIRST}" data-start="0" data-duration="2"></video>` +
    `<video id="b" data-hf-id="b" src="${SECOND}" data-start="2" data-duration="2"></video>`

  const openLive = async () => {
    const opened = await openPage(stage(CLIPS))
    const inPlayer = (id: string) => {
      const element = opened.playerOf().iframeElement.contentDocument?.getElementById(id)
      if (element === null || element === undefined) throw new Error(`预览里没有 ${id}`)
      return element as HTMLMediaElement
    }
    return { ...opened, inPlayer }
  }

  it('不换播放器，补丁改到播放器里的那一份上，报出打完的秒数', async () => {
    const { of, inPlayer, patch, playerOf } = await openLive()
    const player = playerOf()
    patch([
      { op: 'replace', path: '/elements/b/timing/start', value: 3 },
      { op: 'add', path: '/elements/a/attributes/data-hidden', value: '' },
    ])
    expect(playerOf()).toBe(player)
    expect(inPlayer('b')).toHaveAttribute('data-start', '3')
    expect(inPlayer('a')).toHaveAttribute('data-hidden', '')
    expect(of('patched')).toEqual([{ type: 'patched', duration: player.duration, seq: 2 }])
    expect(of('needsLoad')).toEqual([])

    // 下一步接着打，删掉的也删掉
    patch([{ op: 'remove', path: '/elements/a' }])
    expect(playerOf().iframeElement.contentDocument?.getElementById('a')).toBeNull()
    expect(of('patched').map((event) => event.seq)).toEqual([2, 3])
  })

  it('总长改长：先让运行库把时间线加长（那时根上还是原来的总长），再打补丁', async () => {
    const { inPlayer, patch, playerOf } = await openLive()
    const page = playerOf().iframeElement.contentWindow
    if (page === null) throw new Error('预览里没有窗口')
    const received: { data: unknown; rootDuration: string | null }[] = []
    page.addEventListener('message', (event) => {
      received.push({
        data: event.data as unknown,
        rootDuration: inPlayer('film').getAttribute('data-duration'),
      })
    })
    patch([
      { op: 'replace', path: '/elements/b/timing/start', value: 6 },
      { op: 'replace', path: '/metadata/duration', value: 8 },
    ])
    expect(received).toEqual([
      {
        data: {
          source: 'hf-parent',
          type: 'control',
          action: 'set-root-duration',
          durationSeconds: 8,
        },
        rootDuration: '4',
      },
    ])
    expect(inPlayer('film')).toHaveAttribute('data-duration', '8')
  })

  it('停着时打完原地跳一下让画面重画；在放时不跳', async () => {
    const { patch, playerOf, send } = await openLive()
    playerOf().seek(1.5)
    const seek = vi.spyOn(playerOf(), 'seek')
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 3 }])
    expect(seek).toHaveBeenCalledExactlyOnceWith(1.5)

    send({ type: 'play' })
    seek.mockClear()
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 2.5 }])
    expect(seek).not.toHaveBeenCalled()
    expect(playerOf().paused).toBe(false)
  })

  it('在放时给视频第一次加上效果链或曲线：原地跳一下，接着放；改值、换组不跳', async () => {
    const { patch, playerOf, send } = await openLive()
    send({ type: 'play' })
    playerOf().seek(1.5)
    const seek = vi.spyOn(playerOf(), 'seek')
    patch([{ op: 'add', path: '/elements/a/attributes/data-fx-chain', value: '{}' }])
    expect(seek).toHaveBeenCalledExactlyOnceWith(1.5)
    patch([{ op: 'add', path: '/elements/b/attributes/data-automation', value: '{}' }])
    expect(seek).toHaveBeenCalledTimes(2)
    expect(playerOf().paused).toBe(false)

    seek.mockClear()
    patch([
      { op: 'replace', path: '/elements/a/attributes/data-fx-chain', value: '{"version":1}' },
      { op: 'add', path: '/elements/a/attributes/data-audio-group', value: 'voice' },
    ])
    expect(seek).not.toHaveBeenCalled()
  })

  it('加进来的视频、音频照预览的规则加载，预览静音时跟着静音', async () => {
    const { inPlayer, patch, send } = await openLive()
    send({ type: 'playback', rate: 1, muted: true, loop: false })
    patch([
      {
        op: 'add',
        path: '/elements/c',
        value: {
          html: `<video id="c" data-hf-id="c" src="${SECOND}" data-start="4" data-duration="1" preload="auto"></video>`,
          parentId: 'film',
          siblingIndex: 0,
        },
      },
      {
        op: 'add',
        path: '/elements/d',
        value: {
          html: '<audio id="d" data-hf-id="d" src="https://oss/d.m4a" data-start="0" data-duration="4"></audio>',
          parentId: 'film',
          siblingIndex: 0,
        },
      },
    ])
    expect(inPlayer('c')).toHaveAttribute('crossorigin', 'anonymous')
    expect(inPlayer('c')).toHaveAttribute('preload', 'none')
    expect(inPlayer('d')).toHaveAttribute('crossorigin', 'anonymous')
    expect(inPlayer('d')).toHaveAttribute('preload', 'none')
    expect([inPlayer('c').muted, inPlayer('d').muted]).toEqual([true, true])
  })

  it('改了片段的静音，播放器里那段的声音跟着变；预览静音时一直静音', async () => {
    const { inPlayer, patch, send } = await openLive()
    patch([{ op: 'add', path: '/elements/a/attributes/muted', value: 'true' }])
    expect(inPlayer('a').muted).toBe(true)
    patch([{ op: 'remove', path: '/elements/a/attributes/muted' }])
    expect(inPlayer('a').muted).toBe(false)

    send({ type: 'playback', rate: 1, muted: true, loop: false })
    inPlayer('a').muted = true
    patch([{ op: 'add', path: '/elements/a/attributes/muted', value: 'true' }])
    patch([{ op: 'remove', path: '/elements/a/attributes/muted' }])
    expect(inPlayer('a').muted).toBe(true)
  })

  it('序号对不上：不打，报要整份重新加载；之后的也不打，新的一份换上来以后照常', async () => {
    const { of, inPlayer, load, patch, playerOf } = await openLive()
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 3 }], 3)
    expect(of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 3 }])
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 3 }], 2)
    expect(of('needsLoad').map((event) => event.seq)).toEqual([3, 2])
    expect(inPlayer('b')).toHaveAttribute('data-start', '2')
    expect(of('patched')).toEqual([])

    const old = playerOf()
    load(stage(CLIPS))
    await waitFor(() => expect(playerOf()).not.toBe(old))
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 3 }])
    expect(inPlayer('b')).toHaveAttribute('data-start', '3')
    expect(of('patched')).toHaveLength(1)
  })

  it('要改的片段不在播放器里（加载时去掉的隐藏片段）：不打，报要整份重新加载', async () => {
    const { of, patch } = await openLive()
    patch([{ op: 'remove', path: '/elements/gone/attributes/data-hidden' }])
    expect(of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])
    expect(of('patched')).toEqual([])
  })

  it('打的时候出错：报要整份重新加载', async () => {
    const { of, patch } = await openLive()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    // 属性名里有空格，写进文档时抛错
    patch([{ op: 'add', path: '/elements/a/attributes/bad name', value: '' }])
    expect(of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])
    expect(of('patched')).toEqual([])
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
  })

  it('收到新的一份以后、换上来之前的补丁不打', async () => {
    const { inPlayer, load, of, patch } = await openLive()
    load(stage(CLIPS))
    patch([{ op: 'replace', path: '/elements/b/timing/start', value: 3 }])
    expect(of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 3 }])
    expect(inPlayer('b')).toHaveAttribute('data-start', '2')
  })

  it('带着新的中文字体规则：先换掉播放器里字体块的 <style>，再打补丁；没有字体块时不打，报要整份重新加载', async () => {
    const opened = await openPage(stage(CLIPS))
    const player = opened.playerOf()
    // 测试用的播放器只放 <body>：照真播放器的样子把字体块写进 <head>
    const head = player.iframeElement.contentDocument?.head
    if (head === undefined) throw new Error('预览里没有页面')
    head.innerHTML = `${FONT_BLOCK_START}\n<style>@font-face{a}</style>\n${FONT_BLOCK_END}`
    opened.send({
      type: 'patch',
      seq: 2,
      patches: [{ op: 'replace', path: '/elements/b/timing/start', value: 3 }],
      fonts: '@font-face{b}',
    })
    const page = opened.playerOf().iframeElement.contentDocument
    expect(opened.playerOf()).toBe(player)
    expect(page?.head.querySelector('style')?.textContent).toBe('@font-face{b}')
    expect(page?.getElementById('b')).toHaveAttribute('data-start', '3')
    expect(opened.of('patched').map((event) => event.seq)).toEqual([2])

    const bare = await openPage(stage(CLIPS))
    bare.send({ type: 'patch', seq: 2, patches: [], fonts: '@font-face{b}' })
    expect(bare.of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])
  })

  describe('字幕场景', () => {
    const caption = (text: string) =>
      `<div id="cap-1" data-hf-id="cap-1" class="clip caption" data-start="0" data-duration="2" data-var-text="cap_1">${text}</div>`
    const sceneRoot = (text: string) =>
      `<div id="root" data-hf-id="root" data-composition-id="captions" data-no-timeline>${caption(text)}</div>`
    const SCENE = `<template>\n<style></style>\n${sceneRoot('你好')}\n</template>\n`
    // 运行库加载时把场景挂进字幕宿主，字照根变量写（这里是英文）
    const MOUNTED =
      CLIPS +
      `<div id="captions" data-hf-id="captions" data-composition-id="captions" data-start="0" data-duration="4">${sceneRoot('Hello')}</div>`

    it('字幕场景的补丁经场景的副本会话打进播放器里挂着的那一份，不换播放器；主文件的照打', async () => {
      const opened = await openPage(stage(MOUNTED), SCENE)
      const player = opened.playerOf()
      const inPlayer = (id: string) =>
        opened.playerOf().iframeElement.contentDocument?.querySelector(`[data-hf-id="${id}"]`)
      opened.patchCaptions(
        [
          { op: 'replace', path: '/elements/cap-1/timing/start', value: 1 },
          { op: 'replace', path: '/elements/cap-1/text', value: 'Hi\nthere' },
        ],
        [{ op: 'replace', path: '/elements/b/timing/start', value: 3 }],
      )
      expect(opened.playerOf()).toBe(player)
      expect(inPlayer('cap-1')).toHaveAttribute('data-start', '1')
      expect(inPlayer('cap-1')?.innerHTML).toBe('Hi<br>there')
      expect(inPlayer('b')).toHaveAttribute('data-start', '3')
      expect(opened.of('patched').map((event) => event.seq)).toEqual([2])

      opened.patchCaptions([
        {
          op: 'add',
          path: '/elements/cap-2',
          value: {
            html: '<div id="cap-2" data-hf-id="cap-2" class="clip caption" data-start="2" data-duration="1">再见</div>',
            parentId: 'root',
            siblingIndex: 1,
          },
        },
        { op: 'remove', path: '/elements/cap-1' },
      ])
      expect(inPlayer('cap-2')?.closest('[data-hf-id="captions"]')).not.toBeNull()
      expect(inPlayer('cap-1')).toBeNull()
      expect(opened.of('needsLoad')).toEqual([])
    })

    it('这一份没带字幕场景、或要改的那句不在播放器里：不打，报要整份重新加载', async () => {
      const bare = await openPage(stage(MOUNTED))
      bare.patchCaptions([{ op: 'replace', path: '/elements/cap-1/text', value: 'Hi' }])
      expect(bare.of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])

      const opened = await openPage(stage(CLIPS), SCENE)
      opened.patchCaptions([{ op: 'replace', path: '/elements/cap-1/text', value: 'Hi' }])
      expect(opened.of('needsLoad')).toEqual([{ type: 'needsLoad', seq: 2 }])
      expect(opened.of('patched')).toEqual([])
    })
  })
})

describe('换 final-cut', () => {
  it('连着换几份：只加载最后一份', async () => {
    const opened = createPage()
    opened.load(film('<p>一</p>'))
    opened.load(film('<p>二</p>'))
    await firstLoaded(opened)
    expect(opened.mount.querySelectorAll('hyperframes-player')).toHaveLength(1)
    expect(opened.playerOf().getAttribute('srcdoc')).toContain('<p>二</p>')
  })

  it('在放时换：新的接着放', async () => {
    const { playerOf, playing, send, showFilm } = await openPage()
    send({ type: 'play' })
    await showFilm(film('<p></p>'))
    await waitFor(() => expect(playerOf().paused).toBe(false))
    expect(playing()).not.toContain(false)
  })

  it('停着时换：新的也停着', async () => {
    const { playerOf, showFilm } = await openPage()
    await showFilm(film('<p></p>'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(playerOf().paused).toBe(true)
  })

  it('新的还没换上来时跳转：换上来的停在跳到的地方', async () => {
    const { load, of, playerOf, send } = await openPage()
    const old = playerOf()
    // 新播放器装好后要等几帧才换上来；先把这几帧拦住，在这期间跳转
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    )
    load(film('<p></p>'))
    await waitFor(() => expect(frames).toHaveLength(1))
    send({ type: 'seek', ms: 1500, seq: 1 })
    vi.unstubAllGlobals()
    frames[0]?.(0)
    await waitFor(() => expect(of('loaded')).toHaveLength(2))
    expect(playerOf()).not.toBe(old)
    expect(playerOf().currentTime).toBeCloseTo(1.5, 5)
  })

  it('缓冲中换：不再转圈，新的接着放', async () => {
    const { buffering, playerOf, send, showFilm } = await openPage()
    starvedVideos.add(FIRST)
    send({ type: 'play' })

    starvedVideos.clear()
    await showFilm(film('<p></p>'))
    await waitFor(() => expect(playerOf().paused).toBe(false))
    expect(buffering().at(-1)).toBe(false)
  })

  it('新的加载期间旧播放器停着：媒体事件不会把它放起来', async () => {
    const { load, mount, playerOf, send } = await openPage()
    send({ type: 'play' })
    const old = playerOf()
    vi.stubGlobal('requestAnimationFrame', () => 0)
    load(film('<p></p>'))
    await waitFor(() => expect(mount.querySelectorAll('hyperframes-player')).toHaveLength(2))
    await waitFor(() => expect(old.paused).toBe(true))

    emitFrom(FIRST, 'progress')
    expect(old.paused).toBe(true)
  })

  it('final-cut 没了：不再放，也不再转圈', async () => {
    const { buffering, playerOf, playing, send } = await openPage()
    starvedVideos.add(FIRST)
    send({ type: 'play' })
    const shown = playerOf()

    send({ type: 'unload' })
    expect(buffering().at(-1)).toBe(false)
    expect(playing().at(-1)).toBe(false)
    finishBuffering(FIRST)
    expect(shown.paused).toBe(true)
  })
})
