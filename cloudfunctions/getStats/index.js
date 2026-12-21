const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const dateRange = require('./dateRange.js')

const PAGE_SIZE = 1000
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

async function fetchAll(conditions) {
  const records = []
  let cursor = null
  while (true) {
    // 按上一页末条的完整降序键续读；前面的记录增删不会令分页边界错位。
    const query = cursor ? _.and([conditions, _.or([
      { date: _.lt(cursor.date) },
      { date: cursor.date, time: _.lt(cursor.time) },
      { date: cursor.date, time: cursor.time, _id: _.lt(cursor._id) }
    ])]) : conditions
    const res = await db.collection('feeding_records')
      .where(query)
      .field({ date: true, time: true, _id: true, breastMilk: true, formula: true, waterMl: true, stool: true, solidFood: true, solidFoodGrams: true })
      .orderBy('date', 'desc')
      .orderBy('time', 'desc')
      .orderBy('_id', 'desc')
      .limit(PAGE_SIZE)
      .get()
    const batch = res.data || []
    records.push(...batch)
    if (batch.length < PAGE_SIZE) break
    const last = batch[batch.length - 1]
    if (!last._id || (cursor && cursor._id === last._id)) throw new Error('统计分页无法继续')
    cursor = last
  }
  return records
}

exports.main = async (event) => {
  const { familyCode, range } = event

  if (!familyCode) {
    return { success: false, error: 'familyCode required', stats: empty(), dailyStats: [] }
  }

  try {
    const conditions = { familyCode }

    if (range !== 'all') {
      const bounds = dateRange.getCompletedDayRange(range, formatBeijingDate(new Date()))
      if (!bounds) {
        return { success: false, error: 'invalid range', stats: empty(), dailyStats: [] }
      }
      conditions.date = _.gte(bounds.startDate).and(_.lt(bounds.endDateExclusive))
    }

    const list = await fetchAll(conditions)

    const dayMap = {}
    let totalCount = 0
    let totalMilk = 0
    let totalWaterMl = 0
    let totalBreast = 0
    let totalStool = 0
    let totalSolid = 0
    let totalSolidGrams = 0

    list.forEach(item => {
      const d = item.date
      if (!dayMap[d]) {
        dayMap[d] = { date: d, count: 0, feedingCount: 0, breast: 0, formula: 0, total: 0, waterMl: 0, stool: 0, stoolCount: 0, solidCount: 0, solidGrams: 0 }
      }
      const breastMilk = Number(item.breastMilk) || 0
      const formulaMilk = Number(item.formula) || 0
      const milkTotal = breastMilk + formulaMilk
      const hasFeeding = breastMilk > 0 || formulaMilk > 0
      if (hasFeeding) {
        dayMap[d].count += 1
        dayMap[d].feedingCount += 1
      }
      dayMap[d].breast += breastMilk
      dayMap[d].formula += formulaMilk
      dayMap[d].total += milkTotal
      if (Number.isSafeInteger(item.waterMl) && item.waterMl > 0) {
        dayMap[d].waterMl += item.waterMl
        totalWaterMl += item.waterMl
      }
      if (item.stool) {
        dayMap[d].stool += 1
        dayMap[d].stoolCount += 1
      }
      if (item.solidFood) {
        const grams = Number(item.solidFoodGrams) || 0
        dayMap[d].solidCount += 1
        dayMap[d].solidGrams += grams
        totalSolid += 1
        totalSolidGrams += grams
      }

      if (hasFeeding) totalCount += 1
      totalMilk += milkTotal
      totalBreast += breastMilk
      if (item.stool) totalStool += 1
    })

    const dailyStats = Object.values(dayMap).sort((a, b) => b.date.localeCompare(a.date))
    dailyStats.forEach(d => {
      d.ratio = d.total === 0 ? '0%' : (d.breast / d.total * 100).toFixed(1) + '%'
    })

    const ratio = totalMilk === 0 ? '0%' : (totalBreast / totalMilk * 100).toFixed(1) + '%'

    return {
      success: true,
      stats: { totalCount, totalMilk, totalWaterMl, totalBreast, totalStool, totalSolid, totalSolidGrams, ratio },
      dailyStats
    }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message, stats: empty(), dailyStats: [] }
  }
}

function empty() {
  return { totalCount: 0, totalMilk: 0, totalWaterMl: 0, totalBreast: 0, totalStool: 0, totalSolid: 0, totalSolidGrams: 0, ratio: '0%' }
}

function pad(n) {
  return String(n).padStart(2, '0')
}

function formatBeijingDate(date) {
  const bj = new Date(date.getTime() + BEIJING_OFFSET_MS)
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`
}
