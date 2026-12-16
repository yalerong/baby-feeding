const dateUtil = require('./date.js')

const MAX_SLEEP_MINUTES = 24 * 60

const NIGHT_RATING_OPTIONS = [
  { value: 'good', label: '优', emoji: '🌟', desc: '一觉到天亮 / 很踏实' },
  { value: 'fair', label: '良', emoji: '🙂', desc: '夜醒 1-2 次 / 易安抚' },
  { value: 'poor', label: '差', emoji: '😣', desc: '夜醒频繁 / 难哄睡' }
]

function isNightRatingRecord(record) {
  return Boolean(record && record.recordType === 'night_rating')
}

function getNightRatingMeta(rating) {
  return NIGHT_RATING_OPTIONS.find(opt => opt.value === rating) || null
}

function calcDurationMinutes(startDate, startTime, endDate, endTime) {
  const startTs = dateUtil.toBeijingTimestamp(startDate, startTime)
  const endTs = dateUtil.toBeijingTimestamp(endDate, endTime)
  if (startTs === null || endTs === null) return null
  return Math.round((endTs - startTs) / 60000)
}

function classifySleep(startTime) {
  const match = String(startTime || '').match(/^(\d{2}):(\d{2})$/)
  if (!match) return 'daytime'
  const hour = Number(match[1])
  return hour >= 7 && hour < 19 ? 'daytime' : 'nighttime'
}

