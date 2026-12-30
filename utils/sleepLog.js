const dateUtil = require('./date.js')

const MAX_SLEEP_MINUTES = 24 * 60
const MAX_NIGHT_WAKE_COUNT = 30
const HALF_NIGHT_BOUNDARY = '01:00'
const FIRST_HALF_LABEL = '前半夜'
const FIRST_HALF_RANGE = '入睡–01:00'
const SECOND_HALF_LABEL = '后半夜'
const SECOND_HALF_RANGE = '01:00–起床'

const NIGHT_RATING_OPTIONS = [
  { value: 'good', label: '优', emoji: '🟢', color: '#38B764', desc: '总夜醒 0–1 次' },
  { value: 'fair', label: '良', emoji: '🟡', color: '#F5B427', desc: '总 2–3 次且各半夜 ≤ 2 次' },
  { value: 'poor', label: '差', emoji: '🔴', color: '#EE5D52', desc: '总 ≥ 4 次或单半夜 ≥ 3 次' }
]

const NIGHT_WAKE_QUICK_OPTIONS = [
  { count: 0, label: '0次', rating: 'good' },
  { count: 1, label: '1次', rating: 'good' },
  { count: 2, label: '2次', rating: 'fair' },
  { count: 3, label: '3次', rating: 'fair' },
  { count: 4, label: '4次', rating: 'poor' },
  { count: 5, label: '5次', rating: 'poor' }
]

const HALF_WAKE_QUICK_OPTIONS = [
  { count: 0, label: '0次', shortLabel: '0' },
  { count: 1, label: '1次', shortLabel: '1' },
  { count: 2, label: '2次', shortLabel: '2' },
  { count: 3, label: '3次', shortLabel: '3' },
  { count: 4, label: '4+', shortLabel: '4+' }
]

const NIGHT_NOTE_TAGS = ['自主接觉', '喝夜奶', '抱睡', '哭闹', '早醒']

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function isNightRatingRecord(record) {
  return Boolean(record && record.recordType === 'night_rating')
}

function normalizeWakeCount(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= MAX_NIGHT_WAKE_COUNT ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const num = Number(trimmed)
    return Number.isSafeInteger(num) && num >= 0 && num <= MAX_NIGHT_WAKE_COUNT ? num : null
  }
  return null
}

function normalizeHalfWakeCounts(firstValue, secondValue) {
  const hasFirst = firstValue !== undefined && firstValue !== null && firstValue !== ''
  const hasSecond = secondValue !== undefined && secondValue !== null && secondValue !== ''
  if (!hasFirst && !hasSecond) {
    return { valid: true, hasBreakdown: false, first: null, second: null, total: null }
  }
  if (!hasFirst || !hasSecond) {
    return { valid: false, hasBreakdown: false, first: null, second: null, total: null }
  }
  const first = normalizeWakeCount(firstValue)
  const second = normalizeWakeCount(secondValue)
  if (first === null || second === null || first + second > MAX_NIGHT_WAKE_COUNT) {
    return { valid: false, hasBreakdown: false, first: null, second: null, total: null }
  }
  return { valid: true, hasBreakdown: true, first, second, total: first + second }
}

function extractNightWakeMetrics(record) {
  if (!record) {
    return { wakeCount: null, firstHalfWakeCount: null, secondHalfWakeCount: null, hasHalfBreakdown: false }
  }
  const rawWake = normalizeWakeCount(record.wakeCount)
  const halves = normalizeHalfWakeCounts(record.firstHalfWakeCount, record.secondHalfWakeCount)
  if (halves.valid && halves.hasBreakdown && (rawWake === null || rawWake === halves.total)) {
    return {
      wakeCount: halves.total,
      firstHalfWakeCount: halves.first,
      secondHalfWakeCount: halves.second,
      hasHalfBreakdown: true
    }
  }
  return {
    wakeCount: rawWake,
    firstHalfWakeCount: null,
    secondHalfWakeCount: null,
    hasHalfBreakdown: false
  }
}

function ratingFromWakeCount(wakeCount, firstHalfWakeCount, secondHalfWakeCount) {
  const halves = normalizeHalfWakeCounts(firstHalfWakeCount, secondHalfWakeCount)
  if (halves.valid && halves.hasBreakdown) {
    if (halves.total <= 1) return 'good'
    if (halves.total <= 3 && halves.first <= 2 && halves.second <= 2) return 'fair'
    return 'poor'
  }
  const count = normalizeWakeCount(wakeCount)
  if (count === null) return ''
  if (count <= 1) return 'good'
  if (count <= 3) return 'fair'
  return 'poor'
}

