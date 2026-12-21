const dateUtil = require('./date.js')

const CARE_PRESETS = [
  { name: '乳果糖', defaultDosage: '5ml', dosageChips: ['2.5ml', '3ml', '5ml', '7.5ml', '10ml'], hint: '便秘调理 · 搭配排便观察' },
  { name: '益生菌', defaultDosage: '1袋', dosageChips: ['半袋', '1袋', '5滴'], hint: '肠道调理' },
  { name: '铁剂', defaultDosage: '1ml', dosageChips: ['0.5ml', '1ml', '1.5ml', '2ml'], hint: '日常补铁' },
  { name: '钙剂', defaultDosage: '1支', dosageChips: ['半支', '1支', '1袋'], hint: '日常补钙' },
  { name: '锌剂', defaultDosage: '1支', dosageChips: ['半支', '1支', '5ml'], hint: '补锌' },
  { name: 'DHA', defaultDosage: '1粒', dosageChips: ['1粒', '2粒'], hint: '日常补充' }
]

const DEFAULT_PLAN = {
  homeReminderEnabled: false,
  homeItems: ['乳果糖']
}

const MAX_HOME_ITEMS = 5
const HARD_STOOL_RE = /硬|干|球|颗|羊屎|费力|便秘/

function getPreset(itemName) {
  const name = String(itemName || '').trim()
  return CARE_PRESETS.find(item => item.name === name) || null
}

function normalizePlan(plan) {
  if (!plan || typeof plan !== 'object') {
    return { homeReminderEnabled: false, homeItems: DEFAULT_PLAN.homeItems.slice() }
  }
  const seen = new Set()
  const items = []
  if (Array.isArray(plan.homeItems)) {
    for (const raw of plan.homeItems) {
      const clean = String(raw == null ? '' : raw).trim().slice(0, 30)
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      items.push(clean)
      if (items.length >= MAX_HOME_ITEMS) break
    }
  }
  return {
    homeReminderEnabled: Boolean(plan.homeReminderEnabled),
    homeItems: items.length > 0 ? items : DEFAULT_PLAN.homeItems.slice()
  }
}

function sortCareDesc(records) {
  return (records || []).slice().sort((a, b) => {
    const da = String((a && a.date) || '')
    const db = String((b && b.date) || '')
    if (db !== da) return db.localeCompare(da)
    const ta = String((a && a.time) || '')
    const tb = String((b && b.time) || '')
    if (tb !== ta) return tb.localeCompare(ta)
    return String((b && b._id) || '').localeCompare(String((a && a._id) || ''))
  })
}

function getLastDosageMap(records) {
  const map = {}
  sortCareDesc(records).forEach(r => {
    if (!r || !r.itemName) return
    const name = String(r.itemName).trim()
    const dosage = String(r.dosage || '').trim()
    if (name && dosage && map[name] === undefined) {
      map[name] = dosage
    }
  })
  return map
}

function suggestDosage(itemName, records) {
  const name = String(itemName || '').trim()
  if (!name) return ''
  const lastMap = getLastDosageMap(records)
  if (lastMap[name]) return lastMap[name]
  const preset = getPreset(name)
  return preset ? preset.defaultDosage : ''
}

function getDosageChips(itemName, records) {
  const preset = getPreset(itemName)
  const chips = preset ? preset.dosageChips.slice() : []
  const last = suggestDosage(itemName, records)
  if (last && !chips.includes(last)) chips.unshift(last)
  return chips
}

function collectKnownItems(records, plan) {
  const seen = new Set()
  const list = []
  const push = name => {
    const clean = String(name || '').trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    list.push(clean)
  }
  CARE_PRESETS.forEach(p => push(p.name))
  if (plan && Array.isArray(plan.homeItems)) plan.homeItems.forEach(push)
  sortCareDesc(records).forEach(r => r && push(r.itemName))
  return list
}

function buildHomeDailyCareCard({ plan, todayRecords = [], recentRecords = [], today = dateUtil.todayStr() } = {}) {
  const normalized = normalizePlan(plan)
  if (!normalized.homeReminderEnabled || normalized.homeItems.length === 0) {
    return { visible: false, items: [] }
  }
  const allForDosage = [...(todayRecords || []), ...(recentRecords || [])]
  const todayList = (todayRecords || []).filter(r => r && r.date === today)
  const items = normalized.homeItems.map(name => {
    const matched = todayList
      .filter(r => r.itemName === name)
      .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a._id || '').localeCompare(String(b._id || '')))
    const takenCount = matched.length
    const latest = matched[takenCount - 1] || null
    const suggestedDosage = suggestDosage(name, allForDosage)
    let statusText = suggestedDosage ? `今日未服 · 上次 ${suggestedDosage}` : '今日未服'
    if (takenCount === 1) {
      statusText = `已服 ${latest.time}${latest.dosage ? ' · ' + latest.dosage : ''}`
    } else if (takenCount > 1) {
      statusText = `今日已服 ${takenCount} 次（最近 ${latest.time}${latest.dosage ? ' ' + latest.dosage : ''}）`
    }
    return {
      name,
      taken: takenCount > 0,
      takenCount,
      suggestedDosage,
      statusText,
      actionText: takenCount > 0 ? '+ 再记' : (suggestedDosage ? `已服 ${suggestedDosage}` : '已服')
    }
  })
  return {
    visible: items.length > 0,
    items
  }
}

