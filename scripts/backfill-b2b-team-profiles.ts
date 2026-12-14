import 'dotenv/config'
import { prisma } from '@/lib/prisma'

const isDryRun = process.argv.includes('--dry-run')

export async function backfillB2bTeamProfiles(dryRun = isDryRun) {
  const managers = await prisma.user.findMany({
    where: {
      role: 'admin',
      status: { not: 'deleted' },
      OR: [
        { parentAccountId: { not: null } },
        { childAccounts: { some: {} } },
      ],
    },
    select: {
      id: true,
      name: true,
      parentAccountId: true,
      workspaceTeamProfile: {
        select: {
          mode: true,
          seatLimit: true,
          displayName: true,
        },
      },
      childAccounts: {
        where: { status: { not: 'deleted' } },
        select: { id: true },
      },
    },
  })

  let updatedCount = 0
  let skippedCount = 0

  for (const manager of managers) {
    const subCount = manager.childAccounts.length
    const existingSeatLimit = manager.workspaceTeamProfile?.seatLimit ?? 0
    const targetSeatLimit = Math.max(10, existingSeatLimit, subCount + 1)
    const alreadyAligned =
      manager.workspaceTeamProfile?.mode === 'team'
      && existingSeatLimit >= targetSeatLimit

    if (alreadyAligned) {
      skippedCount += 1
      continue
    }

    if (!dryRun) {
      await prisma.workspaceTeamProfile.upsert({
        where: { userId: manager.id },
        create: {
          userId: manager.id,
          mode: 'team',
          displayName: manager.name || null,
          seatLimit: targetSeatLimit,
        },
        update: {
          mode: 'team',
          seatLimit: targetSeatLimit,
        },
      })
    }

    updatedCount += 1
    process.stdout.write(
      `[backfill-b2b-team-profiles] ${dryRun ? 'WOULD_UPSERT' : 'UPSERTED'} user=${manager.id} name=${manager.name} subCount=${subCount} seatLimit=${targetSeatLimit}\n`,
    )
  }

  process.stdout.write(
    `[backfill-b2b-team-profiles] scanned=${managers.length} updated=${updatedCount} skipped=${skippedCount} dryRun=${dryRun}\n`,
  )
  return { scanned: managers.length, updated: updatedCount, skipped: skippedCount, dryRun }
}

if (require.main === module) {
  backfillB2bTeamProfiles()
    .then(async () => {
      await prisma.$disconnect()
      process.exit(0)
    })
    .catch(async (error) => {
      process.stderr.write(`[backfill-b2b-team-profiles] FAILED: ${String(error)}\n`)
      await prisma.$disconnect()
      process.exit(1)
    })
}
