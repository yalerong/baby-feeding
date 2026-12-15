const dateUtil = require('./date.js')

const ALERT_WINDOW_DAYS = 7

function buildVaccineAlert(records, today) {
  if (!Array.isArray(records) || !today) {
    return { visible: false, overdueCount: 0, upcomingCount: 0, totalCount: 0, title: '', desc: '' }
  }
  const until = dateUtil.addDays(today, ALERT_WINDOW_DAYS)
  const items = records
    .filter(item => item && item.status === 'planned' && item.plannedDate && item.plannedDate <= until)
    .slice()
    .sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || (Number(a.dose) || 0) - (Number(b.dose) || 0))
  if (items.length === 0) {
    return { visible: false, overdueCount: 0, upcomingCount: 0, totalCount: 0, title: '', desc: '' }
  }
  const overdue = items.filter(item => item.plannedDate < today)
  const upcoming = items.filter(item => item.plannedDate >= today)
  const next = items[0]
  const doseText = `${next.vaccineName || '疫苗'} 第${Number(next.dose) || 1}剂`
  let whenText = ''
  if (next.plannedDate < today) {
    const daysOverdue = Math.max(1, dateUtil.daysBetween(next.plannedDate, today) - 1)
    whenText = `已逾期 ${daysOverdue} 天（原预计 ${next.plannedDate}）`
  } else if (next.plannedDate === today) {
    whenText = '今天预计接种'
  } else {
    const daysLeft = Math.max(1, dateUtil.daysBetween(today, next.plannedDate) - 1)
    whenText = `${daysLeft} 天后预计接种（${next.plannedDate}）`
  }
  const extra = items.length > 1 ? ` · 另有 ${items.length - 1} 剂临近` : ''
  const title = overdue.length > 0 ? `💉 疫苗已逾期（${overdue.length} 剂）` : '💉 近期疫苗提醒'
  return {
    visible: true,
    overdueCount: overdue.length,
    upcomingCount: upcoming.length,
    totalCount: items.length,
    isOverdue: overdue.length > 0,
    title,
    desc: `${doseText}：${whenText}${extra}`
  }
}

module.exports = { ALERT_WINDOW_DAYS, buildVaccineAlert }
