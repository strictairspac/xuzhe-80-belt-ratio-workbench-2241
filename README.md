# 带轮课堂·两轴传动试配

带轮课堂的四名实训助教给新生准备低载两轴传动模型。备课员从轮盒和皮带盒选配件，记录节距、齿数和皮带齿数。复核员按滑台孔位、演示转速和小轮包角筛选组合后，将装配顺序交给当班助教。

## 业务模块

1. 两轴备课板
2. 带轮与皮带备选
3. 转速和包角试配
4. 装配清单
5. 离线改装合装（两张离线改装单的顺序无关归并、重试幂等与中断保旧）

核心数据包括 同步轮对、皮带规格、滑台孔位窗口。

## 离线改装单合装

`src/domain/offlineOrders.ts` 实现离线改装单的合并引擎，`src/pages/OrderMerge.vue` 提供「离线改装合装」页面（导航第 5 项，路由 `/merge`）。

- 两张单都照同一基线轮组开：主动轴 24 齿、从动轴 48 齿，轮盒内另有且仅有一只 60 齿替换轮。
- 甲单把原 24/48 两轮对调；乙单要求「从动位的 48 齿换 60 齿」，老师明确要求从动轴装上 60。
- 引擎按物理轮身份把单据翻译成轴位主张，对**去重后的单号集合**做可交换归并：直接替换主张优先于对调派生主张，基线占位最低。
- 合装结论唯一：**主动轴 48 齿（原从动 48 经甲单对调上位）· 从动轴 60 齿（乙单唯一 60）**；甲单送往从动位的原 24 齿轮被 60 让出轴位，退入轮盒备用——这就是合装的取舍（两轴装不下 24/48/60 三只轮）。速比 48/60 = 0.8，1800 rpm 下输出 1440 rpm，是温和减速；仅甲单对调的 48/24 会输出 3600 rpm。
- 两张单谁先送到结果相同；同单号重试只累加送达次数、不第二次计入归并，换轮不会重复。
- 合装会话分草稿与发布两态：缺单、冲突或中断时 `activeWheelset()` 始终返回旧版 24/48 供试配；两单齐套且归并无冲突后 `commit()` 原子发布新轮组，页面的转速/包角演算才改用 48/60。会话持久化在本站 `localStorage`（`xuzhe-80-belt-ratio-workbench:offline-merge:v1`），刷新 / 中断后可恢复。

不变量由无依赖断言脚本锁定：

```sh
npm run verify:merge
```

该脚本覆盖规范搭配、两种送达顺序、多次重试幂等、缺单 / 冲突 / 中断刷新保旧、发布前后演算版本切换等 23 组断言。

## 浏览器计算

节圆直径用齿数乘节距除以 π。由等节距开口带的两段公切线和两段圆弧求长度，二分反解对应中心距并复核小轮包角。输出转速按主动齿数除以从动齿数换算。仅用于空载教具示意，承载、安装预紧和规格兼容性由教具手册确认。

预置方案和演示资料由 `src/domain/` 提供。记录、演算快照和交接凭证存入当前站点的浏览器存储。每次演算保存输入名称、参数和结果，已有签发记录可随结果导出 JSON。首次打开时装载样例，刷新时保留浏览器状态。

## 使用方式

```sh
docker compose up -d --build --wait
```

访问 http://localhost:18864。可在命令前添加 `FRONTEND_PORT=其他端口`。容器运行生产版静态页面，NGINX 对前端路由做回落。结束使用后执行 `docker compose down`。

本地开发使用 Node.js 22.23.4。执行 `npm ci` 和 `npm run dev`，生产构建执行 `npm run build`。

| 演示身份 | 录入记录 | 运行演算 | 签发 | 导出签发凭证 |
|---|---|---|---|---|
| 录入员 | 是 | 是 | 否 | 是 |
| 复核员 | 否 | 是 | 是 | 是 |
| 访客 | 否 | 否 | 否 | 否 |

这些身份用于离线演示流程和页面权限。同一浏览器站点上的人可通过页面切换身份，生产部署需要另行引入身份验证才能强制实施访问控制。

