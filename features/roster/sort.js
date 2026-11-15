/*
 * 首页排序：一个**弹窗**里选至多 3 个字段，按优先级从上到下排，各自设升降序；点「确定」才生效。
 * 排序字段只存 i18n 键、不存渲染好的文案 —— 模块加载时 state.ui 还是空，
 * 那时调 T() 会回退成裸键（之前就因此显示成「排序-sortScore」）。文案在渲染时现取。
 *
 * 按钮文案必须**自己说清当前排成什么样**（用户 2026-10-14）：
 *   单条件 → 「排序：评价等级 ▼」（字段 + 方向一个都不能少，否则看不出是升还是降）
 *   多条件 → 「排序：条件排序」（三条名字全铺上去按钮放不下，只报性质）
 * 方向只出现在**末尾那一个实心三角**上（降序 ▼ / 升序 ▲），文案里不再另写 ↑↓ ——
 * 同一个按钮上摆两个朝下的符号是重复（用户 2026-10-18 明确要求「只要一个实心箭头」）。
 * 弹窗里勾的是草稿，确定才写回 —— 和筛选同一个规矩，不然每点一下箭头整页闪一次。
 */

import { state, T, el, refreshRosterGrid } from '../../core.js'
import { closeMenus, openDialog } from '../dialog.js'
import { ysinScoreOf, ensureScores, scoresReady } from './score.js'

/* 排序字段：顺序固定，但谁能进排序链、排第几由用户点。只存 i18n 键。
   后两个是 YSIN 那把尺子（词条分 / 数据分）—— 分数是按需拉的，选了再去要（见 onOk）。 */
const SORT_FIELDS = [
  { key: 'level', labelKey: 'sortLevel' },
  { key: 'mark', labelKey: 'sortScore' },
  { key: 'time', labelKey: 'sortTime' },
  { key: 'ysinSub', labelKey: 'sortYsinSub' },
  { key: 'ysinGear', labelKey: 'sortYsinGear' }
]
/* 这两个字段的排序值来自 YSIN 分数，别的字段不是 */
const isYsinField = (key) => key === 'ysinSub' || key === 'ysinGear'
/* YSIN 总开关关掉时，这两个字段从排序面板里撤掉；链里万一残留了（后端开关中途变了），
   也不让它参与排序 —— 那两条接口已经不在，分数根本拿不到。 */
const ysinOn = () => state.ysinEnabled
const activeFields = () => ysinOn() ? SORT_FIELDS : SORT_FIELDS.filter(f => !isYsinField(f.key))
const activeSort = () => ysinOn() ? state.sort : state.sort.filter(s => !isYsinField(s.key))
/* 当前排序链里有没有 YSIN 分数 —— 有的话，分数没到位前排出来的顺序是错的 */
const hasYsinSort = () => activeSort().some(s => isYsinField(s.key))
const sortFieldLabel = (key) => {
  const f = SORT_FIELDS.find(x => x.key === key)
  return f ? T(f.labelKey) : key
}

/* 排序按钮 + 弹窗。按钮只报「当前排成什么样」，具体编辑在弹窗里做。
   箭头只在**单条件**时出现，它表示那一个条件的方向（降序 ▼ / 升序 ▲）。
   条件排序（多条）和没排序时都不画箭头 —— 多条件没有统一方向，画个 ▼ 是假的（用户 2026-10-18）。
   弹窗里切方向用的也是同一套 ▲/▼ —— 全站排序只有这一种三角，别的地方别再写 ▴▾ 或 ↑↓。 */
function sortPanel () {
  const wrap = el('div', 'rf-sort')
  const btn = el('button', 'rf-dd-btn')
  btn.type = 'button'
  const text = el('span', 'rf-dd-text')
  const caret = el('span', 'rf-caret')
  btn.append(text, caret)

  const paintBtn = () => {
    const chain = activeSort()
    const n = chain.length
    if (!n) text.textContent = T('sortBy')
    else if (n === 1) text.textContent = `${T('sortBy')}：${sortFieldLabel(chain[0].key)}`
    else text.textContent = `${T('sortBy')}：${T('sortMulti')}`
    /* 单条件才有方向可报；多条件/没排序留空，别画一个不成立的 ▼ */
    caret.textContent = n === 1 ? (chain[0].dir === 'asc' ? '▲' : '▼') : ''
    btn.classList.toggle('active', n > 0)
  }

  btn.addEventListener('click', () => {
    closeMenus()
    openSortDialog(paintBtn)
  })

  paintBtn()
  wrap.append(btn)
  return wrap
}

