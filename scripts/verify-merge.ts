/**
 * 离线改装单合装 —— 不变量验证脚本（无第三方依赖）
 * 运行：node --experimental-strip-types scripts/verify-merge.ts
 * 也可：npm run verify:merge
 */
import assert from 'node:assert/strict'
import {
  BASELINE_WHEELSET,
  ORDER_JIA,
  ORDER_YI,
  MERGE_BATCH_IDS,
  OrderMergeSession,
  OrderMergeError,
  MergeIncompleteError,
  ResourceConflictError,
  mergeOrders,
  wheelsetToRecord,
  type MergedAssembly,
} from '../src/domain/offlineOrders.ts'

let checks = 0
function check(name: string, fn: () => void) {
  checks += 1
  try {
    fn()
    console.log(`  ✓ ${name}`)
  } catch (error) {
    console.error(`  ✗ ${name}`)
    throw error
  }
}

const gearIdsOnShaft = (assembly: MergedAssembly) => ({
  drive: assembly.wheelset.drive.id,
  driven: assembly.wheelset.driven.id,
  spares: assembly.wheelset.spares.map((gear) => gear.id).sort(),
})

console.log('一、两单归并的唯一搭配（照共同基线：主动24 / 从动48，唯一60）')

const canonical = mergeOrders(BASELINE_WHEELSET, [ORDER_JIA, ORDER_YI])
check('合装后两轴齿数 = 主动 48 / 从动 60', () => {
  assert.equal(canonical.driveTeeth, 48)
  assert.equal(canonical.drivenTeeth, 60)
  assert.equal(canonical.wheelset.drive.teeth, 48)
  assert.equal(canonical.wheelset.driven.teeth, 60)
})
check('物理轮去向：48 经甲单对调到主动轴，60 上从动轴，24 退备用', () => {
  assert.deepEqual(gearIdsOnShaft(canonical), { drive: 'gear-48', driven: 'gear-60', spares: ['gear-24'] })
  const byId = new Map(canonical.locations.map((location) => [location.gearId, location]))
  assert.equal(byId.get('gear-48')?.shaft, 'drive')
  assert.equal(byId.get('gear-60')?.shaft, 'driven')
  assert.equal(byId.get('gear-24')?.status, 'spare')
})
check('唯一 60 齿轮只被领用一次，名册不重不漏（24/48/60 各一只）', () => {
  assert.deepEqual(canonical.consumedReplacementIds, ['gear-60'])
  const all = [canonical.wheelset.drive, canonical.wheelset.driven, ...canonical.wheelset.spares]
  assert.equal(all.length, 3)
  assert.equal(new Set(all.map((gear) => gear.id)).size, 3)
  assert.equal(all.filter((gear) => gear.teeth === 60).length, 1)
})
check('速比口径与工作台一致：48/60 = 0.8，1800 rpm → 1440 rpm', () => {
  assert.ok(Math.abs(canonical.ratio - 0.8) < 1e-12)
  assert.equal(canonical.outputRpm(1800), 1440)
})
check('取舍被记录为可追溯决策（从动位冲突，24 让位 60）', () => {
  const tradeoff = canonical.decisions.find((decision) => decision.id.startsWith('tradeoff-'))
  assert.ok(tradeoff, '应存在取舍决策')
  assert.match(tradeoff!.detail, /24 齿原轮退入轮盒备用/)
  assert.ok(canonical.decisions.some((d) => d.id === 'apply-swap-' + ORDER_JIA.id))
  assert.ok(canonical.decisions.some((d) => d.id === 'apply-replace-' + ORDER_YI.id))
})
check('原 48 的双重去向有显式裁决：从动位被 60 接替、轮本身随对调到主动轴', () => {
  const reconcile = canonical.decisions.find((decision) => decision.id === 'reconcile-original-48')
  assert.ok(reconcile, '应存在 reconcile-original-48 裁决')
  assert.match(reconcile!.detail, /主动48 \/ 从动60/)
  assert.match(reconcile!.detail, /24\/60/)
})
check('合装记录可直接喂给现有试配演算（driver=48 driven=60 belt=100 pitch=5）', () => {
  const record = wheelsetToRecord(canonical.wheelset)
  assert.equal(record.values.driver, 48)
  assert.equal(record.values.driven, 60)
  assert.equal(record.values.belt, 100)
  assert.equal(record.values.pitch, 5)
})

