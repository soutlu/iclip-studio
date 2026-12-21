import { http, HttpResponse } from 'msw'
import { MOCK_FAILING_STYLE_NO } from './catalog-images'
import { mockStyleFacts } from './tasks'

/** 商品库里没有的款号。 */
export const MOCK_MISSING_STYLE_NO = 'DEMO-404'

/**
 * 款号资料接口的桩：款号去首尾空格后原样查（区分大小写），这款没有某项资料时那一项为 null；
 * 固定读取失败的款号同商品图，答 502；商品库里没有的款号答 404。
 */
export const catalogStyleHandlers = [
  http.get('*/api/catalog-styles', ({ request }) => {
    const styleNo = new URL(request.url).searchParams.get('styleNo')?.trim() ?? ''
    if (styleNo === '') return HttpResponse.json({ detail: '款号不能为空' }, { status: 422 })
    if (styleNo === MOCK_FAILING_STYLE_NO)
      return HttpResponse.json({ detail: '品牌与 CT 读取失败' }, { status: 502 })
    if (styleNo === MOCK_MISSING_STYLE_NO)
      return HttpResponse.json(
        { code: 'catalog_style_not_found', detail: `商品库里没有款号 ${styleNo}，请核对款号` },
        { status: 404 },
      )
    return HttpResponse.json({ styleNo, ...mockStyleFacts(styleNo) })
  }),
]
