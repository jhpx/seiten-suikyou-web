/*
 * 首页筛选条：三段 —— 排序（左）｜武器/圣遗物视图切换（中）｜漏斗筛选（右）。
 *
 * 布局规则：
 * ① 顺序 = 使用频率：先定「怎么排」，再切「看什么」，最后「收窄」。
 *    筛选是末态动作（点完就看结果），所以沉到最右；排序决定第一印象，放最左。
 * ② 视图切换居中（CSS 的 margin: 0 auto）：窄屏 wrap 成两行时它自己一行也是居中的。
 * ③ 筛选/排序只重画网格那一块（refreshRosterGrid），不重建筛选栏 ——
 *    重建会把下拉的选中态和展开态冲掉，交互断片。
 *
 * 筛选是一个漏斗按钮 + 一个**弹窗**：六组维度（稀有度 / 元素 / 套装 / 散件位置 / 等级 / 权重）
 * 都能多选 —— 维度内 OR、维度间 AND（选了火+水又选「吃暴击」，出的是「火或水里吃暴击的」）。
 * 弹窗（不是贴着按钮的小面板）是被逼出来的：小面板最宽只能到 300px，三组 chips 挤在里面
 * 要换行、要点中还得瞄准；而「勾三个元素再确定」本来就是一次大动作，给个大框更顺手。
 * 代价是**必须带草稿态**：弹窗里勾的只是 draft，点「确定」才写回 state.filter 并重画网格 ——
 * 否则每勾一下整页闪一次，而「取消」也没有意义了。
 *
 * 漏斗图标是自绘 inline SVG（项目没有现成的漏斗素材，也不想为一个图标引一套图标库）。
 *
 * 元素图标从名单里已有角色借、属性名由 /api/meta 返回 ——
 * 和卡片一个规矩：URL 和文案一律后端给，前端不拼路径、不写死词条名。
 *
 * 排序面板由 sort.js 提供（renderFilterBar 直接拼进来）。
 */

import { $, state, T, el, imgError, trashIcon, refreshRosterGrid, swapRosterFoot, reg } from '../../core.js'
import { closeMenus, closeModal, openDialog } from '../dialog.js'
import { rosterElems, rosterRanks, rosterSets, rosterStars, rosterScatterPositions, dropStaleFilter } from './filter-options.js'
import { sortPanel } from './sort.js'
import { scoreSwitch } from './score.js'

/* 元素选项：图标 + 名字，都从名单里已有角色身上借（URL 一律由接口返回） */
function elemOption (view, e) {
  const src = view.avatars.find(a => a.elem === e)
  const label = src?.elemText || e
  const img = el('img')
  img.src = src?.elemIcon || ''
  img.alt = label
  img.onerror = () => imgError(img)
  const node = el('span', 'rf-opt-elem')
  node.append(img, el('span', '', label))
  return { value: e, label, node }
}

/* 套装选项：只放图标（名字太长挤），图标从带这套的角色身上借（URL 一律后端给），
 * 由 .rf-chip img 统一缩到 18px。alt 留作读屏文本，不是可见 tooltip（手机无 hover）。 */
function setOption (set) {
  const img = el('img')
  img.src = set.icon || ''
  img.alt = set.name
  img.onerror = () => imgError(img)
  const node = el('span', 'rf-opt-set')
  node.append(img)
  /* value 用权威 setId（缺了退回 nameZh）：套装身份以它为准，同一个套不会裂成两组 */
  return { value: String(set.setId ?? set.nameZh), label: set.name, node }
}

/* 散件位置选项：文字借名单里那件圣遗物的 posName（后端按当前语言给），前端不另建部位名表。
   同一部位取第一个有名字的就够 —— 部位名跟语言走、跟是哪件无关。 */
function scatterPosOption (view, pos) {
  const art = view.avatars.flatMap(a => a.artifacts || []).find(x => !x.empty && String(x.pos) === pos)
  return { value: pos, label: art?.posName || pos }
}

/* 漏斗图标：上口宽、下管细的滤斗形。描边继承文字色（currentColor），
   激活/展开态跟着按钮文字一起变金。 */
function funnelIcon () {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M1.5 2h13L9.2 7.6v6.1l-2.4-1.4V7.6L1.5 2z')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.6')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

/* ───────────────────────── 筛选弹窗 ─────────────────────────
 * 壳子（遮罩 / 头 / 底 / Esc / 取消）走 dialog.js 的 openDialog，这里只管内容：
 * 三组 chips + 「勾的是草稿、确定才写回」。
 * 草稿是必须的：否则每勾一下整页闪一次，而「取消」也就没意义了。 */

/*
 * 一枚 chip：选中 = 金底金字。
 * 点的是 draft（草稿），不碰 state.filter —— 弹窗关掉前网格不该动。
 * paint / draft 都由调用方传进来：chip 是顶层函数，那两个是弹窗内的闭包，
 * 直接在点击回调里引用会因作用域链够不着而 ReferenceError。
 */
