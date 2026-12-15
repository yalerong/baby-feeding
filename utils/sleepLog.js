const dateUtil = require('./date.js')

const MAX_SLEEP_MINUTES = 24 * 60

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
    .filter(r => r && r.ongoing)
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
    .filter(r => r && !r.ongoing && r.startDate === date)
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
    items: dayRecords
  }
}

module.exports = {
  MAX_SLEEP_MINUTES,
  calcDurationMinutes,
  classifySleep,
  formatDuration,
  getOngoingSleep,
  decorateRecord,
  summarizeSleepForDate
}
