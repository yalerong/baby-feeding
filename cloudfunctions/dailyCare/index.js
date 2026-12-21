const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COLLECTION = 'daily_care_records'
const FAMILIES_COLLECTION = 'families'
const FEEDING_COLLECTION = 'feeding_records'
const PAGE_SIZE = 200
const MAX_RECORDS = 1000
const MAX_HOME_ITEMS = 5
const DEFAULT_PLAN = { homeReminderEnabled: false, homeItems: ['乳果糖'] }

function isCollectionMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || code === 'DATABASE_COLLECTION_NOT_EXIST' || /collection.*not exist/i.test(text)
}

function isValidDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function isValidTime(time) {
  const match = String(time || '').match(/^(\d{2}):(\d{2})$/)
  if (!match) return false
  const h = Number(match[1])
  const m = Number(match[2])
  return h >= 0 && h <= 23 && m >= 0 && m <= 59
}

function normalizeText(value, maxLen) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, maxLen)
}

function normalizePlan(plan) {
  if (!plan || typeof plan !== 'object') {
    return { homeReminderEnabled: false, homeItems: DEFAULT_PLAN.homeItems.slice() }
  }
  const seen = new Set()
  const homeItems = []
  if (Array.isArray(plan.homeItems)) {
    for (const raw of plan.homeItems) {
      const clean = normalizeText(raw, 30)
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      homeItems.push(clean)
      if (homeItems.length >= MAX_HOME_ITEMS) break
    }
  }
  return {
    homeReminderEnabled: Boolean(plan.homeReminderEnabled),
    homeItems: homeItems.length > 0 ? homeItems : DEFAULT_PLAN.homeItems.slice()
  }
}

function validateRecordData(data) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'data required' }
  const date = normalizeText(data.date, 10)
  const time = normalizeText(data.time, 5)
  if (!isValidDate(date)) return { ok: false, error: '请选择有效日期' }
  if (!isValidTime(time)) return { ok: false, error: '请选择有效时间' }
  const itemName = normalizeText(data.itemName, 30)
  if (!itemName) return { ok: false, error: '请填写或选择调理项目名称' }
  const dosage = normalizeText(data.dosage, 30)
  const note = normalizeText(data.note, 200)
  return {
    ok: true,
    record: { date, time, itemName, dosage, note }
  }
}

async function getOwnedRecord(_id, familyCode) {
  try {
    const res = await db.collection(COLLECTION).where({ _id, familyCode }).limit(1).get()
    const record = res.data && res.data[0]
    if (!record) return { error: 'record not found' }
    return { record }
  } catch (err) {
    if (isCollectionMissing(err)) return { error: 'record not found' }
    throw err
  }
}

async function addWithCollectionInit(collectionName, payload) {
  try {
    return await db.collection(collectionName).add({ data: payload })
  } catch (err) {
    if (!isCollectionMissing(err)) throw err
    await db.createCollection(collectionName).catch(() => {})
    return await db.collection(collectionName).add({ data: payload })
  }
}

async function addCareRecord(familyCode, record, openid, requestId, first) {
  const payload = { familyCode, ...record, createBy: openid || '', createTime: db.serverDate() }
  if (requestId === undefined && !first) {
    const res = await addWithCollectionInit(COLLECTION, payload)
    return { success: true, _id: res._id }
  }
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) {
    return { success: false, error: '无效的登记编号' }
  }
  const { date, itemName } = record
  if (first) {
    // 兼容管理页补录和旧记录。两个首页同时查到空时，再由唯一 ID 防重。
    try {
      const res = await db.collection(COLLECTION).where({ familyCode, date, itemName })
        .orderBy('time', 'desc').limit(1).get()
      const existing = res.data && res.data[0]
      if (existing) return { success: true, _id: existing._id, existing }
    } catch (err) {
      if (!isCollectionMissing(err)) throw err
    }
  }
  const key = first ? [familyCode, date, itemName] : [familyCode, requestId]
  for (let slot = 0; ; slot++) {
    // 首笔记录可能被更正到其他日期或项目。并发请求仍按相同顺序选下一个 ID。
    const id = 'care_' + crypto.createHash('sha256').update(JSON.stringify([...key, slot])).digest('hex')
    try {
      await addWithCollectionInit(COLLECTION, { ...payload, _id: id, requestId })
      return { success: true, _id: id }
    } catch (err) {
      const { record: existing } = await getOwnedRecord(id, familyCode)
      if (!existing) throw err
      const same = first ? existing.date === date && existing.itemName === itemName
        : Object.keys(record).every(k => record[k] === existing[k])
      if (same) return { success: true, _id: id, existing }
      if (!first || existing.requestId === requestId) return { success: false, error: '登记内容已变化，请刷新核对' }
    }
  }
}

