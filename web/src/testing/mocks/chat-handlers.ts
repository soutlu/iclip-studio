import type { PromptContent } from '@soutlu/cue-sdk'
import { http, HttpResponse, ws } from 'msw'
import type { ClientFrame } from '../chat-server'
import { textContent } from '../chat-turns'
import { SERVER_HELLO } from '../ws'
import { mockAuthUser } from './auth-user'
import {
  abortMockPrompt,
  decideMockApproval,
  playMockTurn,
  regenerateMockTurn,
  resetMockPlayback,
  steerMockPrompts,
  submitMockPrompt,
} from './chat-playback'
import { isMockChatStill, mockChats } from './chats'
import { type MockConversation, mockSessionEnvelope } from './conversations'
import {
  SHOTS_MOCK_PATH,
  touchMockShots,
  watchMockGenerations,
  watchMockProjectFiles,
} from './workspace'

const FS_CHANGE_DELAY_MS = 5000

const WORK_DONE_DELAY_MS = 2000

const justFinished = new Set<MockConversation>()

export const markMockJustFinished = (conversation: MockConversation) => {
  justFinished.add(conversation)
}

export const resetMockChatServer = () => {
  justFinished.clear()
  resetMockPlayback()
}

const noContent = () => new HttpResponse(null, { status: 204 })

const promptReply = (promptId: string, status: 'queued' | 'running') =>
  HttpResponse.json({ createdAt: new Date().toISOString(), promptId, status })

/** path-to-regexp 不支持 `:id:abort` 这种写法，从路径末段自己取编号。 */
const idBefore = (request: Request, action: string): string =>
  decodeURIComponent(new URL(request.url).pathname.split('/').at(-1) ?? '').replace(action, '')

const socket = ws.link('*/api/ws')

export const chatHandlers = [
  ...mockChats.handlers(),

  http.post(
    '*/api/conversations/:conversationId/interactions/:interactionId',
    async ({ params, request }) => {
      const { approved } = (await request.json()) as { approved: boolean }
      const outcome = decideMockApproval(
        String(params['conversationId']),
        String(params['interactionId']),
        approved,
      )
      if (outcome === 'missing')
        return HttpResponse.json({ detail: '这张卡不在等回应' }, { status: 404 })
      if (outcome === 'conflict')
        return HttpResponse.json({ detail: '这张卡已经做过决定了' }, { status: 409 })
      return noContent()
    },
  ),

  http.post('*/api/conversations/:conversationId/prompts', async ({ params, request }) => {
    const body = (await request.json()) as { content: PromptContent; prompt_id: string }
    const prompt = { content: body.content, promptId: body.prompt_id }
    return promptReply(body.prompt_id, submitMockPrompt(String(params['conversationId']), prompt))
  }),

  http.post('*/api/conversations/:conversationId/prompts:steer', async ({ params, request }) => {
    const { prompt_ids } = (await request.json()) as { prompt_ids: string[] }
    return steerMockPrompts(String(params['conversationId']), prompt_ids)
      ? noContent()
      : HttpResponse.json({ detail: '这条已经不在队列里了' }, { status: 404 })
  }),

  http.post('*/api/conversations/:conversationId/prompts/*', ({ params, request }) =>
    abortMockPrompt(String(params['conversationId']), idBefore(request, ':abort'))
      ? noContent()
      : HttpResponse.json({ detail: '这条早就结束了' }, { status: 409 }),
  ),

  http.post('*/api/conversations/:conversationId/turns/*', async ({ params, request }) => {
    const body = (await request.json()) as { content?: PromptContent; prompt_id: string }
    const accepted = regenerateMockTurn(
      String(params['conversationId']),
      idBefore(request, ':regenerate'),
      {
        promptId: body.prompt_id,
        ...(body.content === undefined ? {} : { content: body.content }),
      },
    )
    return accepted
      ? promptReply(body.prompt_id, 'running')
      : HttpResponse.json({ detail: '这一轮现在不能重新生成' }, { status: 409 })
  }),

  socket.addEventListener('connection', ({ client }) => {
    const send = (frame: unknown) => client.send(JSON.stringify(frame))
    const link = mockChats.connect(send)
    const sendAbout = (conversationId: string, type: string, payload: unknown) =>
      send({
        ...mockSessionEnvelope(conversationId),
        payload,
        session_id: conversationId,
        type,
      })
    send(SERVER_HELLO)

    setTimeout(() => {
      for (const conversation of justFinished) {
        conversation.lastRunId = crypto.randomUUID()
        conversation.completedAt = null
        sendAbout(conversation.id, 'event.session.updated', { ...conversation })
        sendAbout(conversation.id, 'event.session.work_changed', {
          busy: false,
          last_turn_reason: 'completed',
          pending_interaction: 'none',
        })
      }
    }, WORK_DONE_DELAY_MS)

    const opened = new Set<string>()
    const onFirstOpen = (conversationId: string) => {
      setTimeout(() => {
        if (!link.follows(conversationId) || !touchMockShots(conversationId)) return
        sendAbout(conversationId, 'event.fs.changed', {
          changes: [{ change: 'modified', path: SHOTS_MOCK_PATH }],
        })
      }, FS_CHANGE_DELAY_MS)
      if (!isMockChatStill(conversationId))
        playMockTurn(conversationId, {
          content: textContent('把这段素材拆一下'),
          promptId: crypto.randomUUID(),
        })
    }
    client.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      const frame = JSON.parse(event.data) as ClientFrame
      link.receive(frame)
      const conversationId = frame.session_id ?? ''
      if (frame.type !== 'subscribe' || opened.has(conversationId)) return
      if (!link.follows(conversationId)) return
      opened.add(conversationId)
      onFirstOpen(conversationId)
    })

    const unwatchGenerations = watchMockGenerations(({ conversationId, ...payload }) => {
      if (conversationId !== null) {
        sendAbout(conversationId, 'event.generation.changed', payload)
        return
      }
      send({
        owner_user_id: mockAuthUser.id,
        payload,
        timestamp: new Date().toISOString(),
        type: 'event.generation.changed',
      })
    })

    const unwatchProjectFiles = watchMockProjectFiles(({ change, conversationId, path }) => {
      if (link.follows(conversationId))
        sendAbout(conversationId, 'event.fs.changed', { changes: [{ change, path }] })
    })

    client.addEventListener('close', () => {
      unwatchGenerations()
      unwatchProjectFiles()
      link.close()
    })
  }),
]
