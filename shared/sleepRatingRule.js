// 单一真源：夜间睡眠夜醒次数解析与优/良/差自动评级规则（由 scripts/syncShared.js 同步至 utils/ 与 cloudfunctions/sleepRecord/）
const MAX_NIGHT_WAKE_COUNT = 30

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

module.exports = {
  MAX_NIGHT_WAKE_COUNT,
  normalizeWakeCount,
  normalizeHalfWakeCounts,
  ratingFromWakeCount
}
