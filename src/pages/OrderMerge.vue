<script setup lang="ts">
import { computed, ref } from 'vue'
import { meta } from '../core/workspace'
import { controls, scenarios } from '../domain/controls'
import { evaluate } from '../domain/analysis'
import { useWorkspace } from '../store'
import FieldInput from '../components/FieldInput.vue'
import ResultPanel from '../components/ResultPanel.vue'
import ScenarioPicker from '../components/ScenarioPicker.vue'
import SectionHead from '../components/SectionHead.vue'
import {
  ORDER_JIA,
  ORDER_YI,
  MERGE_BATCH_ORDERS,
  OrderMergeSession,
  loadMergeSession,
  saveMergeSession,
  wheelsetToRecord,
} from '../domain/offlineOrders'
import type { ModificationOrder, SessionView } from '../domain/offlineOrders'
import type { InputValue, Item, Parameters, Result } from '../core/types'

const app = useWorkspace()
const readonly = computed(() => app.state.role === 'reader')

// 会话从浏览器存储恢复：中断 / 刷新后旧版轮组与草稿回执都还在
const session = loadMergeSession() ?? new OrderMergeSession()
const view = ref<SessionView>(session.toView())
const notice = ref<{ tone: 'good' | 'warn'; text: string } | null>(null)
const busy = ref(false)
const scenarioIndex = ref(0)
const params = ref<Parameters>({ ...scenarios[0].values })

function persist() {
  const error = saveMergeSession(session)
  if (error) notice.value = { tone: 'warn', text: error }
}

function refresh(message?: { tone: 'good' | 'warn'; text: string }) {
  view.value = session.toView()
  persist()
  if (message) notice.value = message
}

function fail(error: unknown) {
  notice.value = { tone: 'warn', text: error instanceof Error ? error.message : '合装操作未完成，旧版轮组仍保留供试配。' }
  view.value = session.toView()
  persist()
}

