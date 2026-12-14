import 'dotenv/config'
import { prisma } from '@/lib/prisma'
import { scanCovers } from '@/lib/projects/cover-scan'

async function main() {
  const apply = process.argv.includes('--apply')
  const watch = process.argv.includes('--watch')
  let running = true
  process.once('SIGINT', () => {
    running = false
  })
  process.once('SIGTERM', () => {
    running = false
  })
  do {
    const result = await scanCovers(apply, apply ? 5 : Infinity, watch, () => running)
    console.log(JSON.stringify({ apply, ...result }))
    if (!watch && result.failed) process.exitCode = 1
    if (!watch || !running) break
    for (let i = 0; i < 60 && running; i++) await new Promise((resolve) => setTimeout(resolve, 1000))
  } while (running)
}
main()
  .catch(() => {
    console.error('封面扫描失败，请检查数据库连接与迁移状态。')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