async function getPlan(familyCode) {
  try {
    const res = await db.collection(FAMILIES_COLLECTION).where({ familyCode }).limit(1).get()
    const doc = res.data && res.data[0]
    return normalizePlan(doc && doc.dailyCarePlan)
  } catch (err) {
    if (isCollectionMissing(err)) return normalizePlan(null)
    throw err
  }
}

async function setPlan(familyCode, nextPlan, field, previous) {
  const plan = normalizePlan(nextPlan)
  if (field && !['homeItems', 'homeReminderEnabled'].includes(field)) throw new Error('无效的设置项')
  let existing = null
  try {
    const res = await db.collection(FAMILIES_COLLECTION).where({ familyCode }).limit(1).get()
    existing = res.data && res.data[0]
  } catch (err) {
    if (!isCollectionMissing(err)) throw err
    await db.createCollection(FAMILIES_COLLECTION).catch(() => {})
  }
  async function updatePlan(id) {
    let saved
    await db.runTransaction(async tx => {
      const doc = tx.collection(FAMILIES_COLLECTION).doc(id)
      const { data } = await doc.get()
      if (!data || data.familyCode !== familyCode) throw new Error('请刷新后重试')
      const current = normalizePlan(data.dailyCarePlan)
      if (field && previous && JSON.stringify(current[field]) !== JSON.stringify(previous[field]) &&
        JSON.stringify(current[field]) !== JSON.stringify(plan[field])) {
        throw new Error('家人已修改此设置，请刷新核对')
      }
      saved = field ? { ...current, [field]: plan[field] } : plan
      await doc.update({ data: { dailyCarePlan: saved, updateTime: db.serverDate() } })
    })
    return saved
  }
  if (existing) return updatePlan(existing._id)
  const documentId = `family_${crypto.createHash('sha256').update(String(familyCode)).digest('hex')}`
  try {
    await addWithCollectionInit(FAMILIES_COLLECTION, {
      _id: documentId,
      familyCode,
      members: [],
      dailyCarePlan: plan,
      createTime: db.serverDate(),
      updateTime: db.serverDate()
    })
  } catch (err) {
    const raced = await db.collection(FAMILIES_COLLECTION).where({ _id: documentId, familyCode }).limit(1).get()
    if (!raced.data || !raced.data[0]) throw err
    return updatePlan(documentId)
  }
  return plan
}

async function listRecords(familyCode, startDate, endDateExclusive) {
  const condition = { familyCode }
  if (startDate && endDateExclusive) {
    condition.date = _.gte(startDate).and(_.lt(endDateExclusive))
  } else if (startDate) {
    condition.date = _.gte(startDate)
  } else if (endDateExclusive) {
    condition.date = _.lt(endDateExclusive)
  }

  const all = []
  let skip = 0
  try {
    while (all.length < MAX_RECORDS) {
      const res = await db.collection(COLLECTION)
        .where(condition)
        .orderBy('date', 'desc')
        .orderBy('time', 'desc')
        .orderBy('_id', 'desc')
        .skip(skip)
        .limit(PAGE_SIZE)
        .get()
      const batch = res.data || []
      all.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += batch.length
    }
    return all
  } catch (err) {
    if (isCollectionMissing(err)) return []
    throw err
  }
}