/* 排序弹窗：草稿 = state.sort 的一份拷贝，确定才写回 */
function openSortDialog (paintBtn) {
  const draft = activeSort().map(s => ({ ...s }))
  const dlg = openDialog({
    title: T('sortBy'),
    onOk: () => {
      state.sort = draft
      paintBtn()
      refreshRosterGrid()
      /* 选了 YSIN 分数排序，而这份数据还没拉过：先去要一份，回来再排一次。
         没这一步的话，所有角色都没有分，排序等于没排（看着像随机序）。 */
      if (ysinOn() && draft.some(s => isYsinField(s.key)) && !scoresReady()) {
        void ensureScores().then(() => refreshRosterGrid())
      }
    },
    onClear: () => { draft.length = 0; paintBody() }
  })
  const body = dlg.body

  const paintBody = () => {
    body.innerHTML = ''
    const inChain = new Set(draft.map(s => s.key))
    /* 已选项按链顺序排前，未选项跟后 —— 用户一眼看出当前优先级 */
    const order = [...draft.map(s => s.key), ...activeFields().map(f => f.key).filter(k => !inChain.has(k))]
    for (const key of order) {
      const row = el('div', 'rf-sort-row')
      const pos = draft.findIndex(s => s.key === key)
      if (pos < 0) {
        const name = el('span', 'rf-sort-name', sortFieldLabel(key))
        const add = el('button', 'rf-sort-mini rf-sort-add')
        add.type = 'button'; add.textContent = '+'
        add.disabled = draft.length >= 3
        add.addEventListener('click', () => {
          if (draft.length < 3) draft.push({ key, dir: 'desc' })
          paintBody()
        })
        row.append(name, add)
      } else {
        const cond = draft[pos]
        const badge = el('span', 'rf-sort-pos', String(pos + 1))
        const name = el('span', 'rf-sort-name', sortFieldLabel(key))
        const dir = el('button', 'rf-sort-mini')
        dir.type = 'button'
        dir.textContent = cond.dir === 'asc' ? '▲' : '▼'
        dir.addEventListener('click', () => {
          cond.dir = cond.dir === 'asc' ? 'desc' : 'asc'
          paintBody()
        })
        const up = el('button', 'rf-sort-mini')
        up.type = 'button'; up.textContent = '↑'; up.disabled = pos === 0
        up.addEventListener('click', () => {
          if (pos > 0) { [draft[pos - 1], draft[pos]] = [draft[pos], draft[pos - 1]]; paintBody() }
        })
        const down = el('button', 'rf-sort-mini')
        down.type = 'button'; down.textContent = '↓'; down.disabled = pos === draft.length - 1
        down.addEventListener('click', () => {
          if (pos < draft.length - 1) { [draft[pos + 1], draft[pos]] = [draft[pos], draft[pos + 1]]; paintBody() }
        })
        const rm = el('button', 'rf-sort-mini')
        rm.type = 'button'; rm.textContent = '×'
        rm.addEventListener('click', () => { draft.splice(pos, 1); paintBody() })
        row.append(badge, name, dir, up, down, rm)
      }
      body.append(row)
    }
    body.append(el('div', 'rf-sort-hint', T('sortHint')))
    dlg.count.textContent = draft.length ? T('filterPicked', { n: draft.length }) : ''
  }

  paintBody()
}

/* 排序链比较：依次按第 1、2、3 个条件比，遇到不等的就定胜负；全相等才并列。
   取值：时间取格式化串做字典序（YYYY-MM-DD HH:MM:SS 同序于时间先后），数字取原始值。 */
function sortAvatars (list) {
  const val = (a, key) => {
    if (key === 'level') return a.level ?? 0
    if (key === 'mark') return a.score?.markValue ?? 0
    if (key === 'time') return a.fetchedAt || ''
    /* YSIN 那两个分数：没有适用流派的角色是「没有分」，不是「零分」 —— 用 null 区分 */
    if (key === 'ysinSub') return ysinScoreOf(a.avatarId)?.subScore ?? null
    if (key === 'ysinGear') return ysinScoreOf(a.avatarId)?.gearScore ?? null
    return 0
  }
  return [...list].sort((a, b) => {
    for (const { key, dir } of activeSort()) {
      const va = val(a, key), vb = val(b, key)
      /* 「没有分」的角色一律排最后 —— 升序降序都一样，不能当 0 混进去。
         两边都没有分时不算这一条，继续比下一条。 */
      if (va === null || vb === null) {
        if (va === null && vb === null) continue
        return va === null ? 1 : -1
      }
      const d = dir === 'asc' ? 1 : -1
      if (va < vb) return -d
      if (va > vb) return d
    }
    return 0
  })
}

export { sortAvatars, sortPanel, hasYsinSort }