console.log('二、谁先送到都得出同一搭配（交换律）')

const reversed = mergeOrders(BASELINE_WHEELSET, [ORDER_YI, ORDER_JIA])
check('纯归并：[甲,乙] 与 [乙,甲] 的轴位/备用轮/速比完全相同', () => {
  assert.deepEqual(gearIdsOnShaft(canonical), gearIdsOnShaft(reversed))
  assert.equal(reversed.driveTeeth, canonical.driveTeeth)
  assert.equal(reversed.drivenTeeth, canonical.drivenTeeth)
  assert.equal(reversed.ratio, canonical.ratio)
})

function runArrivalSequence(sequence: typeof ORDER_JIA[]): MergedAssembly {
  const session = new OrderMergeSession({ now: () => '2026-12-07T08:45:00.000Z' })
  for (const order of sequence) session.receive(order)
  return session.commit()
}
check('会话路径：甲先到 → 乙到 → 发布，结果 48/60', () => {
  const result = runArrivalSequence([ORDER_JIA, ORDER_YI])
  assert.equal(result.driveTeeth, 48)
  assert.equal(result.drivenTeeth, 60)
})
check('会话路径：乙先到 → 甲到 → 发布，结果仍是 48/60', () => {
  const result = runArrivalSequence([ORDER_YI, ORDER_JIA])
  assert.equal(result.driveTeeth, 48)
  assert.equal(result.drivenTeeth, 60)
})

console.log('三、重试幂等：重复送达不重复换轮、不重复领用 60')

{
  const session = new OrderMergeSession({ now: (() => { let n = 0; return () => `t-${++n}` })() })
  const firstJia = session.receive(ORDER_JIA)
  assert.equal(firstJia.duplicated, false)
  // 甲单因网络重试 / 页面重试再送 4 次
  for (let i = 0; i < 4; i += 1) {
    const retry = session.receive(ORDER_JIA)
    assert.equal(retry.duplicated, true)
  }
  const firstYi = session.receive(ORDER_YI)
  assert.equal(firstYi.duplicated, false)
  for (let i = 0; i < 2; i += 1) session.receive(ORDER_YI)

  const view = session.toView()
  check('回执计数：甲送达 5 次、乙送达 3 次，但计入归并的单只有 2 张', () => {
    assert.equal(view.dto.receipts[ORDER_JIA.id].deliveries, 5)
    assert.equal(view.dto.receipts[ORDER_YI.id].deliveries, 3)
    assert.equal(view.dto.orders.length, 2)
    assert.equal(view.applyLog.length, 2)
  })
  const committed = session.commit()
  check('无论重试多少次，发布搭配恒定 48/60，60 仍只有一只', () => {
    assert.equal(committed.driveTeeth, 48)
    assert.equal(committed.drivenTeeth, 60)
    const gears = [committed.wheelset.drive, committed.wheelset.driven, ...committed.wheelset.spares]
    assert.equal(gears.filter((g) => g.id === 'gear-60').length, 1)
  })
  const again = session.commit()
  check('重复提交发布（重试 commit）结果不变', () => {
    assert.equal(again.driveTeeth, 48)
    assert.equal(again.drivenTeeth, 60)
  })
  const retryAfterCommit = session.receive(ORDER_JIA)
  check('发布后再收到旧单重试仍被幂等吞掉，搭配不变', () => {
    assert.equal(retryAfterCommit.duplicated, true)
    assert.equal(session.activeWheelset().drive.teeth, 48)
    assert.equal(session.activeWheelset().driven.teeth, 60)
  })
}

console.log('四、合装中断 / 缺单 / 冲突：旧版保留供试配，两单合完才换演算版本')

