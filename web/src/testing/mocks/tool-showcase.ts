import type { Item, ToolCall, Turn } from '@soutlu/cue-sdk'
import { fileCall, say, think, toolCall, type TurnInfo, turnOf } from '../chat-turns'
import type { MockShowcase } from './chats'

const numbered = (lines: readonly string[]) =>
  lines.map((line, index) => `${String(index + 1).padStart(6)}\t${line}`).join('\n')

const STORYBOARD_LINES = [
  '## 角色设定',
  '',
  '- [人物「模特」：二十五岁上下，浅金色直发到肩，深蓝色圆领卫衣配高腰阔腿牛仔裤]',
  '- [场景「门厅」：暖木色墙面，长椅靠窗，午后侧光]',
  '',
  '## 剪辑形式',
  '',
  '以硬切为主，第 2 镜叠化转场，其余镜头保持正常播放速度。',
]

const SHOT_BEFORE = [
  '{',
  '  "index": 2,',
  '  "seconds": 11,',
  '  "camera": "近景",',
  '  "prompt": "衬衫袖口"',
  '}',
].join('\n')

const SHOT_AFTER = [
  '{',
  '  "index": 2,',
  '  "seconds": 4,',
  '  "camera": "中景",',
  '  "prompt": "阳光穿过亚麻衬衫的袖口，织物的纹理清楚可见"',
  '}',
].join('\n')

const SHOTS_FILE_TEXT = `{
  "aspect_ratio": "9:16",
  "shots": [
    {
      "index": 1,
      "prompt": {
        "global_settings": "人物与门厅保持一致，午后侧光。",
        "timeline": [
          {
            "timestamps": [
              0.0,
              2.0
            ],
            "prompt": "开场，模特提着帆布包走出门厅 @Image1。",
            "image_indexes": [
              1
            ]
          },
          {
            "timestamps": [
              2.0,
              6.0
            ],
            "prompt": "她抬头看向前方，镜头缓推。",
            "image_indexes": []
          }
        ]
      },
      "seconds": 6,
      "image_urls": [
        "https://cdn.example.com/frames/door-1.jpg"
      ]
    }
  ]
}`

const FAILED = { outcome: 'failed' } as const

const editShots = (id: string, fields: Partial<ToolCall>, after = SHOT_AFTER): ToolCall =>
  fileCall(id, 'edit', 'video_shot.json', {
    display: {
      after,
      before: SHOT_BEFORE,
      kind: 'file_io',
      operation: 'edit',
      path: 'video_shot.json',
    },
    ...fields,
  })

const readShots = (id: string): ToolCall =>
  fileCall(id, 'read', 'video_shot.json', {
    metadata: { lines: 6, path: 'video_shot.json', truncated: false },
    output: numbered(SHOT_AFTER.split('\n')),
    view: 'file_content',
  })

const turn = (
  ordinal: number,
  prompt: string,
  items: readonly Item[],
  fields: TurnInfo = {},
): Turn =>
  turnOf({
    duration_ms: 12_000,
    ended_at: `2026-08-31T0${ordinal}:00:12Z`,
    ordinal,
    prompt,
    started_at: `2026-08-31T0${ordinal}:00:00Z`,
    steps: [items],
    ...fields,
  })

const toolShowcaseTurns = (): Turn[] => [
  turn(1, '把拍摄需求里的 6 个镜头整理成分镜，总时长控制在 30 秒。', [
    think('t1.1.f1', '先看拍摄需求里的硬性要求，再按 30 秒给 6 个镜头分配时长，最后写进分镜表。', {
      duration_ms: 3200,
    }),
    fileCall('call_t1_f2', 'read', 'storyboard.md', {
      metadata: { lines: STORYBOARD_LINES.length, path: 'storyboard.md', truncated: true },
      output: `${numbered(STORYBOARD_LINES)}\n[还有 9 行没读，用 offset=9 接着读]`,
      view: 'file_content',
    }),
    fileCall('call_t1_f3', 'write', 'video_shot.json', {
      display: {
        content: SHOTS_FILE_TEXT,
        kind: 'file_io',
        operation: 'write',
        path: 'video_shot.json',
      },
      metadata: { chip: '1 组 · 2 镜 · 6 秒' },
      name: 'write_video_shots',
      output: '镜头组 prompt 表已交付到 video_shot.json：1 个镜头组，2 个镜头，合计 6 秒。',
    }),
    editShots(
      'call_t1_f4',
      {
        ...FAILED,
        error: '第 2 组的提示词有 4312 字，超过 4000 字，请精简这一组的全局设定。',
      },
      SHOT_AFTER.replace('4,', '"4s",'),
    ),
    editShots('call_t1_f5', {
      metadata: { added: 3, removed: 3 },
      output: '已改 video_shot.json',
    }),
    say(
      't1.1.f6',
      '分镜整理好了，6 个镜头合计 30 秒。\n\n- 镜头 2、3 压到 3–4 秒，给第 4 个户外镜头留出 6 秒；\n- 收尾 8 秒，品牌字样在最后 2 秒入画。',
    ),
  ]),
  turn(2, '把剪辑说明也写一份，再看看哪些镜头写了运镜。', [
    readShots('call_t2_f1'),
    fileCall('call_t2_f2', 'write', 'notes/剪辑说明.md', {
      ...FAILED,
      approval: { interaction_id: 'appr_showcase', state: 'rejected' },
      display: {
        content: '# 剪辑说明\n\n按分镜顺序粗剪，总长 30 秒。',
        kind: 'file_io',
        operation: 'write',
        path: 'notes/剪辑说明.md',
      },
      error: '用户拒绝了这次调用',
    }),
    toolCall('call_t2_search', 'search_files', {
      display: { kind: 'search', query: '运镜' },
      metadata: {
        matches: [
          { file: 'storyboard.md', line: 8, text: '以硬切为主，第 2 镜叠化转场' },
          {
            file: 'video/night-city-timelapse-9a3f2c1d.md',
            line: 2,
            text: '全程以固定机位与慢速摇移呈现车流与灯光',
          },
        ],
        query: '运镜',
        truncated: false,
      },
      output: 'storyboard.md:8\t以硬切为主\nvideo/night-city-timelapse-9a3f2c1d.md:2\t固定机位',
      view: 'search_results',
    }),
    say('t2.1.f4', '剪辑说明这次没写。写了运镜的是拉片表和夜景素材说明。'),
  ]),
  turn(
    3,
    '第 3 个镜头改成 4 秒，顺便把画面重新生成一下。',
    [
      readShots('call_t3_f1'),
      editShots('call_t3_f2', {
        error: '运行中断，这次调用没有结果',
        outcome: 'interrupted',
      }),
    ],
    {
      error: 'RunAborted: tool_error_unrecoverable\nrun_8f3a1c27 · step 7 · 2026-10-01 14:22:10',
      outcome: 'failed',
    },
  ),
]

export const toolShowcase: MockShowcase = {
  title: '工具过程展示',
  turns: toolShowcaseTurns,
}
