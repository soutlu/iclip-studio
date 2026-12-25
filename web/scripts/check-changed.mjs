import { spawnSync } from 'node:child_process'

// 只对分支相对 origin/main 改过的文件跑 Prettier 与 ESLint；规则、依赖或全局样式变了就查全部。
// 类型感知的规则可能在没改的文件里报错，这种情况由 CI 的全量检查拦住。

const git = (...args) => {
  const { status, stdout, stderr } = spawnSync('git', args, { encoding: 'utf8' })
  if (status !== 0) throw new Error(`git ${args.join(' ')} 失败：${stderr}`)
  return stdout
}
const paths = (...args) =>
  git(...args, '-z')
    .split('\0')
    .filter(Boolean)
const run = (command, args) => {
  const { status } = spawnSync(command, args, { stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 1)
}

const base = git('merge-base', 'HEAD', 'origin/main').trim()
const touched = paths('diff', '--name-only', '--no-renames', '--relative', base)
const present = paths('diff', '--name-only', '--no-renames', '--diff-filter=d', '--relative', base)
const added = paths('ls-files', '--others', '--exclude-standard')
const files = [...present, ...added]
const any = (pattern) => [...touched, ...added].some((file) => pattern.test(file))
const shared = any(/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/)
const formatAll =
  shared || any(/^(prettier\.config\.js|\.prettierignore|\.gitignore|src\/(app|shared)\/.*\.css)$/)
const lintAll =
  shared ||
  any(/^(eslint\.config\.js|eslint-suppressions\.json|tsconfig.*\.json)$/) ||
  git('diff', '--name-only', base, '--', ':/runtime.ref').trim() !== ''
const scripts = files.filter((file) => /\.tsx?$/.test(file))

console.log(
  `[static] 相对 origin/main 改了 ${files.length} 个文件，其中 ${scripts.length} 个 TypeScript`,
)
if (formatAll) run('prettier', ['--check', '.'])
else if (files.length > 0) run('prettier', ['--check', '--ignore-unknown', ...files])
if (lintAll) run('eslint', ['.', '--max-warnings', '0'])
else if (scripts.length > 0) run('eslint', ['--no-warn-ignored', '--max-warnings', '0', ...scripts])
