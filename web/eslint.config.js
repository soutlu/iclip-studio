import eslintReact from '@eslint-react/eslint-plugin'
import js from '@eslint/js'
import pluginQuery from '@tanstack/eslint-plugin-query'
import configPrettier from 'eslint-config-prettier'
import jsxA11y from 'eslint-plugin-jsx-a11y-x'
import boundaries from 'eslint-plugin-boundaries'
import checkFile from 'eslint-plugin-check-file'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const LUCIDE_LOCK = {
  name: 'lucide-react',
  message:
    '图标只经 @/shared/icons 的 Icon 使用语义名称；新图形先加进 src/shared/icons/registry.ts 的注册表',
}
const LUCIDE_DEEP = ['lucide-react/*']

const RADIX_LOCK = {
  name: 'radix-ui',
  importNames: [
    'ContextMenu',
    'Dialog',
    'DropdownMenu',
    'Popover',
    'Slider',
    'Switch',
    'Tabs',
    'ToggleGroup',
    'Tooltip',
  ],
  message:
    '这些 primitive 已有契约组件：Dialog → @/shared/ui/dialog，DropdownMenu、ContextMenu → @/shared/ui/menu，ToggleGroup → @/shared/ui/chip，Popover → @/shared/ui/popup，Tooltip → @/shared/ui/tooltip，Switch → @/shared/ui/switch，Tabs → @/shared/ui/tabs，Slider → @/shared/ui/slider；缺变体请扩展共用组件，勿自制',
}
const SONNER_LOCK = {
  name: 'sonner',
  message: '提示消息只经 @/shared/ui/toast 使用，不直接导入 sonner',
}

// 原生请求只留给几个底层文件：接口客户端本体、预签名直传、素材下载与解码、final-cut 读组件库文件
const FETCH_ALLOWED_FILES = [
  'src/shared/api/client.ts',
  'src/shared/api/media-upload.ts',
  'src/shared/api/media-download.ts',
  'src/features/storyboard/final-cut/final-cut.api.ts',
  'src/features/storyboard/final-cut/carve-decode.ts',
  'src/features/storyboard/final-cut/component-catalog.ts',
]
const FETCH_MESSAGE =
  '不直接用原生 fetch / XMLHttpRequest：后端接口用 @/shared/api/client 的 apiFetch（要读响应头或状态码用 apiFetchWithResponse）；媒体上传与下载用 @/shared/api/media-upload 与 media-download'
const NO_RAW_FETCH_GLOBALS = ['fetch', 'XMLHttpRequest'].map((name) => ({
  name,
  message: FETCH_MESSAGE,
}))
const NO_RAW_FETCH_PROPERTIES = ['window', 'globalThis'].flatMap((object) =>
  ['fetch', 'XMLHttpRequest'].map((property) => ({ object, property, message: FETCH_MESSAGE })),
)

// composition/ 也被渲染服务在 Node 里导入，浏览器全局对象和仓内其他模块在那边都不存在
const COMPOSITION_DIR = 'src/features/storyboard/final-cut/composition'
const NO_BROWSER_GLOBALS = [
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
].map((name) => ({
  name,
  message: 'composition/ 也在 Node 里跑，不用浏览器全局对象：需要的值由调用方作为参数传进来',
}))
const NO_IMPORT_OUTSIDE_COMPOSITION = {
  regex: '^(@/|\\.\\.(/|$))',
  message: 'composition/ 也在 Node 里跑，只导入本目录文件和 npm 包，不导入目录外的仓内模块',
}

