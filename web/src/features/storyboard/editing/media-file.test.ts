import { beforeEach, describe, expect, it, vi } from 'vitest'
import { errorMessageOf } from '@/shared/api/client'
import { readAudioPeaks, readKeyframes } from './media-file'

type Block = { timestamp: number; sampleRate: number; channels: number[][] }
const m = vi.hoisted(() => ({
  kf: [] as number[],
  dur: 0,
  audio: null as Block[] | null | 'bad',
  disposed: 0,
}))

vi.mock('mediabunny', () => {
  const at = (i: number) => (m.kf[i] === undefined ? null : { timestamp: m.kf[i] })
  class Input {
    getPrimaryVideoTrack = async () => ({})
    getPrimaryAudioTrack = async () =>
      m.audio === null ? null : { canDecode: async () => m.audio !== 'bad' }
    computeDuration = async () => m.dur
    dispose = () => void (m.disposed += 1)
  }
  class AudioSampleSink {
    async *samples() {
      for (const b of Array.isArray(m.audio) ? m.audio : []) {
        yield {
          timestamp: b.timestamp,
          sampleRate: b.sampleRate,
          numberOfFrames: b.channels[0]?.length ?? 0,
          numberOfChannels: b.channels.length,
          copyTo: (t: Float32Array, o: { planeIndex: number }) =>
            t.set(b.channels[o.planeIndex] ?? []),
          close: () => {},
        }
      }
    }
  }
  class EncodedPacketSink {
    getFirstKeyPacket = async () => at(0)
    getNextKeyPacket = async (p: { timestamp: number }) => at(m.kf.indexOf(p.timestamp) + 1)
  }
  const f = {}
  return {
    AudioSampleSink,
    EncodedPacketSink,
    Input,
    MP3: f,
    MP4: f,
    QTFF: f,
    UrlSource: class {},
    WAVE: f,
  }
})

describe('media-file', () => {
  beforeEach(() =>
    Object.assign(m, { kf: [0, 1.916667, 4.208333, 6.5], dur: 8.0416, audio: null, disposed: 0 }),
  )

  it('readKeyframes 毫秒取整、释放并拒无效时长；readAudioPeaks 归一化/无声/解码错误', async () => {
    const url = 'https://oss.example.com/take.mp4'
    expect(await readKeyframes(url)).toEqual({ keyframes: [0, 1.917, 4.208, 6.5], duration: 8.042 })
    for (const bad of [0, -1, Infinity, NaN]) {
      m.dur = bad
      await expect(readKeyframes(url)).rejects.toThrow('视频时长无效')
    }
    expect(m.disposed).toBe(5)

    m.disposed = 0
    m.dur = 0.06
    const ch1 = [0.1, -0.2, 0.05, 0]
    const ch2 = [0, 0.1, -0.4, 0]
    m.audio = [
      { timestamp: 0, sampleRate: 100, channels: [ch1, ch2] },
      {
        timestamp: 0.04,
        sampleRate: 100,
        channels: [
          [0.8, 0],
          [0, 0],
        ],
      },
    ]
    const peaks = await readAudioPeaks(url)
    expect(peaks).toEqual({
      rate: 50,
      peaks: [expect.closeTo(0.25), expect.closeTo(0.5), 1],
      duration: 0.06,
    })
    m.audio = null
    expect(await readAudioPeaks(url)).toBeNull()
    m.audio = 'bad'
    const err = await readAudioPeaks(url).then(
      () => undefined,
      (r: unknown) => r,
    )
    expect(errorMessageOf(err, '兜底')).toBe('当前浏览器无法解码该视频的原声')
    expect(m.disposed).toBe(3)
  })
})
