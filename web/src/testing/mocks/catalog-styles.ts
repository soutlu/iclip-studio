import { http, HttpResponse } from 'msw'
import { MOCK_FAILING_STYLE_NO } from './catalog-images'
import { mockStyleFacts } from './tasks'

/**
 * 款号资料接口的桩：款号去首尾空格后原样查（区分大小写），查不到时品牌与 CT 都为 null；
 * 固定读取失败的款号同商品图，答 502。
 */
export const catalogStyleHandlers = [
  http.get('*/api/catalog-styles', ({ request }) => {
    const styleNo = new URL(request.url).searchParams.get('styleNo')?.trim() ?? ''
    if (styleNo === '') return HttpResponse.json({ detail: '款号不能为空' }, { status: 422 })
    if (styleNo === MOCK_FAILING_STYLE_NO)
      return HttpResponse.json({ detail: '品牌与 CT 读取失败' }, { status: 502 })
    return HttpResponse.json({ styleNo, ...mockStyleFacts(styleNo) })
  }),
]