{
  const session = new OrderMergeSession({ now: () => '2026-12-07T08:46:00.000Z' })
  session.receive(ORDER_JIA) // 只到甲单，乙单未到
  check('只到甲单时草稿预览是对调组 48/24，但生效版本仍是旧版 24/48', () => {
    const preview = session.preview()!
    assert.equal(preview.driveTeeth, 48)
    assert.equal(preview.drivenTeeth, 24)
    const active = session.activeWheelset()
    assert.equal(active.drive.teeth, 24)
    assert.equal(active.driven.teeth, 48)
    assert.equal(session.missingIds().length, 1)
    assert.equal(session.missingIds()[0], ORDER_YI.id)
    assert.equal(session.toView().canCommit, false)
  })
  check('缺单时 commit 抛 MergeIncompleteError，旧版不被切换', () => {
    assert.throws(() => session.commit(), MergeIncompleteError)
    const active = session.activeWheelset()
    assert.equal(active.drive.teeth, 24)
    assert.equal(active.driven.teeth, 48)
    // 旧版演算口径：1800 rpm × 24/48 = 900 rpm
    assert.equal((active.drive.teeth / active.driven.teeth) * 1800, 900)
  })
  session.interrupt('模拟合装中断（关闭页面 / 演算服务未就绪）')

  // 模拟中断后刷新：序列化 → 反序列化到新会话
  const restored = OrderMergeSession.fromJSON(session.serialize(), { now: () => '2026-12-07T08:50:00.000Z' })
  check('中断后重载会话：草稿与中断记录保留，生效轮组仍是旧版 24/48', () => {
    assert.equal(restored.toView().receivedIds.length, 1)
    assert.equal(restored.toView().dto.interrupts.length, 1)
    const active = restored.activeWheelset()
    assert.equal(active.drive.teeth, 24)
    assert.equal(active.driven.teeth, 48)
  })
  restored.receive(ORDER_YI)
  check('两单合完并 commit 后，生效版本才切换为新轮组 48/60（1440 rpm 口径）', () => {
    const result = restored.commit()
    const active = restored.activeWheelset()
    assert.equal(active.drive.teeth, 48)
    assert.equal(active.driven.teeth, 60)
    assert.equal(result.outputRpm(1800), 1440)
    assert.ok(restored.isCommitted())
  })
}

{
  // 冲突单：乙单已收，另有一张不同单号的单也想领用唯一 60 → 归并报错且会话不留痕、旧版不动
  const session = new OrderMergeSession()
  session.receive(ORDER_JIA)
  session.receive(ORDER_YI)
  const rogue = { ...ORDER_YI, id: 'offline-order-extra-60', code: '丙', title: '丙单 · 再换一只60' }
  check('重复领用唯一 60 触发 ResourceConflictError，接收被拒绝', () => {
    assert.throws(() => session.receive(rogue), ResourceConflictError)
    assert.equal(session.toView().receivedIds.length, 2)
    assert.equal(session.activeWheelset().driven.teeth, 48)
    assert.equal(session.toView().canCommit, true)
  })
  check('基线指纹不一致的离线单被拒绝并入', () => {
    const wrongBase = { ...ORDER_JIA, id: 'offline-order-wrong-base', baseFingerprint: 'wheelset[other]' }
    assert.throws(() => session.receive(wrongBase), OrderMergeError)
    assert.equal(session.toView().receivedIds.length, 2)
  })
  check('冲突单被拒后，原有两单仍可正常合装发布为 48/60', () => {
    const result = session.commit()
    assert.equal(result.driveTeeth, 48)
    assert.equal(result.drivenTeeth, 60)
  })
}

console.log('五、对照：未归并的串行语义会得到错误搭配（说明为什么需要意图归并）')

check('只执行乙单（乙先行且无甲）= 24/60，原48退备用', () => {
  const onlyYi = mergeOrders(BASELINE_WHEELSET, [ORDER_YI])
  assert.equal(onlyYi.driveTeeth, 24)
  assert.equal(onlyYi.drivenTeeth, 60)
  assert.deepEqual(onlyYi.wheelset.spares.map((g) => g.id), ['gear-48'])
})
check('只执行甲单（甲先行且无乙）= 48/24，正是会把输出推到 3600 rpm 的加速组', () => {
  const onlyJia = mergeOrders(BASELINE_WHEELSET, [ORDER_JIA])
  assert.equal(onlyJia.driveTeeth, 48)
  assert.equal(onlyJia.drivenTeeth, 24)
  assert.equal(onlyJia.outputRpm(1800), 3600)
})
check('合装 48/60 是温和减速 0.8（1440 rpm），避开 48/24 的 2.0 倍超速', () => {
  assert.ok(canonical.ratio < 1)
  assert.ok(canonical.ratio > 0.5)
  assert.equal(MERGE_BATCH_IDS.length, 2)
})

console.log(`\n全部 ${checks} 组断言通过。`)
console.log('结论：合装后主动轴 48 齿、从动轴 60 齿；原 24 齿轮退入轮盒备用。')
