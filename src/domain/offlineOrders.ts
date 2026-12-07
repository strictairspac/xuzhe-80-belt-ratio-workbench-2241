import type { Item } from '../core/types'

/**
 * 离线改装单合并引擎
 * ------------------
 * 两张离线单都照同一基线轮组开：主动轴 24 齿、从动轴 48 齿，轮盒内另有且仅有一只 60 齿轮。
 *
 * 合并不是把两张单的动作在“不断变化的轮组”上串行重放（那样谁先送到会得到不同搭配，
 * 重试还可能把对调执行两次），而是：
 *   1. 以共同基线为参照，把每张单翻译成“按物理轮身份 / 轴位”的装配主张；
 *   2. 对【去重后的单号集合】做一次可交换的归并（送达顺序无关）；
 *   3. 轴位主张按优先级裁决：直接替换 > 对调派生 > 基线占位；
 *   4. 会话只在两单齐套且归并无冲突时原子发布新轮组；发布前 `activeWheelset()`
 *      始终返回旧版，试配演算只认生效版本；中断 / 缺单 / 冲突都不会改动旧版。
 */

export type ShaftId = 'drive' | 'driven'

export const SHAFT_LABEL: Record<ShaftId, string> = {
  drive: '主动轴',
  driven: '从动轴',
}

export interface Gear {
  /** 物理齿轮的稳定身份；同一齿数的不同轮子也能区分 */
  id: string
  teeth: number
  name: string
  origin: 'baseline-pair' | 'replacement-box'
}

export interface Wheelset {
  /** 主动轴上正在安装的轮 */
  drive: Gear
  /** 从动轴上正在安装的轮 */
  driven: Gear
  /** 轮盒备用 / 合装后未上机的轮 */
  spares: Gear[]
}

export const GEAR_24: Gear = {
  id: 'gear-24',
  teeth: 24,
  name: '原主动 24 齿轮',
  origin: 'baseline-pair',
}

export const GEAR_48: Gear = {
  id: 'gear-48',
  teeth: 48,
  name: '原从动 48 齿轮',
  origin: 'baseline-pair',
}

export const GEAR_60: Gear = {
  id: 'gear-60',
  teeth: 60,
  name: '唯一 60 齿替换轮',
  origin: 'replacement-box',
}

/** 两张单共同照开的旧版轮组：主动 24 / 从动 48，盒内一只 60 */
export const BASELINE_WHEELSET: Wheelset = {
  drive: GEAR_24,
  driven: GEAR_48,
  spares: [GEAR_60],
}

/** 轮组指纹： mounted 与备用轮的身份+齿数集合，用来确认两张单是否照同一轮组开 */
export function fingerprintWheelset(wheelset: Wheelset): string {
  const mounted = [wheelset.drive, wheelset.driven]
    .map((gear) => `${gear.id}@${gear.teeth}`)
    .sort()
    .join('|')
  const spare = wheelset.spares.map((gear) => `${gear.id}@${gear.teeth}`).sort().join('|')
  return `wheelset[mounted:${mounted};spare:${spare}]`
}

export const BASELINE_FINGERPRINT = fingerprintWheelset(BASELINE_WHEELSET)

/** 改装单操作：甲=原轮对调；乙=指定轴位上的指定齿数轮换为唯一替换轮 */
export type OrderOperation =
  | { kind: 'swap-pair'; pair: readonly [string, string] }
  | {
      kind: 'replace-shaft-gear'
      shaft: ShaftId
      /** 单据文字里指认的旧轮齿数（“从动位的 48 齿”） */
      atTeeth: number
      replacement: Gear
    }

export interface ModificationOrder {
  /** 单号即幂等键：同一张单重复送达 / 重试只记一次 */
  id: string
  /** 单据署名（甲 / 乙） */
  code: string
  title: string
  sheet: string
  /** 开单所依据的基线指纹；不一致的离线单不得并入本批 */
  baseFingerprint: string
  instruction: string
  operation: OrderOperation
}

/** 甲单：把主动 24 与从动 48 两轮对调 */
export const ORDER_JIA: ModificationOrder = {
  id: 'offline-order-jia-swap-24-48',
  code: '甲',
  title: '甲单 · 两轮对调',
  sheet: '离线改装单（甲）',
  baseFingerprint: BASELINE_FINGERPRINT,
  instruction: '把主动 24 齿、从动 48 齿这两轮对调，换位照办。',
  operation: { kind: 'swap-pair', pair: [GEAR_24.id, GEAR_48.id] },
}

