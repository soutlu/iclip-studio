import { RequestError } from '@soutlu/cue-sdk'
import { apiErrorOf, networkErrorOf } from '@/shared/api/client'

/** 把 SDK 操作的失败换成可以直接给用户看的报错。 */
export const chatRequest = async <T>(work: Promise<T>, fallbackMessage: string): Promise<T> => {
  try {
    return await work
  } catch (error) {
    throw error instanceof RequestError
      ? apiErrorOf(error.status, error.body, fallbackMessage)
      : networkErrorOf(error, fallbackMessage)
  }
}
