import type { ConsentRequestData } from '../consent.api'

/**
 * 页面上称呼对方的名字。结果发回本机时用客户端自报的名称；发往别的主机时只用回跳主机名：
 * 客户端可以自行注册任意名称，冒充熟悉的应用。
 */
export const connectionTarget = (request: ConsentRequestData): string =>
  request.returnsToThisDevice ? request.clientName || '本机应用' : request.redirectHost
