import type { BackgroundTask, Item, Notification, ToolCall, Turn } from '@soutlu/cue-sdk'
import { fileCall, say, toolCall, type TurnInfo, turnOf } from '../chat-turns'
import type { MockShowcase } from './chats'

const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()

const at = (day: string, time: string) => `2026-10-${day}T${time}Z`

const receipt = (callId: string) =>
  `Tool 'breakdown_video' is running in background (task ${callId}). This call is pending. Do not repeat or poll it; its result will arrive automatically. Continue independent work, or end your response.`

const breakdown = (
  callId: string,
  fileName: string,
  background: Omit<BackgroundTask, 'title'>,
  fields: Partial<ToolCall> = {},
): ToolCall =>
  toolCall(callId, 'breakdown_video', {
    background: { ...background, title: `拆解视频 ${fileName}` },
    display: { detail: fileName, kind: 'generic', summary: '拆解视频' },
    input: JSON.stringify({ video_url: `https://cdn.example.com/refs/${fileName}` }),
    output: receipt(callId),
    ...fields,
  })

const read = (id: string, path: string) => fileCall(id, 'read', path, { output: '已读取' })

const notice = (id: string, toolCallId: string, text: string): Notification => ({
  item_id: id,
  outcome: 'completed',
  status: 'ended',
  text,
  tool_call_id: toolCallId,
  type: 'notification',
})

const turn = (
  turnId: string,
  ordinal: number,
  prompt: string,
  steps: readonly (readonly Item[])[],
  fields: TurnInfo,
): Turn => turnOf({ ordinal, prompt, steps, turn_id: turnId, ...fields })

const UGG = 'call_bg_ugg'
const BOOTS = 'call_bg_boots'

export const backgroundShowcase: MockShowcase = {
  title: '后台任务展示',
  turns: () => [
    turn(
      'bg1',
      1,
      '参考 ugg-ref.mp4，给这款拖鞋做一条 15 秒的种草视频',
      [
        [
          breakdown(UGG, 'ugg-ref.mp4', {
            ended_at: at('10', '08:03:32'),
            outcome: 'completed',
            result: '视频拆解完毕，文档在 references/ugg-ref.md。',
            started_at: at('10', '08:00:20'),
            status: 'ended',
          }),
          read('bg1.1.f2', 'product-1.jpg'),
          read('bg1.1.f3', 'model.jpg'),
          say(
            'bg1.1.f4',
            '看完素材了，Brief 已写好。4 张产品图是同一款低帮绒面保暖拖鞋的 4 个配色。参考视频正在拆解中，拿到逐镜时间线后再写新片执行方案。',
          ),
        ],
        [
          notice('bg1.2.f1', UGG, '已拆解视频 ugg-ref.mp4'),
          read('bg1.2.f2', 'references/ugg-ref.md'),
          say(
            'bg1.2.f3',
            '拆解回来了。参考片是 13.2 秒、10 个镜头、4 个段落：滑板场扛板造型、上下分屏走路、三分屏多色、踩板收尾弹品牌字。',
          ),
        ],
      ],
      { ended_at: at('10', '08:04:10'), started_at: at('10', '08:00:00') },
    ),
    turn(
      'bg2',
      2,
      '再拆一条 boots-2.mp4 当参考',
      [
        [
          breakdown(BOOTS, 'boots-2.mp4', {
            ended_at: at('10', '09:04:00'),
            error: '视频无法解码',
            outcome: 'failed',
            started_at: at('10', '09:00:20'),
            status: 'ended',
          }),
          say('bg2.1.f2', '参考视频正在拆解中，先把产品卖点整理出来。'),
        ],
        [
          notice('bg2.2.f1', BOOTS, '拆解视频 boots-2.mp4 失败'),
          say('bg2.2.f2', '这条视频无法打开，请换一条参考视频再试。'),
        ],
      ],
      { ended_at: at('10', '09:04:20'), started_at: at('10', '09:00:00') },
    ),
    turn(
      'bg3',
      3,
      '拆一下 sneaker.mp4',
      [
        [
          breakdown(
            'call_bg_sneaker',
            'sneaker.mp4',
            {
              ended_at: at('10', '10:01:00'),
              outcome: 'interrupted',
              started_at: at('10', '10:00:20'),
              status: 'ended',
            },
            {
              error: '运行中断，这次调用没有结果',
              outcome: 'interrupted',
              output: undefined,
            },
          ),
          say('bg3.1.f2', '参考视频正在拆解中，拿到结果后再继续。'),
        ],
      ],
      {
        ended_at: at('10', '10:01:00'),
        outcome: 'interrupted',
        started_at: at('10', '10:00:00'),
      },
    ),
    turn(
      'bg4',
      4,
      '参考 loafer.mp4 再出一版',
      [
        [
          breakdown('call_bg_loafer', 'loafer.mp4', {
            started_at: secondsAgo(80),
            status: 'running',
          }),
          read('bg4.1.f2', 'brief.md'),
          say('bg4.1.f3', '参考视频正在拆解中，先按 Brief 调整卖点顺序。'),
        ],
      ],
      { started_at: secondsAgo(90), status: 'running' },
    ),
  ],
}

export const multipleBackgroundShowcase: MockShowcase = {
  title: '多个后台任务',
  turns: () => [
    turn(
      'bgm1',
      1,
      '两条参考视频都拆一下，再整理产品卖点',
      [
        [
          breakdown('call_bg_multi_ugg', 'ugg-ref.mp4', {
            started_at: secondsAgo(80),
            status: 'running',
          }),
          breakdown('call_bg_multi_boots', 'boots-2.mp4', {
            started_at: secondsAgo(42),
            status: 'running',
          }),
          say('bgm1.1.f3', '两条参考视频都在拆解，先把产品卖点整理出来。'),
        ],
      ],
      { started_at: secondsAgo(90), status: 'running' },
    ),
  ],
}
