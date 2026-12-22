import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithTooltip } from '@/testing/render'
import { VideoPlayer } from './video-player'

const SRC = 'https://videos.example.test/take.mp4'
const stubPlayback = () => {
  const paused = new WeakMap<HTMLMediaElement, boolean>()
  const p = HTMLMediaElement.prototype
  vi.spyOn(p, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return paused.get(this) ?? true
  })
  vi.spyOn(p, 'play').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false)
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  vi.spyOn(p, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (paused.get(this) === false) {
      paused.set(this, true)
      this.dispatchEvent(new Event('pause'))
    }
  })
}
const prop = (v: HTMLVideoElement, k: string, value: unknown) =>
  Object.defineProperty(v, k, { configurable: true, value })
const loadMeta = (v: HTMLVideoElement) => {
  prop(v, 'duration', 10)
  fireEvent.loadedMetadata(v)
}
const videoOf = () => screen.getByLabelText<HTMLVideoElement>('成片', { selector: 'video' })
const btn = (name: string) => screen.getByRole('button', { name })
const buffering = () => screen.queryByRole('status', { name: '正在缓冲' })

describe('VideoPlayer', () => {
  beforeEach(stubPlayback)

  it('缓冲态与加载失败重试恢复进度', async () => {
    const user = userEvent.setup()
    const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      prop(this as HTMLVideoElement, 'error', null)
      this.currentTime = 0
      this.dispatchEvent(new Event('emptied'))
    })
    renderWithTooltip(<VideoPlayer label="成片" src={SRC} />)
    const video = videoOf()
    loadMeta(video)
    await user.click(btn('播放'))
    expect(buffering()).toBeVisible()
    prop(video, 'readyState', HTMLMediaElement.HAVE_ENOUGH_DATA)
    fireEvent.playing(video)
    expect(buffering()).not.toBeInTheDocument()
    prop(video, 'readyState', HTMLMediaElement.HAVE_CURRENT_DATA)
    fireEvent.waiting(video)
    expect(buffering()).toBeVisible()
    await user.click(btn('暂停'))
    expect(buffering()).not.toBeInTheDocument()

    video.currentTime = 6
    prop(video, 'error', { code: 2 })
    fireEvent.error(video)
    expect(screen.getByRole('alert')).toHaveTextContent('视频加载失败')
    await user.click(btn('重试'))
    expect(load).toHaveBeenCalledOnce()
    loadMeta(video)
    expect(video.currentTime).toBe(6)
  })
})
