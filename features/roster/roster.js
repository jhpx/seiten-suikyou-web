/*
 * 首页：账号头 + 角色网格 + 卡片，实际上就是整个首屏。
 * 名字里的 roster 是「花名册 / 阵容」：游戏里说 my roster，就是「我账号里这堆角色」。
 * 三个视图按粒度分：roster（全体名单）→ detail（单人明细）→ sim（模拟推演）。
 * 名字比内容窄了点：筛选、排序、刷取建议面板也都长在这个模块里。
 * 渲染器在加载时注册进 core.reg（renderRoster / renderRosterGrid），由编排函数统一调用。
 *
 * ⚠️ state.rosterMode 跟名单无关，它管的是卡片下半块显示武器还是圣遗物套装；
 *    state.scoreMode 管的是画像区两个角显示哪套评分（喵喵 / YSIN），两件事互不相干。
 */

import { $, state, T, el, setBg, rankOf, weaponFallback, imgError, trashIcon, openDetail, reg, refreshRosterGrid, api, uidApiUrl, applyView, banner } from '../../core.js'
import { openDialog } from '../dialog.js'
import { sortAvatars, hasYsinSort } from './sort.js'
import { filteredAvatars } from './filter-options.js'
import { ysinScoreOf, ensureScores, scoresReady } from './score.js'

/* 卡片元素 ↔ avatar 的映射：切「武器/圣遗物」视图时靠它把每张卡的下半块就地换掉，
   不用重建整张卡，上半块（含立绘 <img>）原样保留，浏览器不重新请求/解码。 */
const cardAvatar = new WeakMap()

function renderAccountHeader (acct) {
  const box = el('div', 'acct-header')
  if (!acct) return box

  /* 左边一列放「昵称 / 签名」，右边同一行放等级框和导出入口。
     签名只占昵称下面那一行，不会把等级框顶到第三行；
     等级框不参与伸缩，签名再长也不会把它们压扁。 */
  const info = el('div', 'acct-info')
  info.append(el('div', 'acct-nick', acct.nickname || `UID ${acct.uid}`))
  if (acct.signature) info.append(el('div', 'acct-sig', acct.signature))
  box.append(info)

  const meta = el('div', 'acct-meta')
  for (const [label, value] of [[T('level'), acct.level], [T('worldLevel'), acct.worldLevel], ['UID', acct.uid]]) {
    const d = el('div')
    d.append(el('b', '', value ?? '—'))
    d.append(el('span', '', label))
    meta.append(d)
  }
  box.append(meta)

  /* 「导出报告」入口：把当前账号排成一张报告单，点一下直接出图下载。
     按钮文案就是报告单的标题（reportTitle）—— 同一个东西不必在文案表里写两遍。
     放在账号信息后面 —— 它是「拿这份数据去做点事」，紧跟在数据来源旁边最顺。
     走 reg 拿入口函数，和 advice / 模拟页一样，页面之间不直接 import。 */
  const entry = el('button', 'btn acct-report-btn', T('reportTitle'))
  entry.type = 'button'
  entry.addEventListener('click', () => reg.exportReport?.())
  box.append(entry)

  return box
}

/*
 * 首页的一张角色卡 —— 照原魔工具箱「角色展柜」中间那块做的。
 *
 * 它跟明细页是两种东西：明细页是 miao 那张**出图**，要 1:1；首页是**列表**，
 * 只借它的视觉语言（星级底色 / 半透明分数带 / 白色等级条 / 元素图标），
 * 所以这里不照抄 miao 的任何 CSS。
 *
 * 一条铁律：**不显示角色名**（名字只在 hover 提示和明细页里出现）。既然版面上一个名字都没有，
 * 提示就是唯一的「认人」入口，得**分两块挂**：画像区报角色那四项，武器块报武器那三项 ——
 * 整卡挂一个提示的话，鼠标停在武器上却报角色等级，答非所问。
 *
 * 卡片两段：ⓐ 画像区（四个角：元素图标 / 等级 / 评分 / 评级）ⓑ 武器块（白底）。
 * 分数贴在画像区里，不另起一条通栏黑带（上下叠会把卡片切成四段，太重），
 * 但它自己那块半透明黑底不能省 —— 星级橙底/紫底上奶白字不垫底看不清（见 style.css 的 .cc-score）。
 */
