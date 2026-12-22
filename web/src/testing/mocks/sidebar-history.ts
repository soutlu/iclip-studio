import { addMockCollection, addMockConversation } from './conversations'

export const seedSidebarHistory = (count: number) => {
  const collection = addMockCollection('历史任务合集')
  collection.id = '10000000-0000-4000-8000-000000000000'
  const newestAt = Date.now()
  for (let number = 1; number <= count; number += 1) {
    const conversation = addMockConversation(
      `历史任务 ${String(number).padStart(4, '0')}`,
      new Date(newestAt - number * 60_000).toISOString(),
      undefined,
      `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
    )
    conversation.collectionId = collection.id
  }
}