function chip (group, item, draft, paint) {
  const b = el('button', 'rf-chip')
  b.type = 'button'
  b.dataset.val = item.value
  b.append(item.node || document.createTextNode(item.label))
  b.addEventListener('click', () => {
    const arr = draft[group]
    const i = arr.indexOf(item.value)
    if (i < 0) arr.push(item.value)
    else arr.splice(i, 1)
    paint()
  })
  return b
}

/* 弹窗内容：`view` 取候选（元素/等级按名单裁剪），`paintBadge` 是漏斗角标的重画函数 */
function filterModal (view, paintBadge) {
  /* 候选先裁旧值再开草稿：换了 UID 之后上一份名单里选过的元素可能根本不存在，
     带着它进草稿会「面板里没一个亮着、结果却是空的」 */
  const elems = rosterElems(view)
  const ranks = rosterRanks(view)
  const sets = rosterSets(view)
  const stars = rosterStars(view)
  const scatterPos = rosterScatterPositions(view)
  dropStaleFilter('elem', elems)
  dropStaleFilter('rank', ranks)
  dropStaleFilter('set', sets.map(s => String(s.setId ?? s.nameZh)))
  dropStaleFilter('star', stars)
  dropStaleFilter('scatterPos', scatterPos)
  const draft = {
    elem: [...state.filter.elem],
    rank: [...state.filter.rank],
    weight: [...state.filter.weight],
    set: [...state.filter.set],
    star: [...state.filter.star],
    scatterPos: [...state.filter.scatterPos]
  }

  /* groups 与 .rf-fchips 容器按 DOM 顺序一一对应，paint() 靠这个配对点亮 */
  const groups = []
  let paint = () => {}
  const dlg = openDialog({
    title: T('filterTitle'),
    onOk: () => {
      for (const g of groups) state.filter[g.key] = [...draft[g.key]]
      paintBadge()
      refreshRosterGrid()
    },
    onClear: () => {
      for (const g of groups) draft[g.key] = []
      paint()
    }
  })
  const body = dlg.body

  /* groups 与 .rf-fchips 容器按 DOM 顺序一一对应，paint() 靠这个配对点亮。
   * variant 决定列宽：'tight' 窄列（图标/单字符，96px 太稀）；'slot' 部位名专用（三个字，40px 会竖排）；
   * 'elem' 元素专用（图标+短名要宽一点、且 auto-fit 把整排填满）；不传则用默认 96px（权重长文字） */
  const addGroup = (key, titleKey, items, variant) => {
    const g = el('div', 'rf-fgroup')
    g.append(el('div', 'rf-fgroup-title', T(titleKey)))
    const box = el('div', variant ? `rf-fchips rf-fchips-${variant}` : 'rf-fchips')
    for (const it of items) box.append(chip(key, it, draft, () => paint()))
    g.append(box)
    body.append(g)
    groups.push({ key })
  }

  /* 顺序：稀有度 → 元素 → 圣遗物套装 → 散件位置 → 评价等级 → 评价权重。
     散件位置紧挨套装：两组都在说「身上穿了什么」，挨着找起来顺手。
     稀有度 / 套装 / 散件位置 / 等级内容都短（4★/图标/部位名/单字符），紧凑列一行排得下；
     元素图标+短名要宽一点，用 'elem' 变体 auto-fit 铺满整排。 */
  addGroup('star', 'filterRarity', stars.map(s => ({ value: s, label: s + '★' })), 'tight')
  addGroup('elem', 'filterElem', elems.map(e => elemOption(view, e)), 'elem')
  addGroup('set', 'filterSet', sets.map(s => setOption(s)), 'tight')
  addGroup('scatterPos', 'filterScatterPos', scatterPos.map(pos => scatterPosOption(view, pos)), 'slot')
  addGroup('rank', 'filterRank', ranks.map(r => ({ value: r, label: r })), 'tight')
  /* 权重那四个选项是固定的 taxonomy，不按名单裁剪 —— 点出空结果也是有效信息
     （「我这号里没人吃防御」），裁剪掉反而看不出来 */
  addGroup('weight', 'filterWeight', state.weightOptions.map(o => ({ value: o.key, label: o.label })))

  paint = () => {
    let n = 0
    const boxes = [...body.querySelectorAll('.rf-fchips')]
    for (let i = 0; i < boxes.length; i++) {
      const cur = draft[groups[i].key]
      n += cur.length
      for (const c of boxes[i].children) c.classList.toggle('active', cur.includes(c.dataset.val))
    }
    dlg.count.textContent = n ? T('filterPicked', { n }) : ''
    /* 清空钮：没得清就藏起来（visibility，不改布局），弹窗里不留一颗点了没反应的钮 */
    dlg.clear.style.visibility = n ? 'visible' : 'hidden'
  }

  paint()
}

