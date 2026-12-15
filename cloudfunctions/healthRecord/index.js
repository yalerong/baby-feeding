const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COLLECTION = 'health_records'
const PAGE_SIZE = 200
const MAX_RECORDS = 1000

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

function parseTemperature(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null }
  const num = Number(value)
  if (!Number.isFinite(num) || num < 34 || num > 43) {
    return { ok: false, error: '体温应在 34.0℃ ~ 43.0℃ 之间' }
  }
  return { ok: true, value: Math.round(num * 10) / 10 }
}

function normalizeText(value, maxLen) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, maxLen)
}

function normalizeSymptoms(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const list = []
  for (const item of value) {
    const clean = normalizeText(item, 20)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    list.push(clean)
    if (list.length >= 10) break
  }
  return list
}

function validateRecordData(data) {
  if (!data || typeof data !== 'object') return { ok: false, error: 'data required' }
  const date = String(data.date || '').trim()
  const time = String(data.time || '').trim()
  if (!isValidDate(date)) return { ok: false, error: '请选择有效日期' }
  if (!isValidTime(time)) return { ok: false, error: '请选择有效时间' }

  const tempRes = parseTemperature(data.temperature)
  if (!tempRes.ok) return tempRes

  const medicineName = normalizeText(data.medicineName, 40)
  const dosage = medicineName ? normalizeText(data.dosage, 40) : ''
  const symptoms = normalizeSymptoms(data.symptoms)
  const note = normalizeText(data.note, 200)

  if (tempRes.value === null && !medicineName && symptoms.length === 0 && !note) {
    return { ok: false, error: '请至少填写体温、用药、症状或备注中的一项' }
  }

  let type = 'symptom'
  if (tempRes.value !== null && tempRes.value >= 37.5) type = 'fever'
  else if (medicineName) type = 'medicine'
  else if (tempRes.value !== null) type = 'fever'

  return {
    ok: true,
    record: {
      date,
      time,
      type,
      temperature: tempRes.value,
      medicineName,
      dosage,
      symptoms,
      note
    }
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

async function addWithCollectionInit(payload) {
  try {
    return await db.collection(COLLECTION).add({ data: payload })
  } catch (err) {
    if (!isCollectionMissing(err)) throw err
    await db.createCollection(COLLECTION).catch(() => {})
    return await db.collection(COLLECTION).add({ data: payload })
  }
}

exports.main = async event => {
  const { action, familyCode, _id, data, startDate, endDateExclusive } = event || {}
  const { OPENID } = cloud.getWXContext()

  if (!familyCode || typeof familyCode !== 'string' || !familyCode.trim()) {
    return { success: false, error: 'familyCode required' }
  }
  const cleanFamily = familyCode.trim()

  try {
    if (action === 'list') {
      if (startDate && !isValidDate(startDate)) return { success: false, error: 'invalid startDate' }
      if (endDateExclusive && !isValidDate(endDateExclusive)) return { success: false, error: 'invalid endDateExclusive' }
      const records = await listRecords(cleanFamily, startDate, endDateExclusive)
      return { success: true, data: records }
    }

    if (action === 'add') {
      const checked = validateRecordData(data)
      if (!checked.ok) return { success: false, error: checked.error }
      const payload = {
        familyCode: cleanFamily,
        ...checked.record,
        createBy: OPENID || '',
        createTime: db.serverDate()
      }
      const res = await addWithCollectionInit(payload)
      return { success: true, _id: res._id }
    }

    if (action === 'update') {
      if (!_id) return { success: false, error: '_id required' }
      const checked = validateRecordData(data)
      if (!checked.ok) return { success: false, error: checked.error }
      const owned = await getOwnedRecord(_id, cleanFamily)
      if (owned.error) return { success: false, error: owned.error }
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

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