function buildCareStoolTimeline({ careRecords = [], stoolRecords = [], days = 14, today = dateUtil.todayStr() } = {}) {
  const safeDays = Math.max(1, Math.min(60, parseInt(days, 10) || 14))
  const windowStart = dateUtil.addDays(today, -(safeDays - 1))

  const careByDate = new Map()
  let earliestCareInWindow = ''
  ;(careRecords || []).forEach(r => {
    if (!r || !r.date || r.date < windowStart || r.date > today) return
    if (!careByDate.has(r.date)) careByDate.set(r.date, [])
    careByDate.get(r.date).push(r)
    if (!earliestCareInWindow || r.date < earliestCareInWindow) earliestCareInWindow = r.date
  })

  const stoolByDate = new Map()
  ;(stoolRecords || []).forEach(r => {
    if (!r || !r.date || r.date < windowStart || r.date > today) return
    if (!stoolByDate.has(r.date)) stoolByDate.set(r.date, [])
    stoolByDate.get(r.date).push(r)
  })

  if (careByDate.size === 0 && stoolByDate.size === 0) return []

  // 服药疗程期间即使某天未排便也要展示该日，方便直观看出排便间隔
  const dates = new Set([...careByDate.keys(), ...stoolByDate.keys()])
  if (earliestCareInWindow) {
    let cursor = earliestCareInWindow
    while (cursor <= today) {
      dates.add(cursor)
      cursor = dateUtil.addDays(cursor, 1)
    }
  }

  return Array.from(dates)
    .sort((a, b) => b.localeCompare(a))
    .map(date => {
      const cares = (careByDate.get(date) || [])
        .slice()
        .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a._id || '').localeCompare(String(b._id || '')))
      const stools = (stoolByDate.get(date) || [])
        .slice()
        .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a._id || '').localeCompare(String(b._id || '')))
      const descs = stools.map(s => String(s.stoolDesc || '').trim()).filter(Boolean)
      const hasHardStool = descs.some(d => HARD_STOOL_RE.test(d))
      let stoolLabel = '未排便'
      if (stools.length > 0) {
        stoolLabel = descs.length > 0
          ? `大便 ${stools.length} 次：${descs.join('、')}`
          : `大便 ${stools.length} 次`
      }
      return {
        date,
        shortDate: date.slice(5),
        isToday: date === today,
        careItems: cares,
        stoolCount: stools.length,
        stoolLabel,
        stoolTone: stools.length === 0 ? 'none' : (hasHardStool ? 'warn' : 'ok')
      }
    })
}

function buildCareFollowupSummary({ careRecords = [], stoolRecords = [], days = 14, today = dateUtil.todayStr(), babyAgeText = '' } = {}) {
  const safeDays = Math.max(1, Math.min(60, parseInt(days, 10) || 14))
  const windowStart = dateUtil.addDays(today, -(safeDays - 1))
  const scopedCare = (careRecords || [])
    .filter(r => r && r.date && r.date >= windowStart && r.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')))
  const scopedStool = (stoolRecords || [])
    .filter(r => r && r.date && r.date >= windowStart && r.date <= today)

  const lines = [`宝宝日常调理与排便对照摘要（${windowStart} ~ ${today}，近 ${safeDays} 天）`]
  if (babyAgeText) lines.push(`月龄：${babyAgeText}`)

  if (scopedCare.length === 0) {
    lines.push('该时间段暂无日常调理用药记录。')
    return lines.join('\n')
  }

  const byItem = new Map()
  scopedCare.forEach(r => {
    if (!r.itemName) return
    const entry = byItem.get(r.itemName) || { dates: new Set(), doses: 0, dosages: [] }
    entry.dates.add(r.date)
    entry.doses += 1
    if (r.dosage && entry.dosages[entry.dosages.length - 1] !== r.dosage) {
      entry.dosages.push(r.dosage)
    }
    byItem.set(r.itemName, entry)
  })

  lines.push('', '【用药概览】')
  byItem.forEach((info, name) => {
    const dosageTrail = info.dosages.length > 0 ? `，剂量变化：${info.dosages.join(' → ')}` : ''
    lines.push(`- ${name}：服用 ${info.dates.size} 天（共 ${info.doses} 次）${dosageTrail}`)
  })

  const stoolDays = new Set(scopedStool.map(s => s.date)).size
  lines.push('', `【排便概览】近 ${safeDays} 天窗口内共排便 ${scopedStool.length} 次（有排便 ${stoolDays} 天）`)

  const timeline = buildCareStoolTimeline({ careRecords: scopedCare, stoolRecords: scopedStool, days: safeDays, today }).reverse()
  lines.push('', '【每日对照】')
  timeline.forEach(day => {
    const careText = day.careItems.length > 0
      ? day.careItems.map(c => `${c.time} ${c.itemName}${c.dosage ? ' ' + c.dosage : ''}${c.note ? '（' + c.note + '）' : ''}`).join('；')
      : '未服药'
    lines.push(`- ${day.shortDate} | ${careText} | ${day.stoolLabel}`)
  })
  lines.push('', '本摘要用于复诊沟通参考，具体用药与调量请遵医嘱。')
  return lines.join('\n')
}

module.exports = {
  CARE_PRESETS,
  DEFAULT_PLAN,
  MAX_HOME_ITEMS,
  getPreset,
  normalizePlan,
  sortCareDesc,
  getLastDosageMap,
  suggestDosage,
  getDosageChips,
  collectKnownItems,
  buildHomeDailyCareCard,
  buildCareStoolTimeline,
  buildCareFollowupSummary
}
