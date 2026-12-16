import type { ConsentRequestData } from '../consent.api'

export const clientLabel = (request: ConsentRequestData) =>
  `「${request.clientName ?? '未命名客户端'}」`
