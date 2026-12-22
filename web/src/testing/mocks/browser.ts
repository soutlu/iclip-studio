import { http } from 'msw'
import { setupWorker } from 'msw/browser'
import sampleWideUrl from '../fixtures/sample-video-wide.mp4?no-inline'
import sampleVideoUrl from '../fixtures/sample-video.mp4?no-inline'
import { mcpApprovalCalls, publishApproval } from './approval-showcase'
import { markMockJustFinished } from './chat-handlers'
import { COVER_APPROVAL, markMockAwaitingApproval, markMockShowcase } from './chats'
import { mockLatestMasterUrls, mockVideoProgress } from './conversations'
import {
  addMockCollection,
  addMockConversation,
  addMockUser,
  handlers,
  mockGovernor,
  shareMockSession,
  type MockUser,
} from './handlers'
import { mcpExpiredShowcase, seedMockMcpConnections } from './mcp-connections'
import { seedDemoTasks } from './demo-tasks'
import { seedMockFilm } from './film'
import { backgroundShowcase, multipleBackgroundShowcase } from './background-showcase'
import { toolShowcase } from './tool-showcase'
import {
  persistMockProjects,
  seedMockMusic,
  seedMockReplicaWorkspace,
  seedMockSubtitles,
  seedMockWorkspace,
} from './workspace'
import { seedSidebarHistory } from './sidebar-history'

const DEMO_CONVERSATIONS = [
  '夜景延时素材生成',
  '夏季亚麻系列广告',
  '通勤背包短视频',
  '亚麻衬衫二剪',
  '产品宣传片 · 分镜生成中',
]

const seeded = DEMO_CONVERSATIONS.map((title, index) =>
  addMockConversation(
    title,
    new Date(Date.now() - (DEMO_CONVERSATIONS.length - index) * 3600_000).toISOString(),
    undefined,
    `0d3e5a10-7c4b-4e2f-9a61-00000000000${index + 1}`,
  ),
)

const awaiting = seeded.at(-1)
if (awaiting !== undefined) {
  awaiting.activity = { busy: true, lastTurnReason: null, pendingInteraction: 'approval' }
  markMockAwaitingApproval(awaiting.id, {
    ...COVER_APPROVAL,
    calls: [...COVER_APPROVAL.calls, ...mcpApprovalCalls(window.location.origin)],
  })
}

const unseen = seeded[3]
if (unseen !== undefined) {
  unseen.activity = { busy: false, lastTurnReason: 'completed', pendingInteraction: 'none' }
  markMockJustFinished(unseen)
}

const withShots = seeded[0]
if (withShots !== undefined) {
  seedMockWorkspace(withShots.id, { httpFrames: true })
  seedMockMusic(withShots.id)
  seedMockSubtitles(withShots.id)
  mockVideoProgress.set(withShots.id, 'running')
}

const queuedVideo = seeded[3]
if (queuedVideo !== undefined) mockVideoProgress.set(queuedVideo.id, 'queued')

const withoutImages = addMockConversation('无图分镜草稿')
seedMockWorkspace(withoutImages.id, { withoutImages: true })

const toolShowcaseConversation = addMockConversation(toolShowcase.title)
seedMockWorkspace(toolShowcaseConversation.id, { httpFrames: true })
markMockShowcase(toolShowcaseConversation.id, toolShowcase)

for (const showcase of [backgroundShowcase, multipleBackgroundShowcase]) {
  markMockShowcase(addMockConversation(showcase.title).id, showcase)
}

seedMockMcpConnections(window.localStorage)
shareMockSession(window.localStorage, window.opener !== null)
const mcpShowcaseConversation = addMockConversation(mcpExpiredShowcase.title)
seedMockWorkspace(mcpShowcaseConversation.id, { httpFrames: true })
markMockShowcase(mcpShowcaseConversation.id, mcpExpiredShowcase)
const publishing = addMockConversation('爆款脚本复刻')
publishing.agentId = 'replica'
publishing.activity = { busy: true, lastTurnReason: null, pendingInteraction: 'approval' }
markMockAwaitingApproval(publishing.id, publishApproval)

const film = addMockConversation('穿搭种草 · 12 秒')
seedMockFilm(film.id)