// 语法级禁令（no-restricted-syntax 同名规则整块覆盖，所以各处按需拼这几条）
const NO_DEFAULT_EXPORT = {
  selector: 'ExportDefaultDeclaration',
  message: '只用具名导出：default 导出让每个调用点各起各的名字，rg 找不全用例',
}
const NO_RAW_IMPORT_META_ENV = {
  selector: 'MemberExpression[object.type="MetaProperty"][property.name="env"]',
  message: '前端不读取 import.meta.env：后端走同源代理，启动参数只在 vite.config.ts 中读取',
}
const NO_MOCK_LOCAL_MODULE = {
  selector:
    'CallExpression[callee.object.name="vi"][callee.property.name="mock"] > Literal[value=/^(@\\/|\\.)/]',
  message: '不 vi.mock 同仓模块：渲染真实子树，网络走 MSW',
}
const NO_STUB_FETCH = [
  'CallExpression[callee.object.name="vi"][callee.property.name="spyOn"][arguments.1.value="fetch"]',
  'CallExpression[callee.object.name="vi"][callee.property.name="stubGlobal"][arguments.0.value="fetch"]',
].map((selector) => ({
  selector,
  message: '测试不替换 fetch：网络请求用 MSW 的 server.use(...) 模拟',
}))
const NO_RAW_FIELD = {
  selector:
    'JSXOpeningElement[name.name=/^(input|textarea|select)$/]:not(:has(JSXAttribute[name.name="type"][value.value="file"]))',
  message:
    '业务代码不手写裸 <input> / <textarea> / <select>：用 @/shared/ui/field 的 Input、Textarea、Select（type="file" 的 <input> 除外）；缺变体请扩展共用组件，勿自制',
}
// 选择器里方括号外出现「. + 名字」就是类选择器；方括号整段跳过，属性值里的点（如 [src$=".mp4"]）不算
const CLASS_SELECTOR = '/^(?:[^[\\]]|\\[[^\\]]*\\])*\\.-?[_a-zA-Z]/'
const NO_CLASS_SELECTOR_CALL = (callee, message) =>
  [
    `CallExpression[callee.property.name=${callee}] > Literal[value=${CLASS_SELECTOR}]`,
    `CallExpression[callee.property.name=${callee}] > TemplateLiteral > TemplateElement:first-child[value.raw=${CLASS_SELECTOR}]`,
  ].map((selector) => ({ selector, message }))
const CLASS_LOOKUP_MESSAGE =
  '测试不按 CSS 类名找元素：优先用 getByRole 配无障碍名称，必要时用 getByTestId（仅音视频等无角色节点按标签或属性查）'
const NO_CLASS_QUERY = NO_CLASS_SELECTOR_CALL('/^querySelector(All)?$/', CLASS_LOOKUP_MESSAGE)
const NO_CLASS_LOCATOR = NO_CLASS_SELECTOR_CALL('"locator"', CLASS_LOOKUP_MESSAGE)
const NO_CLASS_ASSERTION = {
  selector: 'MemberExpression[property.name="toHaveClass"]',
  message: '测试不断言 CSS 类名：断言用户能感知的状态（角色、无障碍名称、aria 属性、文字）',
}
const UNIT_TEST_SYNTAX = [
  NO_DEFAULT_EXPORT,
  NO_RAW_IMPORT_META_ENV,
  NO_MOCK_LOCAL_MODULE,
  ...NO_STUB_FETCH,
  ...NO_CLASS_QUERY,
  NO_CLASS_ASSERTION,
]
const NO_RENDER_HOOK = {
  selector: 'CallExpression[callee.name="renderHook"]',
  message: '业务模块的 Hook 经界面测：挂出用它的组件、模拟用户操作；复杂计算抽成纯函数直接测',
}
const NO_HARDCODED_USERNAME_AUTH = {
  selector:
    'BinaryExpression[operator=/^[!=]==?$/]:has(MemberExpression[property.name="username"]):has(Literal[value=/^.+$/])',
  message: '权限控制只看 user.permissions，严禁在代码里写死用户名白名单',
}
const NO_E2E_SCREENSHOT = {
  selector: 'CallExpression[callee.property.name=/^(screenshot|toHaveScreenshot)$/]',
  message: '正式 E2E 测试只写断言，不留截图调用；验收截图放 .artifacts/design-qa/',
}

// 单个源码文件的有效行上限：空行和只有注释的行不计，测试和 Mock 数据另算。超了就按职责拆成几个模块
const MAX_LINES = 500
const maxLines = (max) => ['error', { max, skipBlankLines: true, skipComments: true }]

// 加上限时已经超过的存量文件和它们当时的有效行，只减不增：改到这些文件时顺手拆，
// 拆到上限以内就从表里删掉；变短了但还没到上限以内的，把数字改小
const OVERSIZED_FILES = {
  'src/features/agent-config/components/mcp-server-panel.tsx': 520,
  'src/features/agent-config/components/mcp-server-sections.tsx': 549,
  'src/features/agent-config/components/provider-forms.tsx': 711,
  'src/features/agent-config/components/provider-panel.tsx': 547,
  'src/features/agent-config/components/skill-editor.tsx': 550,
  'src/features/audit/components/overview-sections.tsx': 533,
  'src/features/audit/overview-model.ts': 518,
  'src/features/library/components/library-tag-admin.tsx': 623,
  'src/features/storyboard/editing/editor-preview.tsx': 538,
  'src/features/storyboard/editing/timeline.tsx': 507,
  'src/features/storyboard/film/film-reader.tsx': 544,
  'src/features/storyboard/final-cut/audio-tab.tsx': 738,
  'src/features/storyboard/final-cut/preview-page.ts': 731,
  'src/features/storyboard/image-edit/annotation-canvas.tsx': 642,
  'src/features/storyboard/video-editor/editor-timeline.tsx': 1393,
  'src/features/storyboard/video-editor/video-editor.tsx': 1027,
  'src/routes/-sidebar-conversations.tsx': 798,
}

