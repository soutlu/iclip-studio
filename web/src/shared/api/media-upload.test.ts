import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeMediaUpload } from '@/testing/media-upload'
import { server } from '@/testing/mocks/server'
import { errorMessageOf, UserFacingError } from './client'
import { checkUploadFile, uploadContentTypeOf, uploadMediaFile } from './media-upload'

const ID = 'f40a7a4b-90ec-438b-8bf0-9bde53a290fc'
const PUT_URL = `http://localhost/mock-oss/${ID}`
const ASSET = 'https://assets.example.com/asset'
const MIB = 1024 * 1024
const up = (
  name: string,
  type: string,
  kind: 'audio' | 'image' | 'video',
  size = 5,
  onProgress?: (r: number) => void,
) =>
  uploadMediaFile(
    Object.defineProperty(new File(['x'], name, { type }), 'size', { value: size }),
    kind,
    onProgress ? { onProgress } : undefined,
  )

const serveUpload = () => {
  const s = {
    confirmed: '',
    putHeaders: undefined as Record<string, string | null> | undefined,
    reqs: [] as string[],
    signed: undefined as unknown,
  }
  server.events.on('request:start', ({ request }) =>
    s.reqs.push(`${request.method} ${new URL(request.url).pathname}`),
  )
  server.use(
    http.post('*/api/uploads/sign', async ({ request }) => {
      const body = (await request.json()) as { contentType: string }
      s.signed = body
      return HttpResponse.json({
        upload: {
          expiresAt: '2026-09-06T12:00:00Z',
          headers: { 'Content-Type': body.contentType, 'x-upload-token': 't1' },
          url: PUT_URL,
        },
        uploadId: ID,
      })
    }),
    http.put(PUT_URL, ({ request }) => {
      s.putHeaders = {
        'Content-Type': request.headers.get('Content-Type'),
        'x-upload-token': request.headers.get('x-upload-token'),
      }
      return new HttpResponse(null, { status: 200 })
    }),
    http.post('*/api/uploads/:uploadId/confirm', async ({ params, request }) => {
      s.confirmed = await request.text()
      return HttpResponse.json(makeMediaUpload({ id: String(params['uploadId']), url: ASSET }))
    }),
  )
  return s
}

