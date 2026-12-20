// 不依赖请求客户端：MCP 卡片也直接用
// 接口给的颜色名多是全大写，显示时按空格或连字符分词、首字母大写：DARK BROWN → Dark Brown
export const colorDisplayName = (color: string) =>
  color.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (head) => head.toUpperCase())