/*
 * 漏斗筛选：一颗按钮，点了开弹窗。
 * 按钮平时只画漏斗；有选中时右上角挂数字角标（不写「已选 N 项」文字 ——
 * 按钮就那么宽，写上就把漏斗挤变形了，角标只报个数）。
 */
function filterPanel (view) {
  const dd = el('div', 'rf-filter')
  const btn = el('button', 'rf-dd-btn rf-funnel-btn')
  btn.type = 'button'
  const badge = el('span', 'rf-funnel-badge')
  btn.append(funnelIcon(), badge)

  const paintBadge = () => {
    const n = state.filter.elem.length + state.filter.rank.length + state.filter.weight.length + state.filter.set.length + state.filter.star.length + state.filter.scatterPos.length
    badge.textContent = n ? String(n) : ''
    badge.classList.toggle('on', n > 0)
    btn.classList.toggle('active', n > 0)
  }

  btn.addEventListener('click', () => {
    closeMenus()
    /* 已经开着就当「再点一次 = 收起（丢弃草稿）」，不然按钮看着没反应 */
    if (document.querySelector('.rf-mask')) { closeModal(); return }
    filterModal(view, paintBadge)
  })

  paintBadge()
  dd.append(btn)
  return dd
}

/*
 * 视图切换：一颗按钮，**点一下换下一个视图**（武器 → 圣遗物 → 回到武器）。
 *
 * 不做左右分段的 segmented：那种壳子一眼看过去只有「两半」，天生暗示只有两种状态，
 * 加第三个视图就得重排版式。循环按钮只显示「当前是哪个」，点一下走下一个，
 * 视图再多也是同一颗按钮 —— 文案永远是当前的那个，不用给未选中的状态留位置。
 *
 * 它**不用**循环箭头之类的记号，改用**不一样的框**：
 * 实心金底 + 全圆角胶囊，和右边两颗「深色玻璃 + 方角」的按钮一眼分得开 ——
 * 右边两颗是「点开弹窗去选」，这一颗是「点一下就换状态」，本来就不是一类东西。
 *
 * 标签存 i18n **键**而不是 `T()` 的结果：模块加载时 state.ui 还是空的，
 * 顶层调 T() 会把裸键名永久存进按钮里。渲染时现调（见 MEMORY ⑦）。
 */
const VIEWS = [
  { key: 'weapon', labelKey: 'viewWeapon' },
  { key: 'artis', labelKey: 'viewArtis' }
]

function viewSwitch () {
  const btn = el('button', 'rf-switch-btn')
  btn.type = 'button'
  const label = el('span', 'rf-switch-text', T(VIEWS[0].labelKey))
  btn.append(label)

  const paint = () => {
    const i = Math.max(0, VIEWS.findIndex(v => v.key === state.rosterMode))
    label.textContent = T(VIEWS[i].labelKey)
    btn.dataset.mode = VIEWS[i].key
  }

  btn.addEventListener('click', () => {
    const i = Math.max(0, VIEWS.findIndex(v => v.key === state.rosterMode))
    state.rosterMode = VIEWS[(i + 1) % VIEWS.length].key
    paint()
    /* 只换卡片下半块（武器块 ↔ 圣遗物套装块），上半块（含立绘）原样保留，不重载整页卡片图。
       筛选/排序才走 refreshRosterGrid（名单或顺序真变了，必须全量重建）。 */
    swapRosterFoot()
  })

  paint()
  return btn
}

/* 删除模式入口：一只线框垃圾桶就够，说明放 aria-label（全站不写 title）。
   开和关都走 reg.toggleManage —— 卡片上的 × 和下面那条由 roster.js 一起重画。 */
function manageBtn () {
  const btn = el('button', 'rf-manage-btn')
  btn.type = 'button'
  btn.append(trashIcon())
  btn.setAttribute('aria-label', T('deleteScores'))
  btn.classList.toggle('on', state.manage)
  btn.addEventListener('click', () => {
    btn.classList.toggle('on', !!reg.toggleManage?.())
  })
  return btn
}

function renderFilterBar (view) {
  /* 换 UID / 重画首页时把可能还开着的弹窗收掉 —— 它的候选是按上一份名单算的，留着就是脏的 */
  closeModal()
  const bar = el('div', 'roster-filter')

  /* 顺序 = 两颗状态钮（左）｜排序 + 筛选（右，两颗挨在一起）。
     左边两颗是「状态」（当前看什么、当前按哪把尺子评），右边两颗是「操作」（弹窗去选），按性质分边站。
     评分口径那颗紧挨着「武器 / 圣遗物」：两者都是点一下就换状态的状态钮。
     YSIN 总开关关掉时只剩一颗 —— 只有喵喵一套评分，没必要留个切不动的按钮。 */
  bar.append(viewSwitch())
  if (state.ysinEnabled) bar.append(scoreSwitch())
  bar.append(sortPanel())
  bar.append(filterPanel(view))
  bar.append(manageBtn())

  return bar
}

reg.renderFilterBar = renderFilterBar