/*
 * 两种视图共用的画像区：星级底图 / 立绘 / 元素图标 / 等级 / 分数 / 评级，六层按这个顺序叠。
 * 阶段 B 把这段从两种卡里抽成 renderCardTop 共用；现在整张卡 = 上半块(renderCardTop) + 下半块(buildFoot)，
 * 下半块按 state.rosterMode 在「武器块 / 圣遗物套装块」间切换，切视图时 swapRosterFoot 只换这一小块。
 */
function renderCardTop (av) {
  const bg = setBg(el('div', 'cc-bg'), av.rarityBg)

  const face = el('img', 'cc-face')
  face.src = av.imgs?.face || av.splash
  face.alt = ''
  face.loading = 'lazy'
  face.onerror = () => imgError(face)

  const elem = el('img', 'cc-elem')
  elem.src = av.elemIcon
  elem.alt = av.elemText || ''
  elem.onerror = () => imgError(elem)

  const lv = el('div', 'cc-lv', `Lv.${av.level ?? '?'}`)
  /* 评分区的两个角：内容由 paintScores 按当前口径填（喵喵评分 or YSIN 评分） */
  const score = el('div', 'cc-score')
  const badge = el('span', 'cc-rank')

  const top = el('div', 'cc-top')
  top.append(bg, face, elem, lv, score, badge)
  /* 删除模式下右上角让给角标，等级胶囊收起来，别叠在一起。
     角标本身挂到卡片上（见 renderDeleteMark）：它得留在虚化的子树外面。 */
  if (state.manage) top.classList.add('cc-can-del')
  return top
}

/* 删除模式的角标：能选的是空圈，选中后圈里出 ×（标记由 CSS 按 .picked 挂）；
   不能选的是锁，卡片不动。
   挂在 .char-card 上而不是画像区里 —— 选中时画像区要整体虚化，
   角标在子树外才不会跟着一起淡，否则红圈里的 × 也糊没了。 */
function renderDeleteMark (av) {
  if (av.deletable) return el('span', 'cc-del')
  const lock = el('span', 'cc-lock')
  lock.append(lockIcon())
  return lock
}

/* 锁图标：删除模式下挂在「不能删」的卡片右上角，和能删那批的白 × 同一个位置、
   成对出现 —— 一眼分得清「这张能选」和「这张锁着」。
   线框锁（开口锁环 + 圆角锁体 + 钥匙孔）。锁体画宽、描边加粗：卡片上实际只有
   十几像素，细线加窄锁体会糊成一根竖条。 */
function lockIcon () {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', 'M5.2 7.2V5.4a2.8 2.8 0 0 1 5.6 0v1.8M4 7.2h8a1.2 1.2 0 0 1 1.2 1.2v4.4a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2V8.4A1.2 1.2 0 0 1 4 7.2zM8 9.4v2')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.7')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

/*
 * 评分区的两个角 —— 两种口径各画各的（见 features/roster/score.js 的口径切换）。
 *   喵喵：左下评分数字、右下评级字母；
 *   YSIN：左下词条分、右下数据分（只放数，不写标签）。
 *
 * 两种口径用的是**同一对节点**，切换只改文字与类名 —— 不重建卡片，立绘不会重新请求/解码。
 * 数字一律留到最外层才格式化（跟全站口径一致：计算链路不提前舍入）。
 */