describe('uploadMediaFile', () => {
  const decode = vi.fn<typeof createImageBitmap>()
  const close = vi.fn()
  beforeEach(() => {
    close.mockReset()
    decode.mockReset().mockResolvedValue({ close, height: 1200, width: 800 })
    vi.stubGlobal('createImageBitmap', decode)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('视音频与图片上传、进度、尺寸解码及各阶段失败拦截', async () => {
    const s = serveUpload()
    const ratios: number[] = []
    await expect(up('片.mp4', 'video/mp4', 'video', 5, (r) => ratios.push(r))).resolves.toEqual({
      uploadId: ID,
      url: ASSET,
    })
    expect([s.signed, ratios.at(-1), s.reqs]).toEqual([
      { contentType: 'video/mp4', height: null, width: null },
      1,
      ['POST /api/uploads/sign', `PUT /mock-oss/${ID}`, `POST /api/uploads/${ID}/confirm`],
    ])

    decode.mockResolvedValueOnce({ close, height: 6000, width: 300 })
    await expect(up('图.png', 'image/png', 'image', 16 * MIB)).resolves.toMatchObject({
      url: ASSET,
    })
    expect([close.mock.calls.length, s.signed, s.putHeaders]).toEqual([
      1,
      { contentType: 'image/png', height: 6000, width: 300 },
      { 'Content-Type': 'image/png', 'x-upload-token': 't1' },
    ])

    s.reqs.length = 0
    decode.mockClear()
    await expect(up('a.gif', 'image/gif', 'image')).rejects.toThrow()
    await expect(up('a.png', 'image/png', 'image', 16 * MIB + 1)).rejects.toThrow()
    expect(decode).not.toHaveBeenCalled()

    decode.mockRejectedValueOnce(new DOMException('bad', 'InvalidStateError'))
    await expect(up('a.png', 'image/png', 'image')).rejects.toThrow('图片读取失败')
    close.mockClear()
    decode.mockResolvedValueOnce({ close, height: 1200, width: 299 })
    await expect(up('a.png', 'image/png', 'image')).rejects.toThrow('图片尺寸不符')
    expect([close.mock.calls.length, s.reqs]).toEqual([1, []])

    for (const [resp, msg] of [
      [() => new HttpResponse(null, { status: 403 }), '上传失败'],
      [() => HttpResponse.error(), '上传失败：网络连接失败，请检查网络后重试'],
    ] as const) {
      s.reqs.length = 0
      server.use(http.put(PUT_URL, resp))
      const err: unknown = await up('片.mov', 'video/quicktime', 'video').catch((e: unknown) => e)
      expect(err).toBeInstanceOf(UserFacingError)
      expect([errorMessageOf(err, '兜底'), s.reqs]).toEqual([
        msg,
        ['POST /api/uploads/sign', `PUT /mock-oss/${ID}`],
      ])
    }

    s.reqs.length = 0
    server.use(
      http.put(PUT_URL, () => new HttpResponse(null, { status: 200 })),
      http.post('*/api/uploads/:uploadId/confirm', () =>
        HttpResponse.json({ detail: '确认失败' }, { status: 422 }),
      ),
    )
    await expect(up('a.png', 'image/png', 'image')).rejects.toThrow('确认失败')
    expect(s.reqs).toHaveLength(3)

    s.reqs.length = 0
    server.use(
      http.post('*/api/uploads/sign', () =>
        HttpResponse.json({ detail: '签名不可用' }, { status: 503 }),
      ),
    )
    await expect(up('a.png', 'image/png', 'image')).rejects.toThrow('签名不可用')
    expect(s.reqs).toEqual(['POST /api/uploads/sign'])
  })

  it('反馈截图不限短边，确认时不报宽高；长边仍有上限', async () => {
    const s = serveUpload()
    const file = new File(['x'], '报错.png', { type: 'image/png' })
    decode.mockResolvedValueOnce({ close, height: 40, width: 800 })
    await expect(uploadMediaFile(file, 'image', { purpose: 'feedback' })).resolves.toEqual({
      uploadId: ID,
      url: ASSET,
    })
    expect([s.signed, s.confirmed]).toEqual([
      { contentType: 'image/png', height: 40, purpose: 'feedback', width: 800 },
      '',
    ])

    decode.mockResolvedValueOnce({ close, height: 6001, width: 800 })
    await expect(uploadMediaFile(file, 'image', { purpose: 'feedback' })).rejects.toThrow(
      '图片尺寸不符，无法上传；请使用长边不超过 6000 像素的图片',
    )
  })

  it('uploadContentTypeOf 与 checkUploadFile：类型与体积上限校验', () => {
    for (const [name, type, expected] of [
      ['夏日.m4a', 'audio/x-m4a', 'audio/mp4'],
      ['夏日.M4A', '', 'audio/mp4'],
      ['夏日.wav', 'audio/x-wav', 'audio/wav'],
      ['夏日.ogg', 'audio/ogg', undefined],
    ] as const) {
      expect(uploadContentTypeOf({ name, type }, 'audio')).toBe(expected)
    }
    expect(
      checkUploadFile({ name: '片头', size: 512 * MIB, type: 'video/quicktime' }, 'video'),
    ).toBe('video/quicktime')
    for (const [kind, file, reason] of [
      ['video', { name: 'a.webm', size: 1, type: 'video/webm' }, 'MP4 或 MOV'],
      ['video', { name: 'a.mp4', size: 512 * MIB + 1, type: 'video/mp4' }, '512 MB'],
      ['audio', { name: 'a.ogg', size: 1, type: 'audio/ogg' }, 'MP3、WAV 或 M4A'],
      ['audio', { name: 'a.mp3', size: 50 * MIB + 1, type: 'audio/mpeg' }, '50 MB'],
    ] as const)
      expect(() => checkUploadFile(file, kind)).toThrow(reason)
  })
})
