import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { server } from '@/testing/mocks/server'
import { ApiError, apiFetch, errorMessageOf, UserFacingError } from './client'

const FALLBACK = '读取示例失败'
const readProbe = () =>
  apiFetch('/probe', z.object({ title: z.string() }), { fallbackErrorMessage: FALLBACK })
const failOf = async (respond: () => Response): Promise<ApiError> => {
  server.use(http.get('*/api/probe', respond))
  const err: unknown = await readProbe().catch((r: unknown) => r)
  expect(err).toBeInstanceOf(ApiError)
  return err as ApiError
}

describe('apiFetch 与 errorMessageOf', () => {
  it('schema/非 JSON/网络异常抛 status 0 纯中文兜底并保留 cause', async () => {
    for (const [respond, cause] of [
      [() => HttpResponse.json({ title: 42 }), z.ZodError],
      [() => new HttpResponse('<html>ok</html>', { status: 200 }), SyntaxError],
      [() => HttpResponse.error(), TypeError],
    ] as const) {
      const err = await failOf(respond)
      expect(err.status).toBe(0)
      expect(err.message.startsWith(`${FALLBACK}：`)).toBe(true)
      expect(err.message).not.toMatch(/[A-Za-z]/)
      expect(err.cause).toBeInstanceOf(cause)
    }
  })

  it('HTTP 失败保留状态码、安全中文文案与 JSON body，errorMessageOf 仅信任显式错误', async () => {
    const envelope = { detail: '被拦下', problems: [{ message: '请选择模型', path: 'model' }] }
    for (const [respond, status, message, body] of [
      [() => HttpResponse.json(envelope, { status: 422 }), 422, `${FALLBACK}：被拦下`, envelope],
      [
        () => HttpResponse.json({ message: 'boom' }, { status: 500 }),
        500,
        FALLBACK,
        { message: 'boom' },
      ],
      [
        () => HttpResponse.json({ detail: [{ msg: 'req' }] }, { status: 422 }),
        422,
        FALLBACK,
        { detail: [{ msg: 'req' }] },
      ],
      [() => new HttpResponse('Bad Gateway', { status: 502 }), 502, FALLBACK, undefined],
      [
        () => new HttpResponse('<!doctype html><title>502</title>', { status: 502 }),
        502,
        FALLBACK,
        undefined,
      ],
    ] as const) {
      const err = await failOf(respond)
      expect([err.status, err.message, err.body]).toEqual([status, message, body])
    }

    expect(errorMessageOf(new ApiError(503, '维护中'), FALLBACK)).toBe('维护中')
    expect(errorMessageOf(new UserFacingError('维护中'), FALLBACK)).toBe('维护中')
    for (const raw of [
      new TypeError('Failed to fetch'),
      new Error('raw'),
      'str',
      { message: 'x' },
      undefined,
    ]) {
      expect(errorMessageOf(raw, FALLBACK)).toBe(FALLBACK)
    }
  })
})