function paintScores (card, av) {
  const left = card.querySelector('.cc-score')
  const right = card.querySelector('.cc-rank')
  if (!left || !right) return

  /* 口径是 YSIN、且总开关开着才画 YSIN 的那两个角 */
  if (state.ysinEnabled && state.scoreMode === 'ysin') {
    const s = ysinScoreOf(av.avatarId)
    /* 三种状态别混：还没拉到（undefined）画省略号，没有适用流派（null）画破折号 */
    const num = (v) => s === undefined ? '…' : (v == null ? '—' : Number(v).toFixed(1))
    left.className = 'cc-score cc-ysin'
    /* YSIN 没有评级 —— 档位色（mark-*）跟着 miao 的评级走，这里得摘掉 */
    right.className = 'cc-rank cc-ysin'
    left.textContent = num(s?.subScore)
    right.textContent = num(s?.gearScore)
    return
  }

  const rank = rankOf(av.score.markClass)
  left.className = 'cc-score'
  right.className = 'cc-rank mark-' + rank
  left.textContent = av.score.mark
  right.textContent = rank
}

/* 重画所有卡片的评分区（切口径、YSIN 分数到位后调用）。
   只改两个角 —— 立绘、武器块 / 套装块都不动，所以切换不卡。 */
function paintRosterScores () {
  const grid = document.querySelector('#view-roster .char-grid')
  if (!grid) return
  for (const card of grid.querySelectorAll('.char-card')) {
    const av = cardAvatar.get(card)
    if (av) paintScores(card, av)
  }
}

/*
 * 卡片下半块：武器块（weapon 视图）或圣遗物套装块（artis 视图）。
 *
 * 两种视图**只差这一块**——上半块（renderCardTop：星级底图 / 立绘 / 元素 / 等级 / 评分 / 评级）
 * 完全一样。所以切视图时只换这块（见 swapRosterFoot），上半块（含立绘 <img>）原样保留、不重建，
 * 浏览器就不会重新请求/解码，切换就不卡了。脚注块统一挂 .cc-foot 类，方便精准替换。 */
function buildFoot (av) {
  if (state.rosterMode === 'artis') {
    /* 只认激活的套装（2 件起）：单件不激活套装效果，列出来只是噪音。
       接口给的是全量件数（含 count:1），过滤放在显示层，筛选项那边同一个口径。
       最多两行：4件 或 2+2；一个都没带时出「无圣遗物」占位，整排高度才整齐。 */
    const sets = (av.sets || []).filter(s => s.count >= 2).sort((a, b) => b.count - a.count)
    const sp = el('div', 'cc-sets cc-foot')
    if (!sets.length) {
      sp.append(el('div', 'cc-sets-empty', T('noArtis')))
    } else {
      const box = el('div', 'cc-sets-list')
      for (const s of sets) {
        const row = el('div', 'cc-set-row')
        /* 图标是这一行的第一个格子：同一行垂直居中 → 天然和这行字对齐 */
        row.append(setIcon(s.icon), el('span', '', s.name), el('b', 'cc-set-n', `×${s.count}`))
        box.append(row)
      }
      sp.append(box)
    }
    return sp
  }

  /* 武器块：白底。没武器（或 miao 不认识这把）也要出这一块，整排高度才整齐。
     左边图标一整栏、右边名字 + 等级·精炼两行 —— 短名字也不会在底部空出一块。
     等级 · 精炼跟在名字下面，中间那个「·」由 CSS 补。 */
  const wName = av.weapon?.name || weaponFallback(av.weapon)
  const wText = el('div', 'cc-wtext')
  wText.append(el('strong', '', wName))
  const meta = el('div', 'cc-wmeta')
  if (av.weapon?.level) meta.append(el('b', '', `Lv.${av.weapon.level}`))
  if (av.weapon?.affix) meta.append(el('b', 'refine', `${T('refine')}${av.weapon.affix}`))
  wText.append(meta)
  const wp = el('div', 'cc-weapon cc-foot')
  wp.append(setBg(el('div', 'cc-wicon'), av.weapon?.thumb), wText)
  return wp
}

/*
 * 一张角色卡 = 上半块（画像，两种视图共用）+ 下半块（buildFoot，随视图切换）。
 * 卡片元素 ↔ avatar 记进 cardAvatar（见文件头），切视图时靠它把下半块就地换掉，不用重建整张卡。 */