function getNightRatingMeta(rating) {
  return NIGHT_RATING_OPTIONS.find(opt => opt.value === rating) || null
}

function nextNightRating(rating) {
  const order = ['good', 'fair', 'poor']
  const idx = order.indexOf(rating)
  return order[(idx + 1) % order.length]
}

function getEffectiveNightRating(record) {
  if (!record) return ''
  if (record.ratingManual && getNightRatingMeta(record.rating)) return record.rating
  const metrics = extractNightWakeMetrics(record)
  if (metrics.wakeCount !== null) {
    return ratingFromWakeCount(metrics.wakeCount, metrics.firstHalfWakeCount, metrics.secondHalfWakeCount)
  }
  return getNightRatingMeta(record.rating) ? record.rating : ''
}

function toggleNoteTag(note, tag) {
  const cleanTag = String(tag || '').trim()
  if (!cleanTag) return String(note || '')
  const parts = String(note || '')
    .split(/[、,，\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
  const idx = parts.indexOf(cleanTag)
  if (idx >= 0) parts.splice(idx, 1)
  else parts.push(cleanTag)
  return parts.join('、')
}

function formatWakeCountText(wakeCount) {
  const count = normalizeWakeCount(wakeCount)
  return count !== null ? `夜醒 ${count} 次` : ''
}

function formatHalfWakeCompact(firstHalfWakeCount, secondHalfWakeCount) {
  const halves = normalizeHalfWakeCounts(firstHalfWakeCount, secondHalfWakeCount)
  return halves.valid && halves.hasBreakdown ? `前${halves.first}+后${halves.second}` : ''
}

function formatHalfWakeDetail(firstHalfWakeCount, secondHalfWakeCount) {
  const halves = normalizeHalfWakeCounts(firstHalfWakeCount, secondHalfWakeCount)
  if (!halves.valid || !halves.hasBreakdown) return ''
  return `${FIRST_HALF_LABEL}(${FIRST_HALF_RANGE}) ${halves.first} 次 · ${SECOND_HALF_LABEL}(${SECOND_HALF_RANGE}) ${halves.second} 次`
}

function formatCalendarWakeShort(wakeCount, firstHalfWakeCount, secondHalfWakeCount, fallbackLabel = '') {
  const halves = normalizeHalfWakeCounts(firstHalfWakeCount, secondHalfWakeCount)
  const total = normalizeWakeCount(wakeCount)
  if (halves.valid && halves.hasBreakdown && (total === null || total === halves.total)) {
    return `${halves.first}+${halves.second}`
  }
  if (total !== null) return `${total}次`
  return fallbackLabel || ''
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
  const rating = getEffectiveNightRating(match)
  const meta = getNightRatingMeta(rating)
  if (!meta) return null
  const metrics = extractNightWakeMetrics(match)
  const autoRating = metrics.wakeCount !== null
    ? ratingFromWakeCount(metrics.wakeCount, metrics.firstHalfWakeCount, metrics.secondHalfWakeCount)
    : ''
  const ratingManual = Boolean(match.ratingManual && autoRating && rating !== autoRating)
  return {
    ...match,
    rating,
    ratingManual,
    wakeCount: metrics.wakeCount,
    firstHalfWakeCount: metrics.firstHalfWakeCount,
    secondHalfWakeCount: metrics.secondHalfWakeCount,
    hasHalfBreakdown: metrics.hasHalfBreakdown,
    wakeCountText: formatWakeCountText(metrics.wakeCount),
    halfWakeCompactText: formatHalfWakeCompact(metrics.firstHalfWakeCount, metrics.secondHalfWakeCount),
    halfWakeDetailText: formatHalfWakeDetail(metrics.firstHalfWakeCount, metrics.secondHalfWakeCount),
    ratingLabel: meta.label,
    ratingEmoji: meta.emoji,
    ratingColor: meta.color,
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
    nightDisplayText: !nightRating
      ? '未评'
      : (nightRating.wakeCount !== null
        ? `${nightRating.ratingEmoji} ${nightRating.ratingLabel} · ${nightRating.wakeCount}次`
        : `${nightRating.ratingEmoji} ${nightRating.ratingLabel}`),
    nightBreakdownText: nightRating && nightRating.halfWakeCompactText ? nightRating.halfWakeCompactText : '',
    items: dayRecords
  }
}

function summarizeRecentSleep(records, { days = 7, today = dateUtil.todayStr() } = {}) {
  const safeDays = Math.max(1, Math.min(30, parseInt(days, 10) || 7))
  const startDate = dateUtil.addDays(today, -(safeDays - 1))
  const scoped = (records || []).filter(r => r && !r.ongoing && r.startDate && r.startDate >= startDate && r.startDate <= today)

  const ratings = {
    good: 0,
    fair: 0,
    poor: 0,
    total: 0,
    wakeCountNights: 0,
    avgWakeCount: null,
    halfWakeNights: 0,
    avgFirstHalfWake: null,
    avgSecondHalfWake: null,
    poorNotes: []
  }
  let wakeCountTotal = 0
  let firstHalfTotal = 0
  let secondHalfTotal = 0
  const seenNightDates = new Set()
  const napByDay = new Map()
  scoped.forEach(r => {
    if (isNightRatingRecord(r)) {
      if (seenNightDates.has(r.startDate)) return
      const rating = getEffectiveNightRating(r)
      if (rating === 'good' || rating === 'fair' || rating === 'poor') {
        seenNightDates.add(r.startDate)
        ratings[rating] += 1
        ratings.total += 1
        const metrics = extractNightWakeMetrics(r)
        if (metrics.wakeCount !== null) {
          ratings.wakeCountNights += 1
          wakeCountTotal += metrics.wakeCount
        }
        if (metrics.hasHalfBreakdown) {
          ratings.halfWakeNights += 1
          firstHalfTotal += metrics.firstHalfWakeCount
          secondHalfTotal += metrics.secondHalfWakeCount
        }
        if (rating === 'poor' && r.note) {
          const nightDate = shiftUtcDateStr(r.startDate, -1) || r.startDate
          ratings.poorNotes.push(`${nightDate.slice(5)}晚：${r.note}`)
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
  if (ratings.wakeCountNights > 0) {
    ratings.avgWakeCount = Number((wakeCountTotal / ratings.wakeCountNights).toFixed(1))
  }
  if (ratings.halfWakeNights > 0) {
    ratings.avgFirstHalfWake = Number((firstHalfTotal / ratings.halfWakeNights).toFixed(1))
    ratings.avgSecondHalfWake = Number((secondHalfTotal / ratings.halfWakeNights).toFixed(1))
  }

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

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatUtcDate(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

function shiftUtcDateStr(dateStr, deltaDays) {
  const match = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return ''
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + (parseInt(deltaDays, 10) || 0))
  return formatUtcDate(new Date(ms))
}

function parseMonthStr(monthStr, fallbackToday = dateUtil.todayStr()) {
  const match = String(monthStr || '').match(/^(\d{4})-(\d{2})$/)
  if (match) {
    const year = Number(match[1])
    const month = Number(match[2])
    if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) {
      return `${year}-${pad2(month)}`
    }
  }
  const todayMatch = String(fallbackToday || '').match(/^(\d{4})-(\d{2})/)
  if (todayMatch) return `${todayMatch[1]}-${todayMatch[2]}`
  return dateUtil.todayStr().slice(0, 7)
}

function getMonthBounds(monthStr, fallbackToday = dateUtil.todayStr()) {
  const month = parseMonthStr(monthStr, fallbackToday)
  const [year, monthNum] = month.split('-').map(Number)
  const nextYear = monthNum === 12 ? year + 1 : year
  const nextMonthNum = monthNum === 12 ? 1 : monthNum + 1
  return {
    month,
    year,
    monthNum,
    label: `${year}年${pad2(monthNum)}月`,
    startDate: `${month}-01`,
    endDateExclusive: `${nextYear}-${pad2(nextMonthNum)}-01`
  }
}

function shiftMonth(monthStr, delta, fallbackToday = dateUtil.todayStr()) {
  const { year, monthNum } = getMonthBounds(monthStr, fallbackToday)
  const shifted = new Date(Date.UTC(year, monthNum - 1 + (parseInt(delta, 10) || 0), 1))
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}`
}

function buildSleepCalendarMonth(records, monthStr, todayStr = dateUtil.todayStr()) {
  const bounds = getMonthBounds(monthStr, todayStr)
  const { month, year, monthNum, label, startDate, endDateExclusive } = bounds
  const latestNightDate = todayStr ? shiftUtcDateStr(todayStr, -1) : ''
  const nightByDate = new Map()
  const napByDate = new Map()

  ;(records || []).forEach(r => {
    if (!r || r.ongoing || !r.startDate) return
    if (isNightRatingRecord(r)) {
      // 夜间睡眠按起床日 startDate 存储，在月历中归属到入睡当晚（startDate - 1 天），与当日白天喂养/小睡对齐。
      const nightDate = shiftUtcDateStr(r.startDate, -1)
      if (!nightDate || nightDate < startDate || nightDate >= endDateExclusive) return
      if (nightByDate.has(nightDate)) return
      const rating = getEffectiveNightRating(r)
      const meta = getNightRatingMeta(rating)
      if (!meta) return
      const metrics = extractNightWakeMetrics(r)
      const autoRating = metrics.wakeCount !== null
        ? ratingFromWakeCount(metrics.wakeCount, metrics.firstHalfWakeCount, metrics.secondHalfWakeCount)
        : ''
      const ratingManual = Boolean(r.ratingManual && autoRating && rating !== autoRating)
      nightByDate.set(nightDate, {
        date: nightDate,
        wakeDate: r.startDate,
        rating,
        ratingManual,
        ratingLabel: meta.label,
        ratingEmoji: meta.emoji,
        ratingColor: meta.color,
        wakeCount: metrics.wakeCount,
        firstHalfWakeCount: metrics.firstHalfWakeCount,
        secondHalfWakeCount: metrics.secondHalfWakeCount,
        hasHalfBreakdown: metrics.hasHalfBreakdown,
        wakeCountText: formatWakeCountText(metrics.wakeCount),
        halfWakeCompactText: formatHalfWakeCompact(metrics.firstHalfWakeCount, metrics.secondHalfWakeCount),
        halfWakeDetailText: formatHalfWakeDetail(metrics.firstHalfWakeCount, metrics.secondHalfWakeCount),
        wakeShortText: formatCalendarWakeShort(
          metrics.wakeCount,
          metrics.firstHalfWakeCount,
          metrics.secondHalfWakeCount,
          meta.label
        ),
        note: r.note || ''
      })
      return
    }
    if (r.startDate < startDate || r.startDate >= endDateExclusive) return
    if (classifySleep(r.startTime) === 'daytime') {
      const mins = typeof r.durationMinutes === 'number' && Number.isFinite(r.durationMinutes)
        ? r.durationMinutes
        : (calcDurationMinutes(r.startDate, r.startTime, r.endDate, r.endTime) || 0)
      const prev = napByDate.get(r.startDate) || { count: 0, minutes: 0 }
      prev.count += 1
      prev.minutes += Math.max(0, mins)
      napByDate.set(r.startDate, prev)
    }
  })

  const firstWeekday = new Date(Date.UTC(year, monthNum - 1, 1)).getUTCDay()
  const daysInCurMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate()
  const totalCells = Math.ceil((firstWeekday + daysInCurMonth) / 7) * 7
  const cells = []

  for (let i = 0; i < totalCells; i += 1) {
    const d = new Date(Date.UTC(year, monthNum - 1, 1 - firstWeekday + i))
    const date = formatUtcDate(d)
    const wakeDate = shiftUtcDateStr(date, 1)
    const inMonth = d.getUTCFullYear() === year && (d.getUTCMonth() + 1) === monthNum
    const night = inMonth ? (nightByDate.get(date) || null) : null
    const nap = inMonth ? (napByDate.get(date) || null) : null
    cells.push({
      date,
      wakeDate,
      day: d.getUTCDate(),
      inMonth,
      isToday: Boolean(todayStr && date === todayStr),
      isLastNight: Boolean(latestNightDate && date === latestNightDate),
      isFuture: Boolean(todayStr && date > todayStr),
      canEditNight: Boolean(!todayStr || wakeDate <= todayStr),
      rating: night ? night.rating : '',
      ratingManual: night ? night.ratingManual : false,
      ratingLabel: night ? night.ratingLabel : '',
      wakeCount: night ? night.wakeCount : null,
      firstHalfWakeCount: night ? night.firstHalfWakeCount : null,
      secondHalfWakeCount: night ? night.secondHalfWakeCount : null,
      hasHalfBreakdown: night ? night.hasHalfBreakdown : false,
      wakeCountText: night ? night.wakeCountText : '',
      halfWakeCompactText: night ? night.halfWakeCompactText : '',
      halfWakeDetailText: night ? night.halfWakeDetailText : '',
      wakeShortText: night ? night.wakeShortText : '',
      note: night ? night.note : '',
      napCount: nap ? nap.count : 0,
      napMinutes: nap ? nap.minutes : 0,
      napText: nap && nap.minutes > 0 ? formatDuration(nap.minutes) : ''
    })
  }

  let goodCount = 0
  let fairCount = 0
  let poorCount = 0
  let wakeCountNights = 0
  let wakeCountTotal = 0
  let halfWakeNights = 0
  let firstHalfWakeTotal = 0
  let secondHalfWakeTotal = 0
  const nightItems = []

  nightByDate.forEach(night => {
    if (night.rating === 'good') goodCount += 1
    else if (night.rating === 'fair') fairCount += 1
    else if (night.rating === 'poor') poorCount += 1
    if (night.wakeCount !== null) {
      wakeCountNights += 1
      wakeCountTotal += night.wakeCount
    }
    if (night.hasHalfBreakdown) {
      halfWakeNights += 1
      firstHalfWakeTotal += night.firstHalfWakeCount
      secondHalfWakeTotal += night.secondHalfWakeCount
    }
    const nap = napByDate.get(night.date)
    nightItems.push({
      ...night,
      shortDate: `${night.date.slice(5)} 晚`,
      napCount: nap ? nap.count : 0,
      napText: nap && nap.minutes > 0 ? formatDuration(nap.minutes) : ''
    })
  })
  nightItems.sort((a, b) => b.date.localeCompare(a.date))

  const recordedNights = goodCount + fairCount + poorCount
  const halfWakeSum = firstHalfWakeTotal + secondHalfWakeTotal
  const firstHalfPct = halfWakeSum > 0 ? Math.round((firstHalfWakeTotal / halfWakeSum) * 100) : 0
  const secondHalfPct = halfWakeSum > 0 ? 100 - firstHalfPct : 0
  const napDays = napByDate.size
  let napCountTotal = 0
  let napMinutesTotal = 0
  napByDate.forEach(nap => {
    napCountTotal += nap.count
    napMinutesTotal += nap.minutes
  })
  const avgNapMinutes = napDays > 0 ? Math.round(napMinutesTotal / napDays) : 0

  return {
    month,
    monthLabel: label,
    startDate,
    endDateExclusive,
    cells,
    nightItems,
    summary: {
      recordedNights,
      goodCount,
      fairCount,
      poorCount,
      goodPct: recordedNights > 0 ? Math.round((goodCount / recordedNights) * 100) : 0,
      fairPct: recordedNights > 0 ? Math.round((fairCount / recordedNights) * 100) : 0,
      poorPct: recordedNights > 0 ? Math.round((poorCount / recordedNights) * 100) : 0,
      wakeCountNights,
      avgWakeCount: wakeCountNights > 0 ? Number((wakeCountTotal / wakeCountNights).toFixed(1)) : null,
      halfWakeNights,
      firstHalfWakeTotal,
      secondHalfWakeTotal,
      avgFirstHalfWake: halfWakeNights > 0 ? Number((firstHalfWakeTotal / halfWakeNights).toFixed(1)) : null,
      avgSecondHalfWake: halfWakeNights > 0 ? Number((secondHalfWakeTotal / halfWakeNights).toFixed(1)) : null,
      firstHalfPct,
      secondHalfPct,
      napDays,
      napCountTotal,
      avgNapMinutes,
      avgNapText: napDays > 0 ? formatDuration(avgNapMinutes) : ''
    }
  }
}

function summarizeSleepTrend(records, todayStr = dateUtil.todayStr()) {
  const recentEnd = todayStr
  const recentStart = dateUtil.addDays(todayStr, -6)
  const prevEnd = dateUtil.addDays(todayStr, -7)
  const prevStart = dateUtil.addDays(todayStr, -13)

  const summarizeWindow = (start, end) => {
    const seen = new Set()
    const out = {
      total: 0,
      good: 0,
      fair: 0,
      poor: 0,
      wakeNights: 0,
      wakeTotal: 0,
      avgWake: null,
      halfWakeNights: 0,
      firstHalfTotal: 0,
      secondHalfTotal: 0,
      avgFirstHalf: null,
      avgSecondHalf: null
    }
    ;(records || []).forEach(r => {
      if (!isNightRatingRecord(r) || r.ongoing || !r.startDate) return
      if (r.startDate < start || r.startDate > end || seen.has(r.startDate)) return
      const rating = getEffectiveNightRating(r)
      if (rating !== 'good' && rating !== 'fair' && rating !== 'poor') return
      seen.add(r.startDate)
      out.total += 1
      out[rating] += 1
      const metrics = extractNightWakeMetrics(r)
      if (metrics.wakeCount !== null) {
        out.wakeNights += 1
        out.wakeTotal += metrics.wakeCount
      }
      if (metrics.hasHalfBreakdown) {
        out.halfWakeNights += 1
        out.firstHalfTotal += metrics.firstHalfWakeCount
        out.secondHalfTotal += metrics.secondHalfWakeCount
      }
    })
    if (out.wakeNights > 0) {
      out.avgWake = Number((out.wakeTotal / out.wakeNights).toFixed(1))
    }
    if (out.halfWakeNights > 0) {
      out.avgFirstHalf = Number((out.firstHalfTotal / out.halfWakeNights).toFixed(1))
      out.avgSecondHalf = Number((out.secondHalfTotal / out.halfWakeNights).toFixed(1))
    }
    return out
  }

  const recent7 = summarizeWindow(recentStart, recentEnd)
  const prev7 = summarizeWindow(prevStart, prevEnd)
  if (recent7.total === 0) {
    return { visible: false, recent7, prev7, deltaWake: null, tone: 'neutral', title: '', subtitle: '', halfSummary: '' }
  }

  let deltaWake = null
  let tone = 'neutral'
  let title = ''
  const subtitle = `近 7 晚：优 ${recent7.good} · 良 ${recent7.fair} · 差 ${recent7.poor}`
  const halfSummary = recent7.halfWakeNights > 0
    ? `前半夜均 ${recent7.avgFirstHalf} 次 · 后半夜均 ${recent7.avgSecondHalf} 次（${HALF_NIGHT_BOUNDARY} 分界，${recent7.halfWakeNights}晚）`
    : ''

  if (recent7.avgWake !== null && prev7.avgWake !== null) {
    deltaWake = Number((recent7.avgWake - prev7.avgWake).toFixed(1))
    if (deltaWake < 0) {
      tone = 'better'
      title = `近 7 晚均醒 ${recent7.avgWake} 次（较前 7 晚 ${deltaWake} 次，有改善）`
    } else if (deltaWake > 0) {
      tone = 'worse'
      title = `近 7 晚均醒 ${recent7.avgWake} 次（较前 7 晚 +${deltaWake} 次）`
    } else {
      title = `近 7 晚均醒 ${recent7.avgWake} 次（与前 7 晚持平）`
    }
  } else if (recent7.avgWake !== null) {
    tone = recent7.avgWake <= 1.5 ? 'better' : (recent7.avgWake >= 3.5 ? 'worse' : 'neutral')
    title = `近 7 晚均醒 ${recent7.avgWake} 次`
  } else {
    tone = recent7.good >= recent7.poor && recent7.good > 0 ? 'better' : (recent7.poor >= 3 ? 'worse' : 'neutral')
    title = `近 7 晚已记 ${recent7.total} 晚`
  }

  return {
    visible: true,
    recentStart,
    recentEnd,
    prevStart,
    prevEnd,
    recent7,
    prev7,
    deltaWake,
    tone,
    title,
    subtitle,
    halfSummary
  }
}

module.exports = {
  MAX_SLEEP_MINUTES,
  MAX_NIGHT_WAKE_COUNT,
  HALF_NIGHT_BOUNDARY,
  FIRST_HALF_LABEL,
  FIRST_HALF_RANGE,
  SECOND_HALF_LABEL,
  SECOND_HALF_RANGE,
  NIGHT_RATING_OPTIONS,
  NIGHT_WAKE_QUICK_OPTIONS,
  HALF_WAKE_QUICK_OPTIONS,
  NIGHT_NOTE_TAGS,
  WEEKDAY_LABELS,
  isNightRatingRecord,
  normalizeWakeCount,
  normalizeHalfWakeCounts,
  extractNightWakeMetrics,
  ratingFromWakeCount,
  nextNightRating,
  toggleNoteTag,
  getEffectiveNightRating,
  formatWakeCountText,
  formatHalfWakeCompact,
  formatHalfWakeDetail,
  formatCalendarWakeShort,
  getNightRatingMeta,
  getNightRatingForDate,
  calcDurationMinutes,
  classifySleep,
  formatDuration,
  getOngoingSleep,
  decorateRecord,
  summarizeSleepForDate,
  summarizeRecentSleep,
  summarizeSleepTrend,
  parseMonthStr,
  getMonthBounds,
  shiftMonth,
  buildSleepCalendarMonth
}
