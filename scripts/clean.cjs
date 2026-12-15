/**
 * 清理构建与测试产物。跨平台、零依赖:
 * - 只删除仓库根目录下的固定产物目录,不接受任意路径参数
 * - 目录不存在时静默跳过,可重复执行
 */
const { rmSync } = require('node:fs')
const { resolve, sep } = require('node:path')

const ROOT = resolve(__dirname, '..')
const TARGETS = ['out', 'release', 'test-results', 'playwright-report']

for (const name of TARGETS) {
  const target = resolve(ROOT, name)
  // 防御:路径必须仍位于仓库根目录内
  if (!target.startsWith(ROOT + sep)) {
    throw new Error(`拒绝删除仓库外的路径:${target}`)
  }
  rmSync(target, { recursive: true, force: true })
  console.log(`cleaned: ${name}`)
}