function renderCard (av) {
  /* 筛选 / 排序会重建网格，选中态得从 state 里带回来，不能只存在 DOM 的 class 上 */
  const card = el('div', 'char-card' + (state.deletePicked.has(av.avatarId) ? ' picked' : ''))
  card.append(renderCardTop(av), buildFoot(av))
  /* 角标放在两块之后 append，压在最上层 */
  if (state.manage) card.append(renderDeleteMark(av))
  /* 评分区的内容按当前口径填（喵喵评分 / YSIN 评分） */
  paintScores(card, av)
  /* 删除模式下整张卡就是选中区：点哪儿都只切换选中，明细页不打开。
     只有 7 天前的角色能选，新鲜的点了没反应 —— 选了后端也删不掉。 */
  if (state.manage) {
    if (av.deletable) {
      card.classList.add('del-ok')
      card.setAttribute('aria-label', T('deleteScores'))
      card.addEventListener('click', () => {
        const id = av.avatarId
        if (state.deletePicked.has(id)) state.deletePicked.delete(id)
        else state.deletePicked.add(id)
        card.classList.toggle('picked', state.deletePicked.has(id))
        syncDeleteBar()
      })
    } else {
      card.classList.add('del-lock')
    }
  } else {
    card.addEventListener('click', () => openDetail(av.avatarId))
  }
  cardAvatar.set(card, av)
  return card
}

/*
 * 套装图标：一套一个图标放在它自己那行最左边（图标 + 名字 + 件数同一行），两套就是两行、
 * 每行各一个图标，所以「第几个图标 = 第几行字」由结构保证，不靠算偏移。
 * 用花（1 号位）当代表图：每套都出全五件、部位图不缺，且花（和羽）造型差别最大，
 * 沙/杯/冠缩到 17cqw 分不出来。图是 tools/gen_thumbs.py 预处理过的（裁透明边、缩 96px）。 */
function setIcon (src) {
  const slot = el('div', 'ci-slot')
  const i = el('img')
  i.src = src || ''
  i.alt = ''
  i.onerror = () => imgError(i)
  slot.append(i)
  return slot
}

/* ───────────────────────── 删除 7 天前的评分数据 ─────────────────────────
 * × 管「哪些能删、删几个」，垃圾桶管「执行删除」：筛选条那只进管理模式，
 * 底部红色那只带 × 个数、点它开确认，确认框里的红色垃圾桶才是最后一步。
 * 整张卡点一下就选中 / 取消，选中的攒在 state.deletePicked。
 * 按钮上不写文字，完整说明压在确认框标题和 aria-label 里。 */

function syncDeleteBar () {
  const bar = document.querySelector('#view-roster .del-bar')
  if (bar) bar.hidden = !state.manage
  const go = document.querySelector('#view-roster .del-go')
  if (go) {
    /* 图标是按钮的常驻部分，只改数字那一段，别把整块 textContent 覆盖了 */
    const n = go.querySelector('.del-go-n')
    if (n) n.textContent = `× ${state.deletePicked.size}`
    go.disabled = state.deletePicked.size === 0
  }
}

/* 确认框里的待删头像：认人比认数字快，一眼看得出选的是不是自己想删的那几个。
   顺序沿用名单顺序（后端给的），不按点击顺序 —— 换个筛选再回来也不会乱。
   已选的可能不在当前筛选里，所以从整份名单找，不用 filteredAvatars。
   只用 face 这张方图：splash 是竖版立绘，裁成小方图只剩一截，认不出是谁。
   没有 face 的角色直接跳过，不占位（图挂了由 imgError 收掉）。 */
function deletePickedFaces () {
  const byId = new Map((state.view?.avatars || []).map(av => [av.avatarId, av]))
  const wrap = el('div', 'del-faces')
  for (const av of byId.values()) {
    if (!state.deletePicked.has(av.avatarId)) continue
    const src = av.imgs?.face
    if (!src) continue
    const pic = el('img', 'del-face')
    pic.src = src
    pic.alt = ''
    pic.onerror = () => imgError(pic)
    wrap.append(pic)
  }
  return wrap
}