async function listStoolRecords(familyCode, startDate, endDateExclusive) {
  if (!startDate) return []
  const condition = { familyCode, stool: true }
  condition.date = endDateExclusive
    ? _.gte(startDate).and(_.lt(endDateExclusive))
    : _.gte(startDate)

  const all = []
  let skip = 0
  try {
    while (all.length < MAX_RECORDS) {
      const res = await db.collection(FEEDING_COLLECTION)
        .where(condition)
        .field({ _id: true, date: true, time: true, stoolDesc: true })
        .orderBy('date', 'desc')
        .orderBy('time', 'desc')
        .orderBy('_id', 'desc')
        .skip(skip)
        .limit(PAGE_SIZE)
        .get()
      const batch = res.data || []
      all.push(...batch)
      if (batch.length < PAGE_SIZE) break
      skip += batch.length
    }
    return all
  } catch (err) {
    if (isCollectionMissing(err)) return []
    throw err
  }
}

exports.main = async event => {
  const { action, familyCode, _id, data, startDate, endDateExclusive, stoolStartDate, stoolEndDateExclusive } = event || {}
  const { OPENID } = cloud.getWXContext()

  if (!familyCode || typeof familyCode !== 'string' || !familyCode.trim()) {
    return { success: false, error: 'familyCode required' }
  }
  const cleanFamily = familyCode.trim()

  try {
    if (action === 'list') {
      if (startDate && !isValidDate(startDate)) return { success: false, error: 'invalid startDate' }
      if (endDateExclusive && !isValidDate(endDateExclusive)) return { success: false, error: 'invalid endDateExclusive' }
      if (stoolStartDate && !isValidDate(stoolStartDate)) return { success: false, error: 'invalid stoolStartDate' }
      if (stoolEndDateExclusive && !isValidDate(stoolEndDateExclusive)) return { success: false, error: 'invalid stoolEndDateExclusive' }
      const [records, plan, stools] = await Promise.all([
        listRecords(cleanFamily, startDate, endDateExclusive),
        getPlan(cleanFamily),
        stoolStartDate ? listStoolRecords(cleanFamily, stoolStartDate, stoolEndDateExclusive) : Promise.resolve(null)
      ])
      return {
        success: true,
        data: records,
        plan,
        ...(stools !== null ? { stools } : {})
      }
    }

    if (action === 'add') {
      const checked = validateRecordData(data)
      if (!checked.ok) return { success: false, error: checked.error }
      return await addCareRecord(cleanFamily, checked.record, OPENID, event.requestId, event.first === true)
    }

    if (action === 'update') {
      if (!_id) return { success: false, error: '_id required' }
      const checked = validateRecordData(data)
      if (!checked.ok) return { success: false, error: checked.error }
      const owned = await getOwnedRecord(_id, cleanFamily)
      if (owned.error) return { success: false, error: owned.error }
      if (event.changes && event.original) {
        // 只比较和写入实际编辑的字段。项目与剂量关联，避免把旧剂量写到另一项目。
        const changes = {}
        const condition = { _id, familyCode: cleanFamily }
        for (const key of Object.keys(checked.record)) {
          if (Object.prototype.hasOwnProperty.call(event.changes, key)) {
            changes[key] = checked.record[key]
            condition[key] = event.original[key] || ''
          }
        }
        if ('dosage' in changes || 'itemName' in changes) {
          condition.itemName = event.original.itemName
          condition.dosage = event.original.dosage || ''
        }
        if (Object.keys(changes).length) {
          const result = await db.collection(COLLECTION).where(condition).update({
            data: { ...changes, updateBy: OPENID || '', updateTime: db.serverDate() }
          })
          if (!result.stats.updated) return { success: false, error: '该记录已被修改，请刷新核对' }
        }
        return { success: true, data: { ...owned.record, ...changes } }
      }
      await db.collection(COLLECTION).doc(_id).update({
        data: {
          ...checked.record,
          updateBy: OPENID || '',
          updateTime: db.serverDate()
        }
      })
      return { success: true }
    }

    if (action === 'remove') {
      if (!_id) return { success: false, error: '_id required' }
      const owned = await getOwnedRecord(_id, cleanFamily)
      if (owned.error) return { success: false, error: owned.error }
      await db.collection(COLLECTION).doc(_id).remove()
      return { success: true }
    }

    if (action === 'setPlan') {
      if (!data || typeof data !== 'object') return { success: false, error: 'data required' }
      const plan = await setPlan(cleanFamily, data, event.planField, event.previousPlan)
      return { success: true, plan }
    }

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
