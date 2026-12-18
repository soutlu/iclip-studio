import type { z } from 'zod'
import { apiFetch } from '@/shared/api/client'
import {
  type zPutFeedbackConversationsConversationIdFeedbackPromptIdPutBody,
  zPutFeedbackConversationsConversationIdFeedbackPromptIdPutResponse,
} from '@/shared/api/generated/zod.gen'

export type FeedbackIn = z.input<
  typeof zPutFeedbackConversationsConversationIdFeedbackPromptIdPutBody
>

/** 提交或整行覆盖某一轮回复的反馈；同一 `promptId` 再提交会替换上次的全部内容。 */
export const submitFeedback = async (
  conversationId: string,
  promptId: string,
  body: FeedbackIn,
): Promise<void> => {
  await apiFetch(
    `/conversations/${conversationId}/feedback/${encodeURIComponent(promptId)}`,
    zPutFeedbackConversationsConversationIdFeedbackPromptIdPutResponse,
    { body, fallbackErrorMessage: '反馈提交失败，请重试', method: 'PUT' },
  )
}