function renderDeleteBar () {
  const bar = el('div', 'del-bar')
  const go = el('button', 'del-go')
  go.type = 'button'
  go.append(trashIcon(), el('span', 'del-go-n', '× 0'))
  go.setAttribute('aria-label', T('deleteScores'))
  go.addEventListener('click', () => {
    const n = state.deletePicked.size
    if (!n) return
    const d = openDialog({
      title: T('deleteScores'),
      danger: true,
      onOk: () => { void runDelete() }
    })
    /* 框里只有头像：几个、谁，看一眼就够，不再另写数字 */
    const faces = deletePickedFaces()
    d.body.append(faces)
    /* 兜底：选中的角色全都缺 face（极少数没美术资源的）时留个数字，不然是一块空白 */
    if (!faces.childElementCount) d.body.append(el('div', 'del-confirm-n', `× ${n}`))
    /* 弹窗壳默认写「确定 / 取消」两个字，删除框换成图标：红色垃圾桶 = 删，× = 取消。
       说明压进 aria-label，按钮上一个可见字都不留。 */
    d.ok.textContent = ''
    d.ok.append(trashIcon())
    d.ok.setAttribute('aria-label', T('deleteScores'))
    d.cancel.textContent = '×'
    d.cancel.setAttribute('aria-label', T('filterCancel'))
    d.cancel.classList.add('del-cancel')
  })
  bar.append(go)
  return bar
}