const replica = addMockConversation('乐福鞋 · 完全复刻')
seedMockReplicaWorkspace(replica.id)

const linen = addMockCollection('夏季亚麻系列')
seeded.slice(1, 3).forEach((conversation) => {
  conversation.collectionId = linen.id
})

const governorShots = addMockConversation(
  '治理者 · 秋冬企划样片',
  new Date(Date.now() - 30 * 60_000).toISOString(),
  mockGovernor.id,
)
seedMockWorkspace(governorShots.id, { httpFrames: true })
mockVideoProgress.set(governorShots.id, 'running')
const governorDone = addMockConversation(
  '治理者 · 门店陈列参考',
  new Date(Date.now() - 4 * 3600_000).toISOString(),
  mockGovernor.id,
)
governorDone.activity = { ...governorDone.activity, lastTurnReason: 'completed' }
governorDone.lastRunId = 'run-governor-1'

const department = (id: number, name: string) => ({
  id,
  leaderUserId: null,
  leaderUserUid: '',
  name,
  order: null,
  parentId: null,
  parentUid: '',
  source: 'feishu',
  type: 'department',
  uid: `od-${id}`,
})

const wang = addMockUser('小王', undefined, {
  departments: [department(1, '内容中心')],
  username: 'Wang.Xiao',
})

// 「设置 → 用户」的样例：不同角色和配置组，一个长名字看折行，人数够列表滚动
const sampleUsers: [string, Partial<MockUser>][] = [
  ['李思远', { departments: [department(2, '市场部')], modelGroup: 'mkt', roles: ['admin'] }],
  ['陈晓', { departments: [department(3, '电商运营部')], modelGroup: 'ecom' }],
  ['赵一鸣', { roles: ['viewer'] }],
  [
    '欧阳慕容雪晴',
    {
      departments: [
        department(4, '华东区域新零售事业部内容中心短视频组'),
        department(1, '内容中心'),
      ],
      modelGroup: 'mkt',
    },
  ],
  [
    '周宁',
    { departments: [department(2, '市场部')], roles: ['viewer', 'editor'], username: 'Zhou.Ning' },
  ],
  ['孙悦', { departments: [department(3, '电商运营部')], modelGroup: 'ecom', roles: ['viewer'] }],
  ['吴桐', { departments: [department(1, '内容中心')] }],
  ['郑佳', { roles: ['viewer'] }],
  ['冯磊', { departments: [department(2, '市场部')], roles: ['admin'] }],
]
for (const [displayName, overrides] of sampleUsers) addMockUser(displayName, undefined, overrides)
const wangRunning = addMockConversation('小王 · 秋季新品短片', undefined, wang.id)
wangRunning.activity = { busy: true, lastTurnReason: null, pendingInteraction: 'none' }
const wangDone = addMockConversation(
  '小王 · 通勤鞋开箱',
  new Date(Date.now() - 2 * 3600_000).toISOString(),
  wang.id,
)
wangDone.activity = { busy: false, lastTurnReason: 'completed', pendingInteraction: 'none' }
wangDone.lastRunId = 'run-wang-1'

mockLatestMasterUrls.set(replica.id, sampleVideoUrl)
mockLatestMasterUrls.set(governorDone.id, sampleWideUrl)
mockLatestMasterUrls.set(wangDone.id, sampleVideoUrl)

seedDemoTasks([
  ...seeded,
  withoutImages,
  film,
  replica,
  governorShots,
  governorDone,
  wangRunning,
  wangDone,
])

const sidebarHistoryCount = Number(window.localStorage.getItem('cue.mock.sidebar-history-count'))
if (sidebarHistoryCount > 0) seedSidebarHistory(sidebarHistoryCount)

persistMockProjects(window.sessionStorage)

export const worker = setupWorker(...handlers)

const pausedResponses = new Map<string, () => void>()

const mockResponseGate = {
  pause(pathname: string) {
    if (pausedResponses.has(pathname)) return
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    pausedResponses.set(pathname, release)
    worker.use(
      http.all(`*${pathname}`, async () => {
        await released
      }),
    )
  },
  release(pathname: string) {
    pausedResponses.get(pathname)?.()
    pausedResponses.delete(pathname)
  },
}
Object.assign(window, { cueMockResponses: mockResponseGate })
