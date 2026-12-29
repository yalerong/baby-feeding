const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const { fetchAllRecords } = require('./fetchAll.js')
const { getReviewDocumentId } = require('./reviewId.js')

// 首页启动聚合接口：一次返回当天记录、昨日回顾、补剂状态、近 10 天建议原始记录，
// 避免启动时打多个云函数各付一次冷启动。各分块查询口径与
// getRecords / dailyReview / supplement 保持一致。

async function fetchDayRecords(familyCode, date) {
  const [records, prevRes] = await Promise.all([
    fetchAllRecords(db.collection('feeding_records'), { familyCode, date }),
    db.collection('feeding_records')
      .where({ familyCode, date: _.lt(date), total: _.gt(0) })
      .orderBy('date', 'desc')
      .orderBy('time', 'desc')
      .limit(1)
      .get()
  ])
  return { records, prevFeeding: (prevRes.data && prevRes.data[0]) || null }
}

async function fetchReview(familyCode, reviewDate) {
  if (!reviewDate) return null
  const doc = await db.collection('daily_reviews').doc(getReviewDocumentId(familyCode, reviewDate)).get().catch(() => null)
  const confirmed = !!(doc && doc.data && doc.data.confirmed)
  if (confirmed) return { date: reviewDate, confirmed: true, records: [] }
  const records = await fetchAllRecords(db.collection('feeding_records'), { familyCode, date: reviewDate })
  return { date: reviewDate, confirmed: false, records }
}

async function fetchSupplementTaken(familyCode, date, name) {
  if (!name) return null
  try {
    const res = await db.collection('supplement_records')
      .where({ familyCode, date, name })
      .count()
    return res.total > 0
  } catch (err) {
    // 集合未建（全新环境）视为未服；其它数据库错误照常抛出，避免误判为未吃补剂。
    if (isCollectionMissing(err)) return false
    throw err
  }
}

function fetchRecommendationRecords(familyCode, recommendation) {
  if (!recommendation || !recommendation.startDate || !recommendation.endDateExclusive) return null
  return fetchAllRecords(db.collection('feeding_records'), {
    familyCode,
    date: _.gte(recommendation.startDate).and(_.lt(recommendation.endDateExclusive))
  })
}

async function fetchUpcomingVaccines(familyCode, vaccineAlertUntil) {
  if (!vaccineAlertUntil) return null
  try {
    const res = await db.collection('vaccine_records')
      .where({ familyCode, status: 'planned', plannedDate: _.lte(vaccineAlertUntil) })
      .orderBy('plannedDate', 'asc')
      .limit(200)
      .get()
    return (res.data || []).map(item => ({
      _id: item._id,
      vaccineName: item.vaccineName,
      dose: item.dose,
      plannedDate: item.plannedDate,
      status: item.status
    }))
  } catch (err) {
    // 疫苗提醒是首页辅助信息，集合未建或查询失败时不阻塞今日记录加载。
    console.error(err)
    return null
  }
}

async function fetchRecentHealth(familyCode, recentHealthSince) {
  if (!recentHealthSince) return null
  try {
    const records = await fetchAllRecords(db.collection('health_records'), {
      familyCode,
      date: _.gte(recentHealthSince)
    })
    return records.map(item => ({
      _id: item._id,
      date: item.date,
      time: item.time,
      temperature: item.temperature,
      medicineName: item.medicineName,
      dosage: item.dosage
    }))
  } catch (err) {
    // 发热/用药横幅是首页辅助信息，集合未建时不刷错误日志，查询失败时不阻塞今日记录加载。
    if (!isCollectionMissing(err)) console.error(err)
    return null
  }
}

function addDaysUtc(dateStr, days) {
  const parts = String(dateStr || '').split('-').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) return ''
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days))
  return dt.toISOString().slice(0, 10)
}

function isCollectionMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || code === 'DATABASE_COLLECTION_NOT_EXIST' || /collection.*not exist/i.test(text)
}

function normalizeDailyCareItems(items) {
  const seen = new Set()
  const out = []
  if (Array.isArray(items)) {
    for (const raw of items) {
      const clean = String(raw == null ? '' : raw).trim().slice(0, 30)
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      out.push(clean)
      if (out.length >= 5) break
    }
  }
  return out.length > 0 ? out : ['乳果糖']
}

async function fetchDailyCare(familyCode, dailyCareDate) {
  if (!dailyCareDate) return null
  try {
    let plan = { homeReminderEnabled: false, homeItems: ['乳果糖'] }
    try {
      const famRes = await db.collection('families').where({ familyCode }).limit(1).get()
      const rawPlan = famRes.data && famRes.data[0] && famRes.data[0].dailyCarePlan
      if (rawPlan && typeof rawPlan === 'object') {
        plan = {
          homeReminderEnabled: Boolean(rawPlan.homeReminderEnabled),
          homeItems: normalizeDailyCareItems(rawPlan.homeItems)
        }
      }
    } catch (err) {
      if (!isCollectionMissing(err)) throw err
    }
    if (!plan.homeReminderEnabled) {
      return { plan, todayRecords: [], recentRecords: [] }
    }
    const since = addDaysUtc(dailyCareDate, -29) || dailyCareDate
    let recent = []
    try {
      recent = await fetchAllRecords(db.collection('daily_care_records'), {
        familyCode,
        date: _.gte(since).and(_.lte(dailyCareDate))
      })
      // 近期没有记录时，每个启用项目最多补读一条真实历史，不假设上次剂量。
      const missing = plan.homeItems.filter(name => !recent.some(r => r.itemName === name))
      const older = await Promise.all(missing.map(itemName =>
        db.collection('daily_care_records')
          .where({ familyCode, itemName, date: _.lt(since) })
          .orderBy('date', 'desc').orderBy('time', 'desc').orderBy('_id', 'desc')
          .limit(1).get()
      ))
      older.forEach(res => {
        if (res.data && res.data[0]) recent.push(res.data[0])
      })
    } catch (err) {
      if (!isCollectionMissing(err)) throw err
    }
    const slim = recent.map(item => ({
      _id: item._id,
      date: item.date,
      time: item.time,
      itemName: item.itemName,
      dosage: item.dosage || ''
    }))
    return {
      plan,
      todayRecords: slim.filter(item => item.date === dailyCareDate),
      recentRecords: slim
    }
  } catch (err) {
    console.error(err)
    return null
  }
}

exports.main = async event => {
  const { familyCode, date, reviewDate, supplementName, recommendation, vaccineAlertUntil, recentHealthSince, dailyCareDate } = event
  if (!familyCode || !date) return { success: false, error: 'familyCode/date required' }

  try {
    const [day, review, supplementTaken, recommendationRecords, upcomingVaccines, recentHealthRecords, dailyCare] = await Promise.all([
      fetchDayRecords(familyCode, date),
      fetchReview(familyCode, reviewDate),
      fetchSupplementTaken(familyCode, date, supplementName),
      fetchRecommendationRecords(familyCode, recommendation),
      fetchUpcomingVaccines(familyCode, vaccineAlertUntil),
      fetchRecentHealth(familyCode, recentHealthSince),
      fetchDailyCare(familyCode, dailyCareDate)
    ])
    return {
      success: true,
      records: day.records,
      prevFeeding: day.prevFeeding,
      review,
      supplementTaken,
      recommendationRecords,
      upcomingVaccines,
      recentHealthRecords,
      dailyCare
    }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