/** 送达一张单；同单号再次调用即重试，引擎按单号幂等去重 */
function deliver(order: ModificationOrder) {
  if (readonly.value || busy.value) return
  try {
    const result = session.receive(order)
    refresh(
      result.duplicated
        ? { tone: 'good', text: `${order.code} 单为重试送达：已按单号幂等去重，对调 / 换轮不会重复执行。` }
        : { tone: 'good', text: `${order.code} 单已送达并计入合装草稿；在两单合完发布前，试配仍用旧版轮组。` },
    )
  } catch (error) {
    fail(error)
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 一键演示两种送达顺序，证明谁先送到结果相同 */
async function demoSequence(kind: 'jia-first' | 'yi-first') {
  if (readonly.value || busy.value) return
  busy.value = true
  try {
    session.reset()
    refresh()
    const sequence = kind === 'jia-first' ? [ORDER_JIA, ORDER_YI] : [ORDER_YI, ORDER_JIA]
    for (const order of sequence) {
      session.receive(order)
      refresh({ tone: 'good', text: `演示送达：${order.title}。` })
      await sleep(430)
    }
    const resolution = session.commit()
    refresh({ tone: 'good', text: `两单齐套，合装发布完成：${resolution.headline}（两种送达顺序结果一致）。` })
  } catch (error) {
    fail(error)
  } finally {
    busy.value = false
  }
}

function interruptMerge() {
  if (readonly.value || busy.value) return
  session.interrupt('备课工作台模拟合装中断')
  refresh({ tone: 'warn', text: '已模拟合装中断：旧版 24/48 继续供试配，草稿与送达回执保留；可继续送单或刷新页面恢复。' })
}

function resetSession() {
  if (readonly.value || busy.value) return
  session.reset()
  refresh({ tone: 'good', text: '已清空草稿，恢复旧版基线轮组：主动 24 / 从动 48。' })
}

function publish() {
  if (readonly.value || busy.value) return
  try {
    const resolution = session.commit()
    refresh({ tone: 'good', text: `两单合完并原子发布：${resolution.headline}；试配演算已改用新轮组。` })
  } catch (error) {
    fail(error)
  }
}

function chooseScenario(index: number) {
  scenarioIndex.value = index
  params.value = { ...scenarios[index].values }
}

function setParam(key: string, value: InputValue) {
  params.value = { ...params.value, [key]: value }
}

function recordForTeeth(driveTeeth: number, drivenTeeth: number, id: string, name: string): Item {
  return {
    id,
    name,
    group: '离线改装单合装',
    values: { driver: driveTeeth, driven: drivenTeeth, belt: 100, pitch: 5 },
    note: '离线改装单合装页面试配（100 齿、5 mm 节距皮带沿用首副范例）。',
  }
}

interface TrialRow {
  key: string
  label: string
  teeth: string
  result: Result
  active: boolean
}

/** 同一套边界参数下对比：旧版基线 / 合装新版 / 仅甲单对调组 */
const trialRows = computed<TrialRow[]>(() => {
  const p = params.value
  const mergedDrive = view.value.canonical?.driveTeeth ?? 48
  const mergedDriven = view.value.canonical?.drivenTeeth ?? 60
  const rows: Array<{ key: string; label: string; drive: number; driven: number; active: boolean }> = [
    { key: 'baseline', label: '旧版基线（两单开单依据）', drive: 24, driven: 48, active: !view.value.committed },
    { key: 'merged', label: '合装新版（甲对调 + 乙换60）', drive: mergedDrive, driven: mergedDriven, active: view.value.committed },
    { key: 'replace-only', label: '仅乙单（48 直接换 60，不执行对调）', drive: 24, driven: mergedDriven, active: false },
    { key: 'swap-only', label: '仅甲单对调（不合乙）', drive: 48, driven: 24, active: false },
  ]
  return rows.map((row) => ({
    key: row.key,
    label: row.label,
    teeth: `${row.drive}/${row.driven}`,
    result: evaluate([recordForTeeth(row.drive, row.driven, `trial-${row.key}`, row.label)], p),
    active: row.active,
  }))
})

/** 工作台实际演算口径：只使用当前生效（已发布）轮组 */
const activeResult = computed<Result>(() => {
  const active = view.value.active
  const record = wheelsetToRecord(active, {
    id: 'trial-active-published',
    name: `当前生效轮组 ${active.drive.teeth}/${active.driven.teeth}`,
  })
  return evaluate([record], params.value)
})

function receiptOf(orderId: string) {
  return view.value.receipts.find((receipt) => receipt.orderId === orderId) ?? null
}

const moduleTitle = meta.modules[4] ?? '离线改装合装'
</script>

<template>
  <main class="merge-page">
    <SectionHead :title="moduleTitle" hint="两张离线单都照主动 24、从动 48 的轮组开：甲单对调两轮，乙单把从动位 48 换成唯一的 60。归并保证送达顺序无关、重试不重复换轮；中断保留旧版试配，两单合完才用新轮组演算。">
      <div class="actions">
        <AppButton :disabled="readonly || busy" @click="demoSequence('jia-first')">演示 甲→乙 送达</AppButton>
        <AppButton :disabled="readonly || busy" @click="demoSequence('yi-first')">演示 乙→甲 送达</AppButton>
      </div>
    </SectionHead>

    <p v-if="readonly" class="feedback" role="alert">访客身份为只读：可查看归并结论与试配对比；切换到录入员或复核员后可操作送单与合装发布。</p>
    <p v-if="notice" class="merge-notice" :class="notice.tone" role="status">{{ notice.text }}</p>

    <section class="panel merge-answer" data-testid="merge-answer" aria-label="合装结论">
      <div class="answer-axis">
        <span class="axis-label">主动轴</span>
        <strong class="axis-teeth" data-testid="answer-drive">{{ view.canonical?.driveTeeth ?? 48 }}</strong>
        <span class="axis-unit">齿</span>
        <small>原从动 48 经甲单对调落到此轴</small>
      </div>
      <div class="answer-link" aria-hidden="true">
        <span>甲：两轮对调</span>
        <span>乙：从动位 48 → 60</span>
        <strong>规范归并</strong>
      </div>
      <div class="answer-axis">
        <span class="axis-label">从动轴</span>
        <strong class="axis-teeth" data-testid="answer-driven">{{ view.canonical?.drivenTeeth ?? 60 }}</strong>
        <span class="axis-unit">齿</span>
        <small>乙单唯一 60，老师指定装此轴</small>
      </div>
      <div class="answer-tradeoff">
        <StatusPill tone="warn">取舍：原 24 齿轮退备用</StatusPill>
        <p>共三只轮（24 / 48 / 60）、两根轴；从动位同时被甲单送来的 24 与乙单的 60 声称，按老师明确要求以 60 为准，24 退入轮盒，不参与新轮组演算。</p>
      </div>
    </section>

    <div class="work-grid merge-grid">
      <div class="merge-flow">
        <section class="panel">
          <h2>离线改装单送达</h2>
          <article v-for="order in MERGE_BATCH_ORDERS" :key="order.id" class="order-card" :class="{ received: receiptOf(order.id) }">
            <header class="order-head">
              <h3>{{ order.title }}</h3>
              <StatusPill :tone="receiptOf(order.id) ? 'good' : 'neutral'">
                {{ receiptOf(order.id) ? `已送达 · 第 ${receiptOf(order.id)!.deliveries} 次（重试幂等）` : '未送达' }}
              </StatusPill>
            </header>
            <p class="order-instruction">{{ order.instruction }}</p>
            <p class="order-meta">{{ order.sheet }} · 单号 <code>{{ order.id }}</code></p>
            <div class="actions">
              <AppButton primary :disabled="readonly || busy" @click="deliver(order)">
                {{ receiptOf(order.id) ? '重试送达（不重复换轮）' : '送达这张单' }}
              </AppButton>
            </div>
          </article>

          <div class="actions merge-tools">
            <AppButton :disabled="readonly || busy || view.receivedIds.length === 0" @click="interruptMerge">模拟合装中断</AppButton>
            <AppButton :disabled="readonly || busy" @click="resetSession">清空 / 重置</AppButton>
            <AppButton primary :disabled="readonly || busy || !view.canCommit" @click="publish">完成合装并发布新轮组</AppButton>
          </div>
          <p class="flow-state">
            流程状态：
            <StatusPill :tone="view.committed ? 'good' : 'warn'">
              {{ view.committed ? '两单已合完 · 新轮组已发布' : `草稿中 · 已收 ${view.receivedIds.length}/2 单` }}
            </StatusPill>
            <span v-if="view.missingIds.length" class="muted">
              尚缺：{{ view.missingIds.map((id) => MERGE_BATCH_ORDERS.find((order) => order.id === id)?.code ?? id).join('、') }}单
            </span>
          </p>
        </section>

        <section class="panel">
          <h2>换轮台账与取舍依据</h2>
          <ul class="apply-log">
            <li v-for="entry in view.applyLog" :key="entry.orderId + entry.at">
              <StatusPill tone="good">{{ entry.code }}单</StatusPill>
              <span class="log-effect">{{ entry.effect }}</span>
              <time>{{ entry.at }}</time>
            </li>
            <li v-if="view.applyLog.length === 0" class="muted">尚无单据计入；同单号重试不会在此产生第二条换轮记录。</li>
          </ul>
          <ul class="decision-list">
            <li v-for="decision in view.canonical?.decisions ?? []" :key="decision.id">
              <StatusPill :tone="decision.tone === 'tradeoff' ? 'warn' : decision.tone === 'change' ? 'good' : 'neutral'">{{ decision.title }}</StatusPill>
              <p>{{ decision.detail }}</p>
            </li>
          </ul>
        </section>
      </div>

      <div class="merge-trial">
        <section class="panel active-version">
          <h2>当前生效轮组（试配演算只认这一版）</h2>
          <div class="shaft-readout">
            <div class="shaft-box">
              <span>主动轴</span>
              <strong data-testid="active-drive">{{ view.active.drive.teeth }}</strong>
              <small>{{ view.active.drive.name }}</small>
            </div>
            <div class="ratio-box">
              <span>转速比 主/从</span>
              <strong>{{ (view.active.drive.teeth / view.active.driven.teeth).toFixed(3) }}</strong>
              <small>1800 rpm → {{ Math.round((1800 * view.active.driven.teeth) / view.active.drive.teeth) }} rpm</small>
            </div>
            <div class="shaft-box">
              <span>从动轴</span>
              <strong data-testid="active-driven">{{ view.active.driven.teeth }}</strong>
              <small>{{ view.active.driven.name }}</small>
            </div>
          </div>
          <p class="muted">发布前此处始终是旧版 24/48；缺单、中断或资源冲突都不会切换演算版本。</p>
        </section>

        <section class="panel">
          <h2>转速、中心距与包角试配对比</h2>
          <ScenarioPicker :active="scenarioIndex" @choose="chooseScenario" />
          <div class="form-grid compact merge-params">
            <FieldInput
              v-for="field in controls"
              :key="field.key"
              :field="field"
              :value="params[field.key] ?? ''"
              @change="setParam(field.key, $event)"
            />
          </div>
          <div class="table-scroll merge-compare">
            <table>
              <thead>
                <tr><th>轮组搭配（主/从）</th><th>几何与转速复核</th><th>结论读数</th></tr>
              </thead>
              <tbody>
                <tr v-for="row in trialRows" :key="row.key" :class="{ 'row-active': row.active }">
                  <td>
                    <strong>{{ row.label }}</strong><br />
                    <code>{{ row.teeth }} 齿</code>
                    <StatusPill v-if="row.active" tone="good">当前生效口径</StatusPill>
                  </td>
                  <td>{{ row.result.findings[0]?.detail ?? '—' }}</td>
                  <td>
                    <StatusPill :tone="row.result.findings[0]?.tone ?? 'neutral'">
                      {{ row.result.findings[0]?.value ?? '—' }}
                    </StatusPill>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="muted">取舍的量化对照（1800 rpm、100 齿 5 mm 皮带、桌面档边界 750–1250 rpm / 中心距 130–170 mm / 包角≥150°）：旧版 24/48 为 900 rpm、轴距 158.85 mm，全部合格；合装 48/60 速比 0.8、输出 1440 rpm、轴距约 114.6 mm、包角约 170.4°，属温和减速但需调低输入转速或换短孔位；仅乙单 24/60 为 720 rpm（略低于下限）；仅甲单对调 48/24 则冲到 3600 rpm，突破输出范围。合装在满足“换位照办 + 从动装 60”的同时避开了极端加速组。</p>
        </section>

        <ResultPanel :result="activeResult" />
      </div>
    </div>
  </main>
</template>

<style scoped>
.merge-notice { margin: 0 0 18px; padding: 11px 15px; border: 1px solid var(--line); font-size: 14px; background: var(--panel); }
.merge-notice.good { border-inline-start: 4px solid var(--good); }
.merge-notice.warn { border-inline-start: 4px solid var(--warn); color: var(--warn); }

.merge-answer {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) auto minmax(180px, 1fr) minmax(240px, 1.2fr);
  gap: 22px;
  align-items: center;
  margin-bottom: 20px;
  background: var(--panel-strong);
}
.answer-axis { display: grid; gap: 2px; justify-items: start; }
.axis-label { font-size: 13px; color: var(--muted); letter-spacing: 0.08em; }
.axis-teeth { font: 600 clamp(40px, 4vw, 62px) var(--code); line-height: 1.05; color: var(--accent); }
.axis-unit { font-size: 14px; color: var(--muted); }
.answer-axis small { color: var(--muted); font-size: 12.5px; }
.answer-link { display: grid; gap: 4px; font-size: 12.5px; color: var(--muted); text-align: center; }
.answer-link strong { color: var(--fg); font-size: 13px; }
.answer-tradeoff { display: grid; gap: 8px; align-content: start; }
.answer-tradeoff p { margin: 0; font-size: 13px; color: var(--muted); }

.merge-grid { align-items: start; }
.merge-flow, .merge-trial { display: grid; gap: 20px; min-width: 0; }
.order-card { border: 1px solid var(--line); background: var(--bg); padding: 15px 16px; margin-top: 14px; display: grid; gap: 8px; }
.order-card.received { border-color: color-mix(in oklch, var(--good), var(--line) 55%); }
.order-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.order-head h3 { margin: 0; font-size: 16px; }
.order-instruction { margin: 0; font-size: 14px; }
.order-meta { margin: 0; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.merge-tools { margin-top: 16px; }
.flow-state { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 14px 0 0; font-size: 13.5px; }
.muted { color: var(--muted); font-size: 13px; }

.apply-log { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 9px; }
.apply-log li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; font-size: 13px; border-bottom: 1px solid var(--line); padding-bottom: 9px; }
.apply-log time { font: 12px var(--code); color: var(--muted); white-space: nowrap; }
.log-effect { overflow-wrap: anywhere; }
.decision-list { list-style: none; margin: 16px 0 0; padding: 0; display: grid; gap: 12px; }
.decision-list li { display: grid; gap: 6px; }
.decision-list p { margin: 0; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }

.active-version h2 { margin-bottom: 12px; }
.shaft-readout { display: grid; grid-template-columns: 1fr auto 1fr; gap: 14px; align-items: stretch; }
.shaft-box, .ratio-box { display: grid; gap: 3px; justify-items: center; align-content: center; border: 1px solid var(--line); background: var(--bg); padding: 14px 10px; text-align: center; }
.shaft-box strong, .ratio-box strong { font: 600 34px var(--code); color: var(--accent); }
.ratio-box strong { font-size: 26px; }
.shaft-box span, .ratio-box span { font-size: 12px; color: var(--muted); }
.shaft-box small, .ratio-box small { font-size: 11.5px; color: var(--muted); }

.merge-params { margin: 14px 0; }
.merge-compare { margin: 6px 0 12px; }
.merge-compare table { white-space: normal; table-layout: fixed; }
.merge-compare th, .merge-compare td { white-space: normal; vertical-align: top; overflow-wrap: anywhere; }
.merge-compare th:nth-child(1), .merge-compare td:nth-child(1) { width: 27%; }
.merge-compare th:nth-child(2), .merge-compare td:nth-child(2) { width: 53%; }
.merge-compare th:nth-child(3), .merge-compare td:nth-child(3) { width: 20%; }
.merge-compare td:nth-child(3) .pill { white-space: nowrap; }
.merge-compare tr.row-active td { background: color-mix(in oklch, var(--accent-soft, var(--panel-strong)), var(--panel) 30%); }
.merge-compare code { font-family: var(--code); font-size: 12.5px; }

@media (max-width: 1080px) {
  .merge-answer { grid-template-columns: 1fr 1fr; }
  .answer-link { grid-column: 1 / -1; order: 3; }
  .answer-tradeoff { grid-column: 1 / -1; }
}
@media (max-width: 720px) {
  .merge-answer { grid-template-columns: 1fr; gap: 16px; }
  .answer-link { order: 0; }
  .shaft-readout { grid-template-columns: 1fr; }
  .apply-log li { grid-template-columns: auto 1fr; }
  .apply-log time { grid-column: 2; }
}
</style>