## 业务演练

1. 08:45 从模型盒取一对 24 与 48 齿同步轮和 100 齿皮带。
2. 登记 5 mm 节距，确认备选轮组为同一节距。
3. 用 1800 rpm 桌面演示档复核窄滑台有效行程。
4. 切到短底板夹装档核对包角和中心距。
5. 查看速比反置的加速组是否会突破输出转速范围。
6. 下载候选轮组和轴心孔位，交给装配助教。

## 技术栈

Vue 3.5.47, Vue Router 5.6.1, Pinia 4.1.0, Element Plus 2.14.9, Vite 8.4.1, TypeScript 6.0.3, Node.js 22.23.4, Web Storage, NGINX, Docker Compose

## 目录结构

```text
src/                         浏览器端应用
  main.ts                    挂载 Vue、Pinia、路由和 Element Plus 组件
  Shell.vue                  全局导航与演示身份切换
  router.ts                  四个业务页面的路由与默认跳转
  store.ts                   Pinia 工作区状态与更新订阅
  library.ts                 Element Plus 按钮与状态标签封装
  library-components.d.ts    全局组件的模板类型声明
  domain/                    本项目的业务数据和计算
    records.ts               「带轮与皮带备选」的录入字段与初始样例
    controls.ts              「转速和包角试配」的参数与对比方案
    analysis.ts              按齿数计算速比并用开口皮带几何估算中心距与包角
    geometry.ts              「转速和包角试配」使用的领域辅助计算
    offlineOrders.ts         离线改装单的意图归并、幂等会话与事务发布
  pages/                     路由页面
    Overview.vue             「两轴备课板」的示例图与当前进度
    Records.vue              「带轮与皮带备选」的维护、检索和分组筛选
    Workbench.vue            「转速和包角试配」的参数调整、选样与复核结果
    Handoff.vue              「装配清单」的历史、签发与凭证下载
    OrderMerge.vue           「离线改装合装」的送单演示、中断/发布与新旧轮组试配对比
  scripts/
    verify-merge.ts          合装不变量断言（npm run verify:merge）
  components/                跨页面的界面组件
    FieldInput.vue           按字段类型显示数值、文本或选项输入
    MetricsStrip.vue         显示关键指标及读数口径
    PlotPanel.vue            把计算结果绘制成条形图或几何图
    RecordEditor.vue         编辑记录与确认删除
    RecordTable.vue          显示业务明细并进入编辑
    ResultPanel.vue          组织计算结论、指标、图表与逐项发现
    ScenarioPicker.vue       切换业务预设
    SectionHead.vue          统一页面标题与操作区
  core/                      共享数据模型与本地工作流
    types.ts                 录入记录、计算结果、快照和身份类型
    workspace.ts             项目信息、路由路径、角色权限与数字显示
    state.ts                 协调记录更新、演算与交接签发
    storage.ts               站点隔离存储、样例装载与读写保护
    validation.ts            字段范围、选项和输入转换规则
    records.ts               记录查找、分组与选样
    exports.ts               创建和下载交接 JSON
  styles/                    界面样式
    base.css                 配色、字体、表单元素与通用样式
    layout.css               导航、页面栅格和响应式布局
    results.css              指标、分析图和复核结果的样式
brief.json                   场景信息、页面标题、主题色与演示流程
index.html                   Vite 应用入口文档
package.json                 运行脚本与锁定的直接依赖
package-lock.json            npm ci 使用的完整依赖锁
vite.config.ts               Vue 插件及生产构建配置
tsconfig.json                TypeScript 和 Vue 模板类型检查配置
Dockerfile                   Node.js 构建与 NGINX 静态发布
compose.yaml                 前端服务、监听端口与健康检查
nginx.conf                   静态资源缓存、健康检查和前端路由回落
.env.example                 前端端口 FRONTEND_PORT 的配置样例
.dockerignore                排除依赖、日志和本地构建目录
.gitignore                   排除本地开发产物与环境文件
```