async function runDelete () {
  const ids = [...state.deletePicked]
  if (!ids.length || !state.uid) return
  try {
    const result = await api(`accounts/${state.uid}/characters/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatarIds: ids })
    })
    state.manage = false
    state.deletePicked.clear()
    /* 重新拉一份整包：删完后建议面板、可删标记都得跟着变，不能只在本地抠掉几张卡 */
    applyView(await api(uidApiUrl(state.uid)))
    /* 后端会再筛一遍，点了没删成的用「× 成功数 / 总数」报一下，不另写解释文案 */
    if (result.skipped?.length) banner(`× ${result.deleted.length} / ${ids.length}`, 'err')
  } catch (e) {
    banner(e.message, 'err')
  }
}

function renderRoster () {
  const view = state.view
  const box = $('view-roster')
  box.innerHTML = ''

  box.append(renderAccountHeader(view?.account))

  /* 页脚只报「数据时间」。写在这里（早退之前）：没角色可评时卡片不画，
     但时间得跟着当前这份数据走，不能停在上一个 UID 的时刻上。
     这里报的是 **UID 级**时间（= 上次抓 enka 的时刻，view.fetchedAt 来自 fetch_log）；
     某个角色自己的时间在明细页看（av.fetchedAt）。两个粒度不许混 —— 展柜分批攒，
     用 UID 级时间去说单个角色有多新，会把 10 月 6 号的老数据说成刚抓的。 */
  $('footmeta').textContent = `${T('scoredAt')} ${view?.fetchedAt || '—'}`

  /* 没有视图可分两种情况：
     ① 从没查过任何账号 —— 给一句引导就够；
     ② 刚查过但库里没有这个 uid —— 别再说「还没有查询任何账号」（明明刚查过），
        告诉用户点「刷新」抓一份。 */
  if (!view) {
    const ph = el('div', 'placeholder')
    if (state.missingUid) {
      ph.append(el('p', '', T('noData')), el('p', 'dim', T('noDataHint')))
    } else {
      ph.append(el('p', '', T('noUid')), el('p', 'dim', T('noUidHint')))
    }
    box.append(ph)
    return
  }
  if (!view.avatars.length) {
    const ph = el('div', 'placeholder')
    ph.append(el('p', '', T('noScorable')), el('p', 'dim', T('noScorableHint')))
    box.append(ph)
    return
  }

  box.append(reg.renderFilterBar?.(view))
  box.append(renderDeleteBar())
  const slot = el('div', 'rf-grid')
  box.append(slot)
  renderRosterGrid(slot)
  syncDeleteBar()

  /* YSIN 分数什么时候要拉：显示口径是 YSIN 时要，按 YSIN 分数排序时也要 ——
     同一份数据有缓存，两种情况都只要一份（见 score.js 的 ensureScores）。 */
  if (state.ysinEnabled && (state.scoreMode === 'ysin' || hasYsinSort())) {
    const wasReady = scoresReady()
    void ensureScores().then(() => {
      /* 分数到位前排出来的顺序是错的（人人算「没有分」）—— 拿到数再排一次 */
      if (!wasReady && hasYsinSort()) refreshRosterGrid()
    })
  }

  /* 刷圣遗物建议放在角色列表**后面**：它是「翻完人再看」的整号结论，
     放上面会把首屏的角色挤走；而筛选/排序是「找人」的操作，得紧贴网格。 */
  const advice = reg.renderAdvice?.()
  if (advice) box.append(advice)
}

function renderRosterGrid (slot) {
  slot.innerHTML = ''
  const list = filteredAvatars(state.view)
  if (!list.length) {
    slot.append(el('div', 'placeholder', T('noMatch')))
    return
  }
  const sorted = sortAvatars(list)
  const grid = el('div', 'char-grid')
  /* 两种视图只差卡片下半块：武器（默认）/ 圣遗物套装。
     画像区、网格、筛选、排序全共用 —— 视图切换不重置任何筛选条件。 */
  for (const av of sorted) grid.append(renderCard(av))
  slot.append(grid)

  /* 限高 + 滚动机理由 fitRosterGrid 统一处理（切视图后下半块高度会变，也得重算一次）。 */
  fitRosterGrid(slot)
}

/* 量出第一张卡高，给 .rf-grid 设「限 4 行」的 max-height（见 char-card.css 的 .rf-grid）。
   卡片高度是 cqw 自适应的，纯 CSS 写不出精确的 4 行高，这里 JS 量；offsetHeight 是未缩放布局高，
   坐标系与 max-height 一致，不用除以 fitShell 的倍率。 */
function fitRosterGrid (slot) {
  const grid = slot.querySelector('.char-grid')
  const first = grid?.querySelector('.char-card')
  if (!first) return
  const cardH = first.offsetHeight
  /* 首页隐藏时量出来是 0，别拿它写限高（只剩三道 gap = 30px，角色区会被压成一条）；
     留着上一次的值，等首页重新显示时由 showView 再量一次 */
  if (!cardH) return
  const gap = parseFloat(getComputedStyle(grid).rowGap) || 10
  slot.style.maxHeight = (4 * cardH + 3 * gap) + 'px'
}

/* 切「武器 / 圣遗物」视图：avatar 名单和排序都没变，只有卡片下半块不同，
   所以只把每张卡的下半块（.cc-foot）就地替换掉，上半块（含立绘 <img>）原样保留 ——
   立绘不重建，浏览器就不会重新请求/解码，切换就不卡了。上半块不动也意味着整张卡的
   click 监听不动。下半块高度可能变（武器块 vs 套装块 min-height 不同），换完顺手重算一下限高。 */
function swapRosterFoot () {
  const slot = document.querySelector('#view-roster .rf-grid')
  if (!slot) return
  const grid = slot.querySelector('.char-grid')
  if (!grid) return
  for (const card of grid.querySelectorAll('.char-card')) {
    const av = cardAvatar.get(card)
    if (!av) continue
    card.querySelector('.cc-foot')?.remove()
    card.append(buildFoot(av))
  }
  fitRosterGrid(slot)
}

/* 管理模式的总开关：状态、卡片上的 ×、下面那条一起换，筛选条那颗按钮只管高亮 */
reg.toggleManage = () => {
  state.manage = !state.manage
  state.deletePicked.clear()
  refreshRosterGrid()
  syncDeleteBar()
  return state.manage
}

reg.renderRoster = renderRoster
reg.renderRosterGrid = renderRosterGrid
reg.swapRosterFoot = swapRosterFoot
reg.fitRosterGrid = fitRosterGrid
reg.paintRosterScores = paintRosterScores