function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0 分钟'
  const rounded = Math.round(minutes)
  if (rounded < 60) return `${rounded} 分钟`
  const h = Math.floor(rounded / 60)
  const m = rounded % 60
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`
}

function getOngoingSleep(records, nowTs = dateUtil.nowBeijingTimestamp()) {
  const active = (records || [])
    .filter(r => r && r.ongoing && !isNightRatingRecord(r))
    .sort((a, b) => {
      const ta = dateUtil.toBeijingTimestamp(a.startDate, a.startTime) || 0
      const tb = dateUtil.toBeijingTimestamp(b.startDate, b.startTime) || 0
      return tb - ta
    })[0]
  if (!active) return null
  const startTs = dateUtil.toBeijingTimestamp(active.startDate, active.startTime)
  const elapsedMinutes = startTs !== null ? Math.max(0, Math.floor((nowTs - startTs) / 60000)) : 0
  const period = classifySleep(active.startTime)
  return {
    ...active,
    period,
    periodLabel: period === 'daytime' ? '白天小睡' : '夜间睡眠',
    elapsedMinutes,
    elapsedText: elapsedMinutes < 1 ? '刚入睡（不足 1 分钟）' : formatDuration(elapsedMinutes)
  }
}

function getNightRatingForDate(records, date) {
  if (!date) return null
  const match = (records || []).find(r => isNightRatingRecord(r) && r.startDate === date)
  if (!match) return null
  const meta = getNightRatingMeta(match.rating)
  if (!meta) return null
  return {
    ...match,
    ratingLabel: meta.label,
    ratingEmoji: meta.emoji,
    ratingDesc: meta.desc
  }
}

function decorateRecord(record) {
  const period = classifySleep(record.startTime)
  const durationMinutes = typeof record.durationMinutes === 'number' && Number.isFinite(record.durationMinutes)
    ? record.durationMinutes
    : (calcDurationMinutes(record.startDate, record.startTime, record.endDate, record.endTime) || 0)
  const crossesMidnight = Boolean(record.endDate && record.startDate && record.endDate !== record.startDate)
  return {
    ...record,
    period,
    periodLabel: period === 'daytime' ? '小睡' : '夜间',
    periodIcon: period === 'daytime' ? '☀️' : '🌙',
    durationMinutes,
    durationText: formatDuration(durationMinutes),
    crossesMidnight,
    rangeText: record.ongoing
      ? `${record.startTime} 起（睡眠中）`
      : `${record.startTime} – ${crossesMidnight ? '次日 ' : ''}${record.endTime}`
  }
}

function summarizeSleepForDate(records, date) {
  const dayRecords = (records || [])
    .filter(r => r && !r.ongoing && !isNightRatingRecord(r) && r.startDate === date)
    .map(decorateRecord)
    .sort((a, b) => {
      if ((b.startTime || '') !== (a.startTime || '')) return (b.startTime || '').localeCompare(a.startTime || '')
      return String(b._id || '').localeCompare(String(a._id || ''))
    })

  let daytimeCount = 0
  let daytimeMinutes = 0
  let nighttimeCount = 0
  let nighttimeMinutes = 0
  dayRecords.forEach(item => {
    if (item.period === 'daytime') {
      daytimeCount += 1
      daytimeMinutes += item.durationMinutes
    } else {
      nighttimeCount += 1
      nighttimeMinutes += item.durationMinutes
    }
  })

  const totalMinutes = daytimeMinutes + nighttimeMinutes
  const nightRating = getNightRatingForDate(records, date)
  return {
    daytimeCount,
    daytimeMinutes,
    daytimeText: formatDuration(daytimeMinutes),
    nighttimeCount,
    nighttimeMinutes,
    nighttimeText: formatDuration(nighttimeMinutes),
    totalCount: dayRecords.length,
    totalMinutes,
    totalText: formatDuration(totalMinutes),
    nightRating,
    nightDisplayText: nightRating
      ? `${nightRating.ratingEmoji} ${nightRating.ratingLabel}`
      : (nighttimeCount > 0 ? formatDuration(nighttimeMinutes) : '未评'),
    items: dayRecords
  }
}

function summarizeRecentSleep(records, { days = 7, today = dateUtil.todayStr() } = {}) {
  const safeDays = Math.max(1, Math.min(30, parseInt(days, 10) || 7))
  const startDate = dateUtil.addDays(today, -(safeDays - 1))
  const scoped = (records || []).filter(r => r && !r.ongoing && r.startDate && r.startDate >= startDate && r.startDate <= today)

  const ratings = { good: 0, fair: 0, poor: 0, total: 0, poorNotes: [] }
  const napByDay = new Map()
  scoped.forEach(r => {
    if (isNightRatingRecord(r)) {
      if (r.rating === 'good' || r.rating === 'fair' || r.rating === 'poor') {
        ratings[r.rating] += 1
        ratings.total += 1
        if (r.rating === 'poor' && r.note) {
          ratings.poorNotes.push(`${r.startDate.slice(5)}：${r.note}`)
        }
      }
      return
    }
    if (classifySleep(r.startTime) === 'daytime') {
      const mins = typeof r.durationMinutes === 'number' && Number.isFinite(r.durationMinutes)
        ? r.durationMinutes
        : (calcDurationMinutes(r.startDate, r.startTime, r.endDate, r.endTime) || 0)
      const prev = napByDay.get(r.startDate) || { count: 0, minutes: 0 }
      prev.count += 1
      prev.minutes += Math.max(0, mins)
      napByDay.set(r.startDate, prev)
    }
  })

  const napDays = napByDay.size
  let napCountTotal = 0
  let napMinutesTotal = 0
  napByDay.forEach(day => {
    napCountTotal += day.count
    napMinutesTotal += day.minutes
  })

  return {
    days: safeDays,
    startDate,
    endDate: today,
    ratings,
    napDays,
    napCountTotal,
    avgNapCount: napDays > 0 ? Number((napCountTotal / napDays).toFixed(1)) : 0,
    avgNapMinutes: napDays > 0 ? Math.round(napMinutesTotal / napDays) : 0,
    avgNapText: napDays > 0 ? formatDuration(Math.round(napMinutesTotal / napDays)) : ''
  }
}

module.exports = {
  MAX_SLEEP_MINUTES,
  NIGHT_RATING_OPTIONS,
  isNightRatingRecord,
  getNightRatingMeta,
  getNightRatingForDate,
  calcDurationMinutes,
  classifySleep,
  formatDuration,
  getOngoingSleep,
  decorateRecord,
  summarizeSleepForDate,
  summarizeRecentSleep
}