/** 乙单：从动位的 48 齿换 60 齿；轮盒只有一个 60 齿轮 */
export const ORDER_YI: ModificationOrder = {
  id: 'offline-order-yi-driven-48-to-60',
  code: '乙',
  title: '乙单 · 从动位 48 换 60',
  sheet: '离线改装单（乙）',
  baseFingerprint: BASELINE_FINGERPRINT,
  instruction: '从动位的 48 齿换 60 齿；只有一个 60 齿轮，老师要求从动轴装上 60。',
  operation: {
    kind: 'replace-shaft-gear',
    shaft: 'driven',
    atTeeth: GEAR_48.teeth,
    replacement: GEAR_60,
  },
}

/** 本批应到齐的两张单 */
export const MERGE_BATCH_ORDERS: readonly ModificationOrder[] = [ORDER_JIA, ORDER_YI]
export const MERGE_BATCH_IDS: readonly string[] = MERGE_BATCH_ORDERS.map((order) => order.id)

export class OrderMergeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrderMergeError'
  }
}

/** 单据未齐，不能发布新轮组 */
export class MergeIncompleteError extends OrderMergeError {
  readonly missingIds: string[]
  constructor(missingIds: readonly string[], ordersById: ReadonlyMap<string, ModificationOrder>) {
    const labels = missingIds.map((id) => ordersById.get(id)?.title ?? id)
    super(`合装尚未齐单，仍保留旧版供试配；缺少：${labels.join('、')}`)
    this.name = 'MergeIncompleteError'
    this.missingIds = [...missingIds]
  }
}

/** 两张单的基线不一致 */
export class BaseMismatchError extends OrderMergeError {
  constructor(order: ModificationOrder, expected: string) {
    super(`单据 ${order.code}（${order.id}）不是照当前基线轮组（${expected}）开的，不能并入本批。`)
    this.name = 'BaseMismatchError'
  }
}

/** 唯一资源被重复领用，或同一轴位存在互斥的直接装配主张 */
export class ResourceConflictError extends OrderMergeError {
  constructor(message: string) {
    super(message)
    this.name = 'ResourceConflictError'
  }
}

export type DecisionTone = 'keep' | 'change' | 'tradeoff' | 'guard'

export interface MergeDecision {
  id: string
  tone: DecisionTone
  title: string
  detail: string
}

export interface GearLocation {
  gearId: string
  teeth: number
  /** 最终上机轴位；undefined 表示退入轮盒备用 */
  shaft?: ShaftId
  status: 'mounted' | 'spare'
}

export interface MergedAssembly {
  /** 合装后的完整轮组（两轴上机轮 + 备用轮），物理轮不重不漏 */
  wheelset: Wheelset
  driveTeeth: number
  drivenTeeth: number
  /** 输出/输入转速比，口径与 domain/analysis 一致：主动齿数 / 从动齿数 */
  ratio: number
  /** 给定主动轴转速，换算从动轴输出转速 */
  outputRpm(inputRpm: number): number
  /** 参与归并的单号（规范排序，与送达顺序无关） */
  orderIds: string[]
  locations: GearLocation[]
  /** 被领用的唯一替换轮 id（每种只可能出现一次） */
  consumedReplacementIds: string[]
  decisions: MergeDecision[]
  /** 一句话搭配结论 */
  headline: string
}

interface ShaftClaim {
  shaft: ShaftId
  gear: Gear
  /** 0=基线占位 1=对调派生 2=替换单直接主张 */
  priority: number
  sourceOrderId: string
  kind: 'baseline' | 'transpose' | 'direct-replace'
}

function cloneWheelset(wheelset: Wheelset): Wheelset {
  return structuredClone(wheelset)
}

/**
 * 纯函数：把一组离线单归并成唯一合装搭配。
 * 对单号去重并按 id 规范排序后做约束归并，因此 [甲,乙] 与 [乙,甲] 结果完全一致；
 * 重复传入同一批单不会重复执行任何动作（没有可变轮组被反复重放）。
 */
