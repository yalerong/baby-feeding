const dateUtil = require('./date.js')

const MEDICINE_PRESETS = [
  { name: '布洛芬(美林)', antipyreticKey: 'ibuprofen', minIntervalHours: 6, hint: '参考间隔 ≥ 6h' },
  { name: '对乙酰氨基酚(泰诺林)', antipyreticKey: 'acetaminophen', minIntervalHours: 4, hint: '参考间隔 ≥ 4h' },
  { name: '益生菌', antipyreticKey: '', minIntervalHours: 0, hint: '' },
  { name: '口服补液盐', antipyreticKey: '', minIntervalHours: 0, hint: '' },
  { name: '海盐水滴鼻', antipyreticKey: '', minIntervalHours: 0, hint: '' }
]

const SYMPTOM_OPTIONS = ['流涕', '咳嗽', '鼻塞', '呕吐', '腹泻', '皮疹', '食欲差', '精神差', '接种后反应']

const ANTIPYRETIC_RULES = [
  { key: 'ibuprofen', label: '布洛芬', minIntervalHours: 6, pattern: /布洛芬|美林|ibuprofen/i },
  { key: 'acetaminophen', label: '对乙酰氨基酚', minIntervalHours: 4, pattern: /对乙酰氨基酚|泰诺林|扑热息痛|acetaminophen|paracetamol/i }
]

const DAY_MS = 24 * 60 * 60 * 1000
const DISCLAIMER = '用药间隔仅供参考，具体剂量与频次请遵医嘱及药品说明书。'

function detectAntipyretic(medicineName) {
  const name = String(medicineName || '').trim()
  if (!name) return null
  for (const rule of ANTIPYRETIC_RULES) {
    if (rule.pattern.test(name)) {
      return { key: rule.key, label: rule.label, minIntervalHours: rule.minIntervalHours }
    }
  }
  return null
}

function temperatureLevel(temperature) {
  if (typeof temperature !== 'number' || !Number.isFinite(temperature)) return ''
  if (temperature >= 39.0) return 'high'
  if (temperature >= 38.0) return 'moderate'
  if (temperature >= 37.5) return 'low'
  return 'normal'
}

function temperatureLevelLabel(temperature) {
  const level = temperatureLevel(temperature)
  if (level === 'high') return '高热'
  if (level === 'moderate') return '中热'
  if (level === 'low') return '低热'
  if (level === 'normal') return '正常'
  return ''
}

function formatTemperature(temperature) {
  if (typeof temperature !== 'number' || !Number.isFinite(temperature)) return ''
  return `${temperature.toFixed(1)}℃`
}