// 测试文件的有效行上限，算法同上（src/testing/ 下的辅助与 Mock 数据不算）。超了就按场景拆成几个测试文件
const MAX_TEST_LINES = 800
const MAX_E2E_LINES = 500

// 加上限时已经超过的存量测试文件和它们当时的有效行，只减不增，维护方式同 OVERSIZED_FILES
const OVERSIZED_TEST_FILES = {}

export default tseslint.config(
  {
    ignores: [
      'dist',
      'dist-mock',
      'coverage',
      'public',
      'src/routeTree.gen.ts',
      // 生成文件由 pnpm contract:check 校验。
      'src/shared/api/generated/**',
      // contract:check 临时输出目录。
      '.openapi-check-*',
      'node_modules',
      // 文档示例不属于项目 tsconfig，排除类型感知检查。
      'docs',
      // vendor 按上游风格维护、不套本仓 lint，维护约定见目录内文件头说明。
      'src/features/storyboard/final-cut/vendor/hyperframes-studio/**',
    ],
  },

  // ── TypeScript / React 基础规则（类型感知） ──────────────────────────────
  {
    files: ['**/*.{ts,tsx}'],
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
      ...pluginQuery.configs['flat/recommended'],
      jsxA11y.configs.recommended,
      eslintReact.configs['recommended-typescript'],
    ],
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // disallowTypeAnnotations:false 允许 vi.importActual<typeof import('...')> 的 vitest 官方写法
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { disallowTypeAnnotations: false, fixStyle: 'inline-type-imports' },
      ],
      // throw redirect(...) 是 TanStack Router 的路由守卫约定
      '@typescript-eslint/only-throw-error': [
        'error',
        { allow: [{ from: 'package', name: 'Redirect', package: '@tanstack/router-core' }] },
      ],
      // zod schema、React.lazy 等场景的误报较多，关闭；其余类型安全规则保持
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-nocheck': true, 'ts-expect-error': 'allow-with-description' },
      ],
      '@eslint-react/no-array-index-key': 'error',
    },
  },

  // flat config 的同名规则整块覆盖；组合图标与 Radix 约束，入口例外仅解除各自的限制。
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [LUCIDE_LOCK, RADIX_LOCK, SONNER_LOCK], patterns: LUCIDE_DEEP },
      ],
      'no-restricted-syntax': ['error', NO_DEFAULT_EXPORT, NO_RAW_IMPORT_META_ENV],
    },
  },
  // 业务代码的请求统一走 apiFetch（见 FETCH_ALLOWED_FILES）
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/testing/**', ...FETCH_ALLOWED_FILES],
    rules: {
      'no-restricted-globals': ['error', ...NO_RAW_FETCH_GLOBALS],
      'no-restricted-properties': ['error', ...NO_RAW_FETCH_PROPERTIES],
    },
  },
  // 业务目录的输入控件统一走契约组件；画布上直接改字的那一处本来就不该套输入框外观
  {
    files: ['src/{features,routes,mcp-apps}/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/features/storyboard/final-cut/canvas-text.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        NO_DEFAULT_EXPORT,
        NO_RAW_IMPORT_META_ENV,
        NO_RAW_FIELD,
        NO_HARDCODED_USERNAME_AUTH,
      ],
    },
  },
  // final-cut 主文件写法：浏览器和 Node 两边都跑
  {
    files: [`${COMPOSITION_DIR}/**/*.{ts,tsx}`],
    ignores: [`${COMPOSITION_DIR}/**/*.test.{ts,tsx}`],
    rules: {
      'no-restricted-globals': ['error', ...NO_RAW_FETCH_GLOBALS, ...NO_BROWSER_GLOBALS],
      'no-restricted-imports': [
        'error',
        {
          paths: [LUCIDE_LOCK, RADIX_LOCK, SONNER_LOCK],
          patterns: [{ group: LUCIDE_DEEP }, NO_IMPORT_OUTSIDE_COMPOSITION],
        },
      ],
    },
  },
  // ── 文件名 kebab-case（routes/ 按 TanStack 约定用 _ 前缀与 . 分段，不在此列） ──
  {
    files: ['src/{app,features,shared,testing,mcp-apps}/**/*.{ts,tsx}'],
    plugins: { 'check-file': checkFile },
    rules: {
      'check-file/filename-naming-convention': [
        'error',
        { '**/*.{ts,tsx}': 'KEBAB_CASE' },
        { ignoreMiddleExtensions: true },
      ],
    },
  },
  // 图标注册表本体：可以直连 lucide
  {
    files: ['src/shared/icons/{registry.ts,custom-glyphs.tsx}'],
    rules: {
      'no-restricted-imports': ['error', { paths: [RADIX_LOCK, SONNER_LOCK] }],
    },
  },
  // 契约组件本体：可以直连 radix
  {
    files: ['src/shared/ui/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [LUCIDE_LOCK, SONNER_LOCK], patterns: LUCIDE_DEEP },
      ],
    },
  },
  // 提示消息组件本体：可以直连 sonner
  {
    files: ['src/shared/ui/toast/**'],
    rules: {
      'no-restricted-imports': ['error', { paths: [LUCIDE_LOCK], patterns: LUCIDE_DEEP }],
    },
  },

  // 架构边界：app → feature 公开出口 / shared；feature → 本模块 / shared。
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      // SDK 链接到 web/ 之外的源码，按外部依赖看待，不参与分层。
      'boundaries/include': ['src/**/*'],
      // src 根目录文件归入 app；更深路径的 feature/shared/testing 匹配优先。
      'boundaries/elements': [
        { type: 'feature', pattern: 'src/features/*', capture: ['featureName'] },
        { type: 'shared', pattern: 'src/shared' },
        { type: 'testing', pattern: 'src/testing' },
        { type: 'mcp-app', pattern: 'src/mcp-apps' },
        { type: 'app', pattern: ['src/app', 'src/routes', 'src'] },
      ],
      'import/resolver': {
        typescript: { alwaysTryTypes: true },
      },
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          message:
            '依赖方向违规：app 只能用 shared 与 feature 的 index.ts；feature 只能用本 feature 与 shared（跨 feature 一律禁止）；shared 只能用 shared',
          policies: [
            {
              from: { element: { type: 'app' } },
              allow: {
                to: [
                  { element: { type: 'app' } },
                  { element: { type: 'shared' } },
                  { element: { type: 'feature', fileInternalPath: 'index.ts' } },
                ],
              },
            },
            {
              from: { element: { type: 'feature' } },
              allow: {
                to: [
                  { element: { type: 'shared' } },
                  {
                    element: {
                      type: 'feature',
                      captured: { featureName: '{{ from.element.captured.featureName }}' },
                    },
                  },
                ],
              },
            },
            {
              from: { element: { type: 'shared' } },
              allow: { to: { element: { type: 'shared' } } },
            },
            // MCP 卡片是独立的单文件入口：feature 的 index.ts 会带进请求客户端与路由，所以只许直接用
            // 需求单的纯规则模块与展示组件
            {
              from: { element: { type: 'mcp-app' } },
              allow: {
                to: [
                  { element: { type: 'mcp-app' } },
                  { element: { type: 'shared' } },
                  {
                    element: {
                      type: 'feature',
                      captured: { featureName: 'tasks' },
                      fileInternalPath: [
                        'media-ratios.ts',
                        'task-dates.ts',
                        'task-form.ts',
                        'task-labels.ts',
                        'task-name.ts',
                        'task-selection-text.ts',
                        'task-steps.ts',
                        'components/bar-confirm.tsx',
                        'components/delivery-versions.tsx',
                        'components/material-group.tsx',
                        'components/material-tile.tsx',
                        'components/overlay-button.tsx',
                        'components/product-image.tsx',
                        'components/reference-link-face.tsx',
                        'components/reference-site.ts',
                        'components/row-motion-play.ts',
                        'components/style-catalog.ts',
                        'components/task-action-looks.ts',
                        'components/task-brief-parts.tsx',
                        'components/task-cover.tsx',
                        'components/task-editor-body.tsx',
                        'components/task-line-parts.tsx',
                        'components/task-panel.css',
                        'components/task-row-motion.ts',
                        'components/task-row.css',
                        'components/task-selection-parts.tsx',
                        'components/task-stage-mark.tsx',
                        'components/task-step-line.tsx',
                        'components/task-version-history.tsx',
                        'components/use-panel-layout.ts',
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  },

  // 测试可跨模块导入；业务代码仍禁止依赖 testing。
  {
    files: ['src/**/*.test.{ts,tsx}', 'src/testing/**/*'],
    plugins: { boundaries },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      'boundaries/dependencies': 'off',
      'no-restricted-syntax': [
        'error',
        NO_DEFAULT_EXPORT,
        NO_RAW_IMPORT_META_ENV,
        NO_MOCK_LOCAL_MODULE,
        ...NO_STUB_FETCH,
      ],
      // fetch/adapter mock 习惯写成 async () => value 以保持 Promise 返回类型
      '@typescript-eslint/require-await': 'off',
      // 对 vi.fn/mock 上的方法引用断言（toHaveBeenCalled 等）会误报 unbound-method
      '@typescript-eslint/unbound-method': 'off',
      // 测试用 mock 组件通过模块级变量向断言回传状态，不适用组件纯度检查
      'react-hooks/globals': 'off',
    },
  },
  // 测试按用户看得到的方式找元素和断言（src/testing/ 的辅助代码不在此列）
  {
    files: ['src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...UNIT_TEST_SYNTAX],
    },
  },
  // 业务模块的 Hook 只经界面测；src/shared/ 的通用 Hook 可以单独测
  {
    files: ['src/features/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...UNIT_TEST_SYNTAX, NO_RENDER_HOOK],
    },
  },
  // 端到端测试同样按用户看得到的方式定位和断言
  {
    files: ['e2e/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...NO_CLASS_LOCATOR, NO_CLASS_ASSERTION, NO_E2E_SCREENSHOT],
    },
  },

  // 契约组件模块同时导出组件和辅助函数，支持整页刷新。
  {
    files: ['src/shared/ui/**'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },

  // ── 路由文件按 TanStack 约定导出 Route 常量，HMR 由 router 插件接管 ─────
  {
    files: ['src/routes/**/*'],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },

  // ── final-cut 预览的 iframe：嵌的是预览域名下的预览页，和应用不同源 ───────
  // 这条规则防的是被嵌页面和外层同源时自己拆掉 sandbox；预览页在另一个域名下，拆不掉。
  // allow-same-origin 不能去：预览页要保留自己的来源才能取文件、让播放器读到 final-cut。
  // sandbox 本身也不能去：没有它，final-cut 里的脚本能把整个应用页面带到别的网站。
  {
    files: ['src/features/storyboard/final-cut/preview-player.tsx'],
    rules: {
      '@eslint-react/dom-no-unsafe-iframe-sandbox': 'off',
    },
  },

  // ── 文件长度（见 MAX_LINES、OVERSIZED_FILES、MAX_TEST_LINES、MAX_E2E_LINES、OVERSIZED_TEST_FILES） ──
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/testing/**'],
    rules: { 'max-lines': maxLines(MAX_LINES) },
  },
  // 活体设计画廊：同样受原生表单控件与单文件行数门禁约束
  {
    files: ['src/testing/design-gallery/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', NO_DEFAULT_EXPORT, NO_RAW_IMPORT_META_ENV, NO_RAW_FIELD],
      'max-lines': maxLines(MAX_LINES),
    },
  },
  ...Object.entries(OVERSIZED_FILES).map(([file, max]) => ({
    files: [file],
    rules: { 'max-lines': maxLines(max) },
  })),
  {
    files: ['src/**/*.test.{ts,tsx}'],
    rules: { 'max-lines': maxLines(MAX_TEST_LINES) },
  },
  {
    files: ['e2e/**/*.spec.ts'],
    rules: { 'max-lines': maxLines(MAX_E2E_LINES) },
  },
  ...Object.entries(OVERSIZED_TEST_FILES).map(([file, max]) => ({
    files: [file],
    rules: { 'max-lines': maxLines(max) },
  })),

  // ── Node 环境文件（构建配置、vite/ 下的配置助手、Playwright e2e） ────────
  {
    files: ['vite/**/*.ts', 'e2e/**/*.ts', '*.config.{js,ts}'],
    languageOptions: { globals: globals.node },
  },

  configPrettier,
)
