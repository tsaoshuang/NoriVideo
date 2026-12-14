import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api-errors'

const prismaMock = vi.hoisted(() => ({
  work: {
    count: vi.fn(),
    create: vi.fn(),
    deleteMany: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  project: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  projectMember: {
    upsert: vi.fn(),
  },
  user: {
    count: vi.fn(),
    findMany: vi.fn(),
  },
  workMember: {
    deleteMany: vi.fn(),
    upsert: vi.fn(),
  },
  interactiveStory: {
    findUnique: vi.fn(),
  },
  $transaction: vi.fn(),
}))

const accessMock = vi.hoisted(() => ({
  getWorkspaceActor: vi.fn(() => ({
    workspaceOwnerId: 'workspace-1',
    actorId: 'actor-1',
    isManagement: false,
    projectLeader: true,
    accountPermissions: ['projectCreate'] as string[],
  })),
  requireActiveWorkspaceUser: vi.fn(),
  requireProjectMemberManager: vi.fn(),
  requireProjectReader: vi.fn(),
  requireWorkManager: vi.fn(),
  requireWorkMemberManager: vi.fn(),
  requireWorkPermission: vi.fn(),
  projectReadScopeWhere: vi.fn(() => ({ userId: 'workspace-1', deletedAt: null })),
  visibleProjectsWhere: vi.fn(() => ({ OR: [{ createdById: 'actor-1' }] })),
  workReadScopeWhere: vi.fn(() => ({ workspaceOwnerId: 'workspace-1' })),
  workReadWhere: vi.fn(),
  workspaceUserWhere: vi.fn(() => ({
    OR: [{ id: 'workspace-1' }, { workspaceOwnerId: 'workspace-1' }],
  })),
}))

const assignmentsMock = vi.hoisted(() => ({
  syncProjectAssignmentsForProject: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/collaboration/access', () => accessMock)
vi.mock('@/lib/collaboration/assignments', () => assignmentsMock)

const session = {
  user: {
    id: 'workspace-1',
    actorId: 'actor-1',
    workspaceOwnerId: 'workspace-1',
    role: 'writer' as const,
  },
}

describe('works service behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    accessMock.getWorkspaceActor.mockReturnValue({
      workspaceOwnerId: 'workspace-1',
      actorId: 'actor-1',
      isManagement: false,
      projectLeader: true,
      accountPermissions: ['projectCreate'],
    })
    accessMock.requireWorkManager.mockResolvedValue({
      actor: accessMock.getWorkspaceActor(),
      work: { id: 'target-work', createdById: 'manager-1', projects: [] },
      canManage: true,
    })
    accessMock.requireWorkMemberManager.mockResolvedValue({
      actor: accessMock.getWorkspaceActor(),
      work: { id: 'work-1', createdById: 'creator-1', projects: [{ id: 'project-1' }] },
      canManageMembers: true,
    })
    accessMock.requireWorkPermission.mockResolvedValue({
      actor: accessMock.getWorkspaceActor(),
      work: { id: 'work-1', createdById: 'creator-1', projects: [] },
      canDelete: true,
    })
    prismaMock.work.count.mockResolvedValue(0)
    prismaMock.work.deleteMany.mockResolvedValue({ count: 1 })
    prismaMock.work.findFirst.mockResolvedValue({ id: 'work-1' })
    prismaMock.work.findUnique.mockResolvedValue({ id: 'target-work', productLine: 'canvas' })
    prismaMock.work.update.mockResolvedValue({ id: 'work-1' })
    prismaMock.work.findMany.mockResolvedValue([])
    prismaMock.project.findMany.mockResolvedValue([])
    prismaMock.project.updateMany.mockResolvedValue({ count: 0 })
    prismaMock.user.count.mockResolvedValue(0)
    prismaMock.user.findMany.mockResolvedValue([])
    prismaMock.interactiveStory.findUnique.mockResolvedValue(null)
    prismaMock.workMember.deleteMany.mockResolvedValue({ count: 0 })
    prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock))
  })

  it('creates ordinary membership rows; workspace leadership comes from the user identity', async () => {
    const { createWork } = await import('@/lib/works/service')
    prismaMock.work.create.mockResolvedValueOnce({ id: 'work-new', name: '新项目' })
    prismaMock.user.findMany.mockImplementation(async (input?: { where?: { id?: { in?: string[] } } }) => (
      input?.where?.id?.in ? [{ id: 'writer-2' }, { id: 'actor-1' }] : []
    ))
    const result = await createWork(session, { name: '新项目', memberUserIds: ['writer-2', 'actor-1'] })
    expect(result).toMatchObject({ id: 'work-new' })
    expect(prismaMock.work.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        members: {
          create: [
            { userId: 'actor-1', role: 'member', canManage: false },
            { userId: 'writer-2', role: 'member', canManage: false },
          ],
        },
      }),
    }))

    accessMock.getWorkspaceActor.mockReturnValueOnce({
      workspaceOwnerId: 'workspace-1', actorId: 'actor-1', isManagement: false, projectLeader: false, accountPermissions: ['projectCreate'],
    })
    await expect(createWork(session, { name: '禁止立项' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('adds only ordinary members and rejects attempts to inject role or permissions', async () => {
    prismaMock.workMember.upsert.mockResolvedValueOnce({ userId: 'writer-2', role: 'member' })
    const { addWorkMember, readWorkMemberGrant } = await import('@/lib/works/service')

    await addWorkMember(session, 'work-1', { userId: 'writer-2' })
    expect(accessMock.requireWorkMemberManager).toHaveBeenCalledWith(session, 'work-1')
    expect(prismaMock.workMember.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: {},
      create: { workId: 'work-1', userId: 'writer-2', role: 'member', canManage: false },
    }))
    expect(() => readWorkMemberGrant({ userId: 'writer-2', role: 'leader' })).toThrow('项目组长由管理员统一设置')
    expect(() => readWorkMemberGrant({ userId: 'writer-2', permissions: ['workManage'] })).toThrow('项目组长由管理员统一设置')
    expect(() => readWorkMemberGrant({ userId: ' ' })).toThrow('请选择成员账号')
  })

  it('keeps the visible total stable and filters nested 作品 by participation', async () => {
    prismaMock.work.count
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(1)
    prismaMock.work.findMany.mockResolvedValueOnce([{
      id: 'work-1',
      name: '海外短剧',
      createdAt: new Date('2026-07-17T00:00:00Z'),
      updatedAt: new Date('2026-07-18T00:00:00Z'),
      createdById: 'creator-1',
      createdBy: { id: 'creator-1', name: 'Creator', role: 'admin', projectLeader: false },
      members: [{ userId: 'actor-1', role: 'member', canManage: false, permissions: null, user: { id: 'actor-1', name: 'Member', role: 'writer', status: 'active', projectLeader: false } }],
      projects: [{
        id: 'project-readable',
        name: '伦敦篇',
        description: '海外风格',
        createdAt: new Date('2026-07-17T00:00:00Z'),
        updatedAt: new Date('2026-07-18T00:00:00Z'),
        workId: 'work-1',
        createdById: 'creator-1',
        collaborationMode: 'team',
        members: [{
          userId: 'actor-1',
          canManageAssignments: false,
          canReviewAssignments: false,
        }],
        novelPromotionData: null,
      }, {
        id: 'project-hidden',
        name: '隐藏作品',
        description: '海外风格',
        createdAt: new Date('2026-07-17T00:00:00Z'),
        updatedAt: new Date('2026-07-18T00:00:00Z'),
        workId: 'work-1',
        createdById: 'creator-2',
        collaborationMode: 'team',
        members: [],
        novelPromotionData: null,
      }],
      _count: { projects: 2 },
    }])
    const { listWorks } = await import('@/lib/works/service')

    const result = await listWorks(session, {
      page: 1,
      pageSize: 2,
      search: '  海外风格  ',
    })

    expect(prismaMock.work.count).toHaveBeenNthCalledWith(1, {
      where: { AND: [{ workspaceOwnerId: 'workspace-1' }, { productLine: 'canvas' }] },
    })
    expect(prismaMock.work.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: [
          { AND: [{ workspaceOwnerId: 'workspace-1' }, { productLine: 'canvas' }] },
          expect.objectContaining({ OR: expect.any(Array) }),
        ],
      },
      skip: 0,
      take: 2,
    }))
    const listQuery = prismaMock.work.findMany.mock.calls[0]?.[0]
    expect(listQuery?.include?.projects?.where).toEqual({
      deletedAt: null,
      OR: [{ createdById: 'actor-1' }],
    })
    expect(listQuery?.include?.projects?.select?.novelPromotionData?.select?._count).toEqual({
      select: { episodes: true },
    })
    expect(result.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 7,
      matchedTotal: 1,
      totalPages: 1,
    })
    expect(result.works[0]).toMatchObject({
      id: 'work-1',
      projectCount: 2,
      canManage: true,
    })
    expect(result.works[0]?.projects.map((project) => project.id)).toEqual([
      'project-readable',
      'project-hidden',
    ])
  })

  it('separates canvas, story and mixed product-line listings', async () => {
    prismaMock.work.findMany.mockResolvedValue([{
      id: 'work-story',
      name: '影游一',
      productLine: 'story',
      createdAt: new Date('2026-07-17T00:00:00Z'),
      updatedAt: new Date('2026-07-18T00:00:00Z'),
      createdById: 'actor-1',
      createdBy: { id: 'actor-1', name: 'Actor', role: 'admin', projectLeader: false },
      members: [],
      projects: [],
      _count: { projects: 0 },
    }])
    const { listWorks } = await import('@/lib/works/service')

    const storyResult = await listWorks(session, { productLine: 'story' })
    expect(prismaMock.work.count).toHaveBeenLastCalledWith({
      where: { AND: [{ workspaceOwnerId: 'workspace-1' }, { productLine: 'story' }] },
    })
    expect(storyResult.works[0]).toMatchObject({ id: 'work-story', productLine: 'story' })

    await listWorks(session, { productLine: 'all' })
    expect(prismaMock.work.count).toHaveBeenLastCalledWith({ where: { workspaceOwnerId: 'workspace-1' } })

    await listWorks(session, { productLine: 'unexpected' })
    expect(prismaMock.work.count).toHaveBeenLastCalledWith({
      where: { AND: [{ workspaceOwnerId: 'workspace-1' }, { productLine: 'canvas' }] },
    })
  })

  it('allows recycling a parent project even while its works are already in the recycle bin', async () => {
    prismaMock.work.findMany.mockResolvedValueOnce([{
      id: 'work-1',
      name: '回收站项目',
      createdAt: new Date('2026-07-17T00:00:00Z'),
      updatedAt: new Date('2026-07-18T00:00:00Z'),
      createdById: 'manager-1',
      createdBy: { id: 'manager-1', name: 'Manager', role: 'admin' },
      members: [],
      projects: [],
      _count: { projects: 1 },
    }])
    const originalSession = session
    const managementSession = {
      ...originalSession,
      user: { ...originalSession.user, role: 'admin' as const },
    }
    accessMock.getWorkspaceActor.mockReturnValueOnce({
      workspaceOwnerId: 'workspace-1',
      actorId: 'actor-1',
      isManagement: true,
      projectLeader: true,
      accountPermissions: ['projectCreate'],
    })
    const { listWorks } = await import('@/lib/works/service')

    const result = await listWorks(managementSession, { page: 1, pageSize: 20 })

    expect(result.works[0]).toMatchObject({ canDelete: true, projectCount: 0 })
    expect(result.projectHierarchy.projects[0]).toMatchObject({ kind: 'project', canDelete: true, workCount: 0 })
  })

  it('claims every project against its observed source work during a move', async () => {
    prismaMock.project.findMany.mockResolvedValueOnce([
      {
        id: 'project-1',
        workId: 'source-work',
        createdById: 'actor-1',
        work: { createdById: 'creator-1', productLine: 'canvas', members: [] },
        members: [],
      },
      {
        id: 'project-2',
        workId: 'source-work',
        createdById: 'actor-1',
        work: { createdById: 'creator-1', productLine: 'canvas', members: [{ role: 'member', permissions: ['projectManage'] }] },
        members: [],
      },
    ])
    prismaMock.project.updateMany.mockResolvedValueOnce({ count: 2 })
    const { moveProjects } = await import('@/lib/works/service')

    await expect(moveProjects(session, {
      projectIds: ['project-1', 'project-2'],
      targetWorkId: 'target-work',
    })).resolves.toEqual({ moved: 2, targetProjectId: 'target-work', targetWorkId: 'target-work' })

    expect(accessMock.requireWorkManager).toHaveBeenCalledWith(session, 'target-work')
    expect(prismaMock.project.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['project-1', 'project-2'] },
        userId: 'workspace-1',
        workId: 'source-work',
        deletedAt: null,
      },
      data: { workId: 'target-work' },
    })
  })

  it('rejects moving ordinary works into an interactive project or chapters out of one', async () => {
    prismaMock.project.findMany.mockResolvedValue([{
      id: 'project-1', workId: 'source-work', createdById: 'actor-1',
      work: { createdById: 'actor-1', productLine: 'canvas', members: [] }, members: [],
    }])
    prismaMock.work.findUnique.mockResolvedValue({ id: 'target-work', productLine: 'story' })
    const { moveProjects } = await import('@/lib/works/service')
    await expect(moveProjects(session, { workIds: ['project-1'], targetWorkId: 'target-work' }))
      .rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('普通作品与影游章节不能互相移动') })
    expect(prismaMock.$transaction).not.toHaveBeenCalled()

    prismaMock.project.findMany.mockResolvedValue([{
      id: 'project-1', workId: 'source-work', createdById: 'actor-1',
      work: { createdById: 'actor-1', productLine: 'story', members: [] }, members: [],
    }])
    prismaMock.work.findUnique.mockResolvedValue({ id: 'target-work', productLine: 'canvas' })
    await expect(moveProjects(session, { workIds: ['project-1'], targetWorkId: 'target-work' }))
      .rejects.toMatchObject({ code: 'CONFLICT' })
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it('recycles active works with their parent without hard-deleting content', async () => {
    prismaMock.project.updateMany.mockResolvedValueOnce({ count: 2 })
    const { deleteWork } = await import('@/lib/works/service')

    await expect(deleteWork(session, 'work-1')).resolves.toMatchObject({ recycledProjects: 2, retentionDays: 15 })
    expect(prismaMock.work.findFirst).toHaveBeenCalledWith({
      where: { id: 'work-1', workspaceOwnerId: 'workspace-1', deletedAt: null },
      select: { id: true },
    })
    expect(prismaMock.project.updateMany).toHaveBeenCalledWith({
      where: { workId: 'work-1', userId: 'workspace-1', deletedAt: null },
      data: { deletedAt: expect.any(Date), deletedById: 'actor-1', deletedWithWork: true },
    })
    expect(prismaMock.work.update).toHaveBeenCalledWith({
      where: { id: 'work-1' },
      data: { deletedAt: expect.any(Date), deletedById: 'actor-1' },
    })
    expect(prismaMock.work.deleteMany).not.toHaveBeenCalled()
  })

  it('recycles an empty parent without touching other works', async () => {
    prismaMock.project.updateMany.mockResolvedValueOnce({ count: 0 })
    const { deleteWork } = await import('@/lib/works/service')

    await expect(deleteWork(session, 'work-1')).resolves.toMatchObject({ recycledProjects: 0 })
    expect(prismaMock.project.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workId: 'work-1', userId: 'workspace-1', deletedAt: null },
    }))
    expect(prismaMock.work.deleteMany).not.toHaveBeenCalled()
  })

  it('reports a conflict when the project was already recycled', async () => {
    prismaMock.work.findFirst.mockResolvedValueOnce(null)
    const { deleteWork } = await import('@/lib/works/service')
    await expect(deleteWork(session, 'work-1')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(prismaMock.project.updateMany).not.toHaveBeenCalled()
  })

  it('rejects a stale concurrent move instead of overwriting its destination', async () => {
    prismaMock.project.findMany.mockResolvedValueOnce([{
      id: 'project-1',
      workId: 'source-work',
      createdById: 'actor-1',
      work: { createdById: 'creator-1', members: [] },
      members: [],
    }])
    prismaMock.project.updateMany.mockResolvedValueOnce({ count: 0 })
    const { moveProjects } = await import('@/lib/works/service')

    await expect(moveProjects(session, {
      projectIds: ['project-1'],
      targetWorkId: 'target-work',
    })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '作品已被移动或删除，请刷新后重试。',
    })
  })

  it('requires target-work management and source-project participation', async () => {
    accessMock.requireWorkManager.mockRejectedValueOnce(
      new ApiError('FORBIDDEN', { message: '无权管理目标项目' }),
    )
    const { moveProjects } = await import('@/lib/works/service')

    await expect(moveProjects(session, {
      projectIds: ['project-1'],
      targetWorkId: 'target-work',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(prismaMock.project.findMany).not.toHaveBeenCalled()

    vi.clearAllMocks()
    accessMock.getWorkspaceActor.mockReturnValue({
      workspaceOwnerId: 'workspace-1',
      actorId: 'actor-1',
      isManagement: false,
      projectLeader: false,
      accountPermissions: ['projectCreate'],
    })
    accessMock.requireWorkManager.mockResolvedValue({
      actor: accessMock.getWorkspaceActor(),
      work: { id: 'target-work', createdById: 'manager-1', projects: [] },
      canManage: true,
    })
    prismaMock.project.findMany.mockResolvedValueOnce([{
      id: 'project-1',
      workId: 'source-work',
      createdById: 'creator-2',
      work: { createdById: 'creator-1', members: [{ role: 'member' }] },
      members: [],
    }])

    await expect(moveProjects(session, {
      projectIds: ['project-1'],
      targetWorkId: 'target-work',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it('rejects source alias conflicts before reading or changing database records', async () => {
    const { moveProjects } = await import('@/lib/works/service')
    await expect(moveProjects(session, {
      workIds: ['new-work'], projectIds: ['different-legacy-work'], targetProjectId: 'target-work',
    })).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    expect(accessMock.requireWorkManager).not.toHaveBeenCalled()
    expect(prismaMock.project.findMany).not.toHaveBeenCalled()
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it('does not move a work deleted between the source read and atomic update', async () => {
    const row = { id: 'project-1', workId: 'source-work', deletedAt: null as Date | null }
    prismaMock.project.findMany.mockResolvedValueOnce([{
      ...row, createdById: 'actor-1', work: { createdById: 'actor-1', members: [] }, members: [],
    }])
    prismaMock.$transaction.mockImplementationOnce(async (callback: (tx: typeof prismaMock) => unknown) => {
      row.deletedAt = new Date()
      return callback(prismaMock)
    })
    prismaMock.project.updateMany.mockImplementationOnce(async (input: {
      where: { deletedAt?: null }; data: { workId: string }
    }) => {
      if (input.where.deletedAt === null && row.deletedAt) return { count: 0 }
      row.workId = input.data.workId
      return { count: 1 }
    })
    const { moveProjects } = await import('@/lib/works/service')
    await expect(moveProjects(session, {
      workIds: [row.id], targetProjectId: 'target-work',
    })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(row.workId).toBe('source-work')
    expect(row.deletedAt).not.toBeNull()
    expect(prismaMock.project.updateMany.mock.calls[0][0].where.deletedAt).toBeNull()
  })

  it('paginates member candidates and excludes the actor, creator, and existing memberships', async () => {
    accessMock.requireWorkManager.mockResolvedValueOnce({
      actor: accessMock.getWorkspaceActor(),
      work: { id: 'work-1', createdById: 'creator-1', projects: [{ id: 'project-1' }] },
      canManage: true,
    })
    prismaMock.user.count.mockResolvedValueOnce(21)
    prismaMock.user.findMany.mockResolvedValueOnce([{
      id: 'candidate-11',
      name: '候选成员',
      role: 'asset',
      roleLabel: '视觉资产师',
      permissions: ['read', 'assetWrite', 'canvasWrite'],
      status: 'active',
    }])
    const { listMemberCandidates } = await import('@/lib/works/service')

    const result = await listMemberCandidates(session, {
      workId: 'work-1',
      keyword: '  候选  ',
      page: 2,
      pageSize: 10,
    })

    const expectedWhere = {
      status: 'active',
      OR: [{ id: 'workspace-1' }, { workspaceOwnerId: 'workspace-1' }],
      name: { contains: '候选' },
      id: { notIn: ['actor-1', 'creator-1'] },
      workMemberships: { none: { workId: 'work-1' } },
    }
    expect(prismaMock.user.count).toHaveBeenCalledWith({ where: expectedWhere })
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expectedWhere,
      skip: 10,
      take: 10,
    }))
    expect(result).toEqual({
      candidates: [{
        userId: 'candidate-11',
        name: '候选成员',
        role: 'asset',
        roleLabel: '视觉资产师',
        permissions: ['read', 'projectCreate', 'scriptWrite', 'assetWrite', 'storyboardWrite', 'toolboxUse', 'canvasWrite'],
        status: 'active',
      }],
      pagination: { page: 2, pageSize: 10, total: 21, totalPages: 3 },
    })
  })

  it('never removes the work creator from membership', async () => {
    accessMock.requireWorkManager.mockResolvedValueOnce({
      actor: accessMock.getWorkspaceActor(),
      work: { id: 'work-1', createdById: 'creator-1', projects: [] },
      canManage: true,
    })
    const { removeWorkMember } = await import('@/lib/works/service')

    await expect(removeWorkMember(session, 'work-1', 'creator-1'))
      .rejects.toMatchObject({ code: 'CONFLICT' })
    expect(prismaMock.workMember.deleteMany).not.toHaveBeenCalled()
  })

  it('adds a reviewer as a normal member without automatic task review rights', async () => {
    accessMock.requireProjectMemberManager.mockResolvedValueOnce({
      actor: accessMock.getWorkspaceActor(),
      project: { id: 'project-1', userId: 'workspace-1', collaborationMode: 'solo' },
    })
    accessMock.requireActiveWorkspaceUser.mockResolvedValueOnce({
      id: 'reviewer-1',
      role: 'reviewer',
    })
    prismaMock.projectMember.upsert.mockResolvedValueOnce({
      userId: 'reviewer-1',
      canReviewAssignments: false,
    })
    prismaMock.project.update.mockResolvedValueOnce({ id: 'project-1', collaborationMode: 'team' })
    const { addProjectMember } = await import('@/lib/works/service')

    await expect(addProjectMember(session, 'project-1', 'reviewer-1')).resolves.toMatchObject({
      userId: 'reviewer-1',
      canReviewAssignments: false,
    })
    expect(prismaMock.projectMember.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: {
        projectId: 'project-1',
        userId: 'reviewer-1',
        role: 'member',
        canManageAssignments: false,
        canReviewAssignments: false,
      },
      update: {},
    }))
    expect(prismaMock.project.update).not.toHaveBeenCalled()
    expect(assignmentsMock.syncProjectAssignmentsForProject).not.toHaveBeenCalled()
  })

  it('does not grant review when adding a production subaccount', async () => {
    accessMock.requireProjectMemberManager.mockResolvedValueOnce({
      actor: accessMock.getWorkspaceActor(),
      project: { id: 'project-1', userId: 'workspace-1', collaborationMode: 'team' },
    })
    accessMock.requireActiveWorkspaceUser.mockResolvedValueOnce({
      id: 'writer-1',
      role: 'writer',
    })
    prismaMock.projectMember.upsert.mockResolvedValueOnce({
      userId: 'writer-1',
      canReviewAssignments: false,
    })
    const { addProjectMember } = await import('@/lib/works/service')

    await addProjectMember(session, 'project-1', 'writer-1')
    expect(prismaMock.projectMember.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: {
        projectId: 'project-1',
        userId: 'writer-1',
        role: 'member',
        canManageAssignments: false,
        canReviewAssignments: false,
      },
      update: {},
    }))
    expect(prismaMock.project.update).not.toHaveBeenCalled()
    expect(assignmentsMock.syncProjectAssignmentsForProject).not.toHaveBeenCalled()
  })

  it('rejects moving a mixed batch of story and canvas projects into a story work', async () => {
    accessMock.getWorkspaceActor.mockReturnValueOnce({
      workspaceOwnerId: 'workspace-1',
      actorId: 'workspace-1',
      isManagement: true,
      projectLeader: true,
      accountPermissions: ['projectCreate', 'projectMove'],
    })
    prismaMock.project.findMany.mockResolvedValueOnce([
      {
        id: 'proj-story',
        workId: 'work-story-src',
        createdById: 'workspace-1',
        work: { productLine: 'story', members: [] },
        members: [],
      },
      {
        id: 'proj-canvas',
        workId: 'work-canvas-src',
        createdById: 'workspace-1',
        work: { productLine: 'canvas', members: [] },
        members: [],
      },
    ])
    prismaMock.work.findUnique.mockResolvedValueOnce({ productLine: 'story' })
    const { moveProjects } = await import('@/lib/works/service')

    await expect(moveProjects(session, {
      workIds: ['proj-story', 'proj-canvas'],
      targetProjectId: 'work-story-dst',
    })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(prismaMock.project.updateMany).not.toHaveBeenCalled()
  })
})