function formatElapsed(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return ''
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`
}

function recordTimestamp(record) {
  if (!record || !record.date || !record.time) return null
  return dateUtil.toBeijingTimestamp(record.date, record.time)
}

function getAntipyreticStatus(records, nowTs = dateUtil.nowBeijingTimestamp()) {
  const byKey = new Map()
  ;(records || []).forEach(record => {
    const info = detectAntipyretic(record && record.medicineName)
    if (!info) return
    const ts = recordTimestamp(record)
    if (ts === null || ts > nowTs || nowTs - ts > DAY_MS) return
    const existing = byKey.get(info.key)
    if (!existing) {
      byKey.set(info.key, { info, latestTs: ts, latestRecord: record, dosesIn24h: 1 })
    } else {
      existing.dosesIn24h += 1
      if (ts > existing.latestTs) {
        existing.latestTs = ts
        existing.latestRecord = record
      }
    }
  })

  const items = Array.from(byKey.values())
    .sort((a, b) => b.latestTs - a.latestTs)
    .map(({ info, latestTs, latestRecord, dosesIn24h }) => {
      const elapsedMinutes = Math.max(0, Math.floor((nowTs - latestTs) / 60000))
      const minIntervalMinutes = info.minIntervalHours * 60
      const remainingMinutes = Math.max(0, minIntervalMinutes - elapsedMinutes)
      const canRetake = remainingMinutes === 0
      return {
        key: info.key,
        label: info.label,
        medicineName: latestRecord.medicineName,
        dosage: latestRecord.dosage || '',
        lastTimeText: `${latestRecord.date.slice(5)} ${latestRecord.time}`,
        dosesIn24h,
        minIntervalHours: info.minIntervalHours,
        elapsedMinutes,
        elapsedText: formatElapsed(elapsedMinutes),
        remainingMinutes,
        remainingText: formatElapsed(remainingMinutes),
        canRetake,
        statusText: canRetake
          ? `已满 ${info.minIntervalHours} 小时参考间隔`
          : `距 ${info.minIntervalHours} 小时参考间隔还差 ${formatElapsed(remainingMinutes)}`
      }
    })

  return {
    visible: items.length > 0,
    items,
    disclaimer: DISCLAIMER
  }
}

function buildRecentHealthBanner(records, nowTs = dateUtil.nowBeijingTimestamp()) {
  const empty = { visible: false, isFever: false, title: '', desc: '' }
  const recent24h = (records || [])
    .map(record => ({ record, ts: recordTimestamp(record) }))
    .filter(item => item.ts !== null && item.ts <= nowTs && nowTs - item.ts <= DAY_MS)
    .sort((a, b) => b.ts - a.ts)

  const hasAlertSignal = recent24h.some(({ record }) =>
    (typeof record.temperature === 'number' && record.temperature >= 37.5) || !!record.medicineName
  )
  if (!hasAlertSignal) return empty

  const tempItems = recent24h.filter(({ record }) => typeof record.temperature === 'number' && Number.isFinite(record.temperature))
  let maxTemp = null
  tempItems.forEach(({ record }) => {
    if (maxTemp === null || record.temperature > maxTemp) maxTemp = record.temperature
  })
  const latestTemp = tempItems[0] ? tempItems[0].record : null
  const antipyretic = getAntipyreticStatus(recent24h.map(i => i.record), nowTs)

  const title = maxTemp !== null && maxTemp >= 37.5
    ? `🌡️ 近 24 小时最高 ${formatTemperature(maxTemp)}`
    : '💊 近 24 小时有用药记录'

  const parts = []
  if (latestTemp) parts.push(`最近 ${latestTemp.time} ${formatTemperature(latestTemp.temperature)}`)
  if (antipyretic.visible) {
    const top = antipyretic.items[0]
    parts.push(`${top.label}已过 ${top.elapsedText}${top.canRetake ? '' : `（还差 ${top.remainingText}）`}`)
  } else {
    const latestMed = recent24h.find(({ record }) => !!record.medicineName)
    if (latestMed) parts.push(`最近用药：${latestMed.record.medicineName}`)
  }

  return {
    visible: true,
    isFever: maxTemp !== null && maxTemp >= 37.5,
    title,
    desc: parts.join(' · ')
  }
}

function buildIllnessSummary(records, { days = 3, today = dateUtil.todayStr(), babyAgeText = '' } = {}) {
  const safeDays = Math.max(1, Math.min(30, parseInt(days, 10) || 3))
  const startDate = dateUtil.addDays(today, -(safeDays - 1))
  const scoped = (records || [])
    .filter(r => r && r.date && r.date >= startDate && r.date <= today)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date)
      if ((a.time || '') !== (b.time || '')) return (a.time || '').localeCompare(b.time || '')
      return String(a._id || '').localeCompare(String(b._id || ''))
    })

  const lines = [`宝宝就诊病程摘要（${startDate} ~ ${today}，近 ${safeDays} 天）`]
  if (babyAgeText) lines.push(`月龄：${babyAgeText}`)
  if (scoped.length === 0) {
    lines.push('该时间段暂无发热、用药或症状记录。')
    return lines.join('\n')
  }

  let peakRecord = null
  let feverCount = 0
  const symptoms = new Set()
  const meds = []
  scoped.forEach(r => {
    if (typeof r.temperature === 'number' && Number.isFinite(r.temperature)) {
      if (r.temperature >= 37.5) feverCount += 1
      if (!peakRecord || r.temperature > peakRecord.temperature) peakRecord = r
    }
    ;(r.symptoms || []).forEach(s => { if (s) symptoms.add(s) })
    if (r.medicineName) {
      meds.push(`${r.date.slice(5)} ${r.time || '--:--'} ${r.medicineName}${r.dosage ? ' ' + r.dosage : ''}`)
    }
  })

  if (peakRecord) {
    lines.push(`最高体温：${formatTemperature(peakRecord.temperature)}（${peakRecord.date.slice(5)} ${peakRecord.time || '--:--'}，发热记录 ${feverCount} 次）`)
  }
  if (symptoms.size > 0) lines.push(`伴随症状：${Array.from(symptoms).join('、')}`)
  if (meds.length > 0) lines.push(`用药记录：${meds.join('；')}`)

  lines.push('', '详细时间线：')
  scoped.forEach(r => {
    const chunks = []
    if (typeof r.temperature === 'number' && Number.isFinite(r.temperature)) chunks.push(formatTemperature(r.temperature))
    if (r.medicineName) chunks.push(`${r.medicineName}${r.dosage ? ' ' + r.dosage : ''}`)
    if (Array.isArray(r.symptoms) && r.symptoms.length > 0) chunks.push(r.symptoms.join('/'))
    if (r.note) chunks.push(`备注：${r.note}`)
    lines.push(`- ${r.date.slice(5)} ${r.time || '--:--'}  ${chunks.join(' · ')}`)
  })
  return lines.join('\n')
}

module.exports = {
  MEDICINE_PRESETS,
  SYMPTOM_OPTIONS,
  DISCLAIMER,
  detectAntipyretic,
  temperatureLevel,
  temperatureLevelLabel,
  formatTemperature,
  formatElapsed,
  getAntipyreticStatus,
  buildRecentHealthBanner,
  buildIllnessSummary
}