export function mergeOrders(base: Wheelset, orders: readonly ModificationOrder[]): MergedAssembly {
  const baseFingerprint = fingerprintWheelset(base)

  // 1) 按单号去重（重试 / 重复送达不产生第二份效果），并校验共同基线
  const ordersById = new Map<string, ModificationOrder>()
  for (const order of orders) {
    if (order.baseFingerprint !== baseFingerprint) throw new BaseMismatchError(order, baseFingerprint)
    if (!ordersById.has(order.id)) ordersById.set(order.id, order)
  }
  const uniqueOrders = [...ordersById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  // 物理轮名册：基线一对 + 盒内备用，所有轮子最终都要有去向
  const roster = new Map<string, Gear>()
  for (const gear of [base.drive, base.driven, ...base.spares]) {
    if (roster.has(gear.id)) throw new OrderMergeError(`轮盒名册中物理轮身份重复：${gear.id}`)
    roster.set(gear.id, gear)
  }
  const baselineShaft = new Map<string, ShaftId>([
    [base.drive.id, 'drive'],
    [base.driven.id, 'driven'],
  ])

  const claimsByShaft = new Map<ShaftId, ShaftClaim[]>()
  const addClaim = (claim: ShaftClaim) => {
    const list = claimsByShaft.get(claim.shaft) ?? []
    list.push(claim)
    claimsByShaft.set(claim.shaft, list)
  }

  // 基线占位（最低优先级；没有任何改单时仍是旧版搭配）
  addClaim({ shaft: 'drive', gear: base.drive, priority: 0, sourceOrderId: 'baseline', kind: 'baseline' })
  addClaim({ shaft: 'driven', gear: base.driven, priority: 0, sourceOrderId: 'baseline', kind: 'baseline' })

  const decisions: MergeDecision[] = []
  const consumed = new Set<string>()

  // 2) 逐单翻译成轴位主张（顺序只影响决策文本顺序，不影响裁决结果）
  for (const order of uniqueOrders) {
    const op = order.operation
    if (op.kind === 'swap-pair') {
      const [firstId, secondId] = op.pair
      const firstShaft = baselineShaft.get(firstId)
      const secondShaft = baselineShaft.get(secondId)
      const firstGear = roster.get(firstId)
      const secondGear = roster.get(secondId)
      if (!firstShaft || !secondShaft || firstShaft === secondShaft || !firstGear || !secondGear) {
        throw new OrderMergeError(`单据 ${order.code} 的对调对象不是基线轮组上的两个不同轴位轮：${order.id}`)
      }
      // 对调 = 两只物理轮互换轴位：A 轮去 B 的原轴位，B 轮去 A 的原轴位
      addClaim({ shaft: secondShaft, gear: firstGear, priority: 1, sourceOrderId: order.id, kind: 'transpose' })
      addClaim({ shaft: firstShaft, gear: secondGear, priority: 1, sourceOrderId: order.id, kind: 'transpose' })
      decisions.push({
        id: `apply-swap-${order.id}`,
        tone: 'change',
        title: `${order.code}单：两轮对调照办`,
        detail: `按物理轮身份归并换位意图——${firstGear.teeth} 齿 ${SHAFT_LABEL[firstShaft]}→${SHAFT_LABEL[secondShaft]}，${secondGear.teeth} 齿 ${SHAFT_LABEL[secondShaft]}→${SHAFT_LABEL[firstShaft]}；同一单重试只认一次，不会再对调回来。`,
      })
      continue
    }

    // replace-shaft-gear
    const baselineGearAtShaft = base[op.shaft]
    if (baselineGearAtShaft.teeth !== op.atTeeth || baselineGearAtShaft.id !== `gear-${op.atTeeth}`) {
      throw new OrderMergeError(
        `单据 ${order.code} 指认的 ${SHAFT_LABEL[op.shaft]} ${op.atTeeth} 齿与基线（${baselineGearAtShaft.teeth} 齿）不符：${order.id}`,
      )
    }
    const replacement = roster.get(op.replacement.id)
    if (!replacement || replacement.teeth !== op.replacement.teeth) {
      throw new OrderMergeError(`单据 ${order.code} 要换上的 ${op.replacement.teeth} 齿轮不在轮盒名册中：${order.id}`)
    }
    if (replacement.origin !== 'replacement-box') {
      throw new OrderMergeError(`替换轮 ${replacement.id} 不是轮盒中的替换件：${order.id}`)
    }
    // 唯一资源：同一只替换轮被不同单重复领用即冲突，合装中断并保留旧版
    if (consumed.has(replacement.id)) {
      throw new ResourceConflictError(`只有一个 ${replacement.teeth} 齿轮，多张改装单重复领用了 ${replacement.id}。`)
    }
    consumed.add(replacement.id)
    addClaim({ shaft: op.shaft, gear: replacement, priority: 2, sourceOrderId: order.id, kind: 'direct-replace' })
    decisions.push({
      id: `apply-replace-${order.id}`,
      tone: 'change',
      title: `${order.code}单：${SHAFT_LABEL[op.shaft]} ${op.atTeeth} 齿换 ${replacement.teeth} 齿`,
      detail: `唯一的 ${replacement.teeth} 齿替换轮（${replacement.id}）安装到${SHAFT_LABEL[op.shaft]}，原 ${op.atTeeth} 齿在该工位被接替；该轮全程只领用一次。`,
    })
  }

  // 3) 每个轴位按优先级裁决；同优先级、不同轮的直接主张互斥 → 抛错（旧版不受影响）
  const orderLabel = (sourceOrderId: string): string => {
    if (sourceOrderId === 'baseline') return '基线'
    const order = uniqueOrders.find((item) => item.id === sourceOrderId)
    return order ? `${order.code}单` : sourceOrderId
  }
  const winner = new Map<ShaftId, ShaftClaim>()
  for (const shaft of ['drive', 'driven'] as const) {
    const list = claimsByShaft.get(shaft) ?? []
    list.sort((a, b) => b.priority - a.priority || a.sourceOrderId.localeCompare(b.sourceOrderId))
    const top = list[0]
    if (!top) throw new OrderMergeError(`${SHAFT_LABEL[shaft]}没有任何装配主张。`)
    const tied = list.filter((claim) => claim.priority === top.priority)
    const tiedGearIds = new Set(tied.map((claim) => claim.gear.id))
    if (tiedGearIds.size > 1) {
      throw new ResourceConflictError(
        `${SHAFT_LABEL[shaft]}收到互斥的直接装配主张（${[...tiedGearIds].join('、')}），需老师裁决；本次合装中断，旧版继续供试配。`,
      )
    }
    winner.set(shaft, top)
  }

  const driveClaim = winner.get('drive')!
  const drivenClaim = winner.get('driven')!
  const mountedIds = new Set([driveClaim.gear.id, drivenClaim.gear.id])

  // 4) 冲突取舍说明：被高优先级主张挤出轴位的派生轮
  for (const shaft of ['drive', 'driven'] as const) {
    const winning = winner.get(shaft)!
    for (const claim of claimsByShaft.get(shaft) ?? []) {
      if (claim.gear.id === winning.gear.id) continue
      if (claim.kind === 'transpose' && winning.kind === 'direct-replace') {
        decisions.push({
          id: `tradeoff-${shaft}-${claim.gear.id}`,
          tone: 'tradeoff',
          title: `取舍：${SHAFT_LABEL[shaft]}以替换单的 ${winning.gear.teeth} 齿为准`,
          detail: `甲单对调本把 ${claim.gear.teeth} 齿轮送往${SHAFT_LABEL[shaft]}，但乙单（及老师明确要求）要在${SHAFT_LABEL[shaft]}装 ${winning.gear.teeth} 齿；两轴只能装两轮，${claim.gear.teeth} 齿原轮退入轮盒备用，不参与本次新轮组演算。`,
        })
      } else if (claim.kind === 'baseline' && winning.kind !== 'baseline') {
        decisions.push({
          id: `change-baseline-${shaft}-${claim.gear.id}`,
          tone: 'change',
          title: `${SHAFT_LABEL[shaft]}离开基线 ${claim.gear.teeth} 齿`,
          detail: `基线占位被${orderLabel(winning.sourceOrderId)}的 ${winning.gear.teeth} 齿主张接替。`,
        })
      }
    }
  }

  const spares = [...roster.values()].filter((gear) => !mountedIds.has(gear.id))
  const wheelset: Wheelset = {
    drive: driveClaim.gear,
    driven: drivenClaim.gear,
    spares,
  }

  // 关键取舍的显式裁决记录：基线从动 48 被甲的对调送到主动位，而从动工位由乙的 60 接替。
  // 等价于对共同基线做三向归并：甲对主动位的改动（24→48）无冲突、保留；
  // 从动位同时被甲（48→24）与乙（48→60）修改，按老师“从动轴装 60”的明确要求裁决给乙。
  if (driveClaim.kind === 'transpose' && driveClaim.gear.id === base.driven.id && drivenClaim.kind === 'direct-replace') {
    decisions.push({
      id: 'reconcile-original-48',
      tone: 'tradeoff',
      title: '取舍裁决：原 48 在从动位被 60 接替，同时随甲单对调到主动轴',
      detail: `乙单要换的是“从动位的 48”这个工位结果：归并后从动轴装 ${drivenClaim.gear.teeth} 齿，原从动 48 不再占据从动位；甲单“换位照办”，把同一只 48 轮换到主动轴继续服役，并未报废。从动位上甲送来的 24 与乙的唯一 60 冲突，按老师要求以 60 为准，24 退入轮盒。若把“换掉原来的 48”理解为必须下架报废该轮，则甲单对调的 48 这一腿无法成立，搭配退化为仅乙单的 24/60，与“换位照办”矛盾；故合装取 主动48 / 从动60。`,
    })
  }

  const locations: GearLocation[] = [...roster.values()].map((gear) => {
    const shaft = driveClaim.gear.id === gear.id ? 'drive' : drivenClaim.gear.id === gear.id ? 'driven' : undefined
    return { gearId: gear.id, teeth: gear.teeth, shaft, status: shaft ? 'mounted' : 'spare' }
  })

  const driveTeeth = wheelset.drive.teeth
  const drivenTeeth = wheelset.driven.teeth
  const ratio = driveTeeth / drivenTeeth
  const orderIds = uniqueOrders.map((order) => order.id)

  const headline = `合装搭配：主动轴 ${driveTeeth} 齿 · 从动轴 ${drivenTeeth} 齿`
  decisions.push({
    id: 'result-summary',
    tone: 'keep',
    title: headline,
    detail: `速比口径 主动/从动 = ${driveTeeth}/${drivenTeeth} = ${Number(ratio.toFixed(4))}；主动 1800 rpm 时从动输出 ${Math.round(1800 * ratio)} rpm。`,
  })

  return {
    wheelset,
    driveTeeth,
    drivenTeeth,
    ratio,
    outputRpm: (inputRpm: number) => inputRpm * ratio,
    orderIds,
    locations,
    consumedReplacementIds: [...consumed],
    decisions,
    headline,
  }
}

/** 把合装轮组翻译成现有试配演算所需的一条记录（默认沿用 100 齿、5 mm 节距皮带） */
export function wheelsetToRecord(
  wheelset: Wheelset,
  options: { beltTeeth?: number; pitch?: number; id?: string; name?: string; note?: string } = {},
): Item {
  const beltTeeth = options.beltTeeth ?? 100
  const pitch = options.pitch ?? 5
  return {
    id: options.id ?? `offline-merge-${wheelset.drive.teeth}-${wheelset.driven.teeth}`,
    name: options.name ?? `合装轮组 ${wheelset.drive.teeth}/${wheelset.driven.teeth}`,
    group: '离线改装单合装',
    values: {
      driver: wheelset.drive.teeth,
      driven: wheelset.driven.teeth,
      belt: beltTeeth,
      pitch,
    },
    note: options.note ?? '由甲（两轮对调）与乙（从动位 48 换 60）归并发布。',
  }
}

/* ------------------------------------------------------------------ */
/* 合装会话：送达去重、草稿预览、中断保旧、齐套后原子发布                */
/* ------------------------------------------------------------------ */

export interface DeliveryReceipt {
  orderId: string
  code: string
  /** 累计送达次数（首次 + 重试次数） */
  deliveries: number
  firstAt: string
  lastAt: string
  /** 本次调用是否为重复 / 重试送达 */
  duplicate: boolean
}

export interface ApplyEntry {
  orderId: string
  code: string
  at: string
  effect: string
}

export interface InterruptRecord {
  at: string
  reason: string
}

/** 可序列化的会话快照（存入浏览器存储；发布前 published 始终是旧版） */
export interface MergeSessionDTO {
  version: 1
  base: Wheelset
  expectedOrderIds: string[]
  /** 首次送达去重后的单据（保留首次送达顺序） */
  orders: ModificationOrder[]
  receipts: Record<string, DeliveryReceipt>
  applyLog: ApplyEntry[]
  /** 当前生效轮组：只有 commit 成功后才会被替换为合装新版 */
  published: Wheelset
  committedAt: string | null
  interrupts: InterruptRecord[]
}

export interface ReceiveResult {
  receipt: DeliveryReceipt
  /** 本次是否命中幂等去重 */
  duplicated: boolean
  /** 送达后对草稿归并的预览（不影响生效版本） */
  preview: MergedAssembly
}

export interface SessionView {
  dto: MergeSessionDTO
  receivedIds: string[]
  missingIds: string[]
  canCommit: boolean
  committed: boolean
  active: Wheelset
  preview: MergedAssembly | null
  canonical: MergedAssembly | null
  receipts: DeliveryReceipt[]
  applyLog: ApplyEntry[]
}

export class OrderMergeSession {
  private dto: MergeSessionDTO
  private readonly clock: () => string

  constructor(options: { dto?: MergeSessionDTO; base?: Wheelset; expectedOrderIds?: readonly string[]; now?: () => string } = {}) {
    this.clock = options.now ?? (() => new Date().toISOString())
    if (options.dto) {
      this.dto = options.dto
      return
    }
    const base = options.base ?? BASELINE_WHEELSET
    this.dto = {
      version: 1,
      base: cloneWheelset(base),
      expectedOrderIds: [...(options.expectedOrderIds ?? MERGE_BATCH_IDS)],
      orders: [],
      receipts: {},
      applyLog: [],
      published: cloneWheelset(base),
      committedAt: null,
      interrupts: [],
    }
  }

  /** 当前生效（供试配演算）的轮组——合装发布前永远是旧版 */
  activeWheelset(): Wheelset {
    return this.dto.published
  }

  /** 草稿归并预览：只反映已收到的单，绝不改动生效版本 */
  preview(): MergedAssembly | null {
    if (this.dto.orders.length === 0) return null
    return mergeOrders(this.dto.base, this.dto.orders)
  }

  /** 规范的两单全量归并结果（无论实际送达顺序，都等于最终搭配） */
  canonical(): MergedAssembly {
    const expected = this.dto.expectedOrderIds
      .map((id) => MERGE_BATCH_ORDERS.find((order) => order.id === id) ?? this.dto.orders.find((order) => order.id === id))
      .filter((order): order is ModificationOrder => Boolean(order))
    return mergeOrders(this.dto.base, expected)
  }

  missingIds(): string[] {
    const received = new Set(this.dto.orders.map((order) => order.id))
    return this.dto.expectedOrderIds.filter((id) => !received.has(id))
  }

  /**
   * 送达一张离线单。同单号重复送达（含页面重试 / 网络重发）幂等：
   * 只累加送达计数，不第二次计入归并、不第二次产生换轮效果。
   * 任何归并错误都只会抛出，草稿与 published 均保持原状。
   */
  receive(order: ModificationOrder): ReceiveResult {
    const now = this.clock()
    const existing = this.dto.receipts[order.id]
    if (existing) {
      existing.deliveries += 1
      existing.lastAt = now
      const preview = mergeOrders(this.dto.base, this.dto.orders)
      return { receipt: { ...existing }, duplicated: true, preview }
    }

    // 新单：先做一次归并校验，失败则不留任何痕迹
    mergeOrders(this.dto.base, [...this.dto.orders, order])

    this.dto.orders.push(order)
    this.dto.receipts[order.id] = {
      orderId: order.id,
      code: order.code,
      deliveries: 1,
      firstAt: now,
      lastAt: now,
      duplicate: false,
    }
    this.dto.applyLog.push({
      orderId: order.id,
      code: order.code,
      at: now,
      effect:
        order.operation.kind === 'swap-pair'
          ? `对调 ${order.operation.pair.map((id) => this.gearName(id)).join(' ↔ ')}（仅执行一次）`
          : `领用唯一 ${order.operation.replacement.teeth} 齿轮安装到${SHAFT_LABEL[order.operation.shaft]}（仅执行一次）`,
    })
    // 收到新单后，此前的发布状态不再代表完整草稿（需要重新齐套发布）
    this.dto.committedAt = null

    const preview = mergeOrders(this.dto.base, this.dto.orders)
    return { receipt: { ...this.dto.receipts[order.id] }, duplicated: false, preview }
  }

  private gearName(id: string): string {
    const gear = [this.dto.base.drive, this.dto.base.driven, ...this.dto.base.spares].find((item) => item.id === id)
    return gear ? `${gear.teeth}齿` : id
  }

  /**
   * 完成合装并原子发布：两单齐套且归并无冲突后，published 一次性切换为新轮组。
   * 缺单抛 MergeIncompleteError；此时旧版原样保留，可继续试配。
   * 重复调用（重试提交）返回同一搭配，不会额外换轮。
   */
  commit(): MergedAssembly {
    const missing = this.missingIds()
    const ordersById = new Map(this.dto.orders.map((order) => [order.id, order]))
    if (missing.length > 0) throw new MergeIncompleteError(missing, ordersById)
    const resolution = mergeOrders(this.dto.base, this.dto.orders)
    // 单一赋值即原子切换；随后的演算只读 published
    this.dto.published = cloneWheelset(resolution.wheelset)
    this.dto.committedAt = this.clock()
    return resolution
  }

  /** 记录一次合装中断（例如中途关闭 / 归并失败）；旧版继续供试配，草稿保留可续送 */
  interrupt(reason: string): InterruptRecord {
    const record: InterruptRecord = { at: this.clock(), reason }
    this.dto.interrupts.push(record)
    return record
  }

  /** 清空草稿与回执，回到只保留旧版基线的初始状态（不动历史存储以外的东西） */
  reset(): void {
    const now = this.clock()
    this.dto = {
      version: 1,
      base: cloneWheelset(this.dto.base),
      expectedOrderIds: [...this.dto.expectedOrderIds],
      orders: [],
      receipts: {},
      applyLog: [],
      published: cloneWheelset(this.dto.base),
      committedAt: null,
      interrupts: [{ at: now, reason: '重置合装会话' }],
    }
  }

  isCommitted(): boolean {
    return this.dto.committedAt !== null
  }

  serialize(): string {
    return JSON.stringify(this.dto)
  }

  toView(): SessionView {
    const preview = this.preview()
    let canonical: MergedAssembly | null = null
    try {
      canonical = this.canonical()
    } catch {
      canonical = null
    }
    return {
      dto: this.dto,
      receivedIds: this.dto.orders.map((order) => order.id),
      missingIds: this.missingIds(),
      canCommit: this.missingIds().length === 0,
      committed: this.isCommitted(),
      active: this.dto.published,
      preview,
      canonical,
      receipts: Object.values(this.dto.receipts).map((receipt) => ({ ...receipt })),
      applyLog: [...this.dto.applyLog],
    }
  }

  static fromJSON(text: string, options: { now?: () => string } = {}): OrderMergeSession {
    const dto = JSON.parse(text) as MergeSessionDTO
    if (dto.version !== 1 || !dto.base || !dto.published || !Array.isArray(dto.orders)) {
      throw new OrderMergeError('离线合装会话存储格式无法识别。')
    }
    return new OrderMergeSession({ dto, now: options.now })
  }
}

/** 浏览器存储键（与 workspace 状态分开，避免改动既有 State 校验） */
export const ORDER_MERGE_STORAGE_KEY = 'xuzhe-80-belt-ratio-workbench:offline-merge:v1'

/** 读取本地合装会话；无记录或损坏时返回 null（调用方回退到全新会话） */
export function loadMergeSession(storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): OrderMergeSession | null {
  if (!storage) return null
  try {
    const text = storage.getItem(ORDER_MERGE_STORAGE_KEY)
    return text ? OrderMergeSession.fromJSON(text) : null
  } catch {
    return null
  }
}

export function saveMergeSession(session: OrderMergeSession, storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): string {
  if (!storage) return '当前环境不支持本地存储。'
  try {
    storage.setItem(ORDER_MERGE_STORAGE_KEY, session.serialize())
    return ''
  } catch {
    return '浏览器无法保存合装会话，请释放存储空间后重试。'
  }
}
