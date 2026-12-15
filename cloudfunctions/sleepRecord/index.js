const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COLLECTION = 'sleep_records'
const PAGE_SIZE = 200
const MAX_RECORDS = 1000
const MAX_SLEEP_MINUTES = 24 * 60
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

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

function toBeijingMs(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const [hh, mm] = timeStr.split(':').map(Number)
  return Date.UTC(y, m - 1, d, hh, mm, 0) - BEIJING_OFFSET_MS
}

function calcDurationMinutes(startDate, startTime, endDate, endTime) {
  return Math.round((toBeijingMs(endDate, endTime) - toBeijingMs(startDate, startTime)) / 60000)
}

function normalizeNote(value) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, 200)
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

async function addWithCollectionInit(payload) {
  try {
    return await db.collection(COLLECTION).add({ data: payload })
  } catch (err) {
    if (!isCollectionMissing(err)) throw err
    await db.createCollection(COLLECTION).catch(() => {})
    return await db.collection(COLLECTION).add({ data: payload })
  }
}

async function listRecords(familyCode, startDate, endDateExclusive) {
  const condition = { familyCode }
  if (startDate && endDateExclusive) {
    condition.startDate = _.gte(startDate).and(_.lt(endDateExclusive))
  } else if (startDate) {
    condition.startDate = _.gte(startDate)
  } else if (endDateExclusive) {
    condition.startDate = _.lt(endDateExclusive)
  }

  try {
    const [paged, ongoingRes] = await Promise.all([
      (async () => {
        const all = []
        let skip = 0
        while (all.length < MAX_RECORDS) {
          const res = await db.collection(COLLECTION)
            .where(condition)
            .orderBy('startDate', 'desc')
            .orderBy('startTime', 'desc')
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
      })(),
      db.collection(COLLECTION)
        .where({ familyCode, ongoing: true })
        .orderBy('startDate', 'desc')
        .orderBy('startTime', 'desc')
        .limit(5)
        .get()
    ])
    const seen = new Set(paged.map(r => r._id))
    const ongoingExtra = (ongoingRes.data || []).filter(r => !seen.has(r._id))
    return [...ongoingExtra, ...paged]
  } catch (err) {
    if (isCollectionMissing(err)) return []
    throw err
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

    if (action === 'start') {
      if (!data || !isValidDate(data.startDate) || !isValidTime(data.startTime)) {
        return { success: false, error: '请选择有效的入睡日期与时间' }
      }
      let ongoingExisting = null
      try {
        const check = await db.collection(COLLECTION).where({ familyCode: cleanFamily, ongoing: true }).limit(1).get()
        ongoingExisting = check.data && check.data[0]
      } catch (err) {
        if (!isCollectionMissing(err)) throw err
      }
      if (ongoingExisting) {
        return { success: false, error: '当前已有进行中的睡眠记录，请先点“已醒来”结束', existing: ongoingExisting }
      }
      const payload = {
        familyCode: cleanFamily,
        startDate: data.startDate,
        startTime: data.startTime,
        endDate: '',
        endTime: '',
        durationMinutes: 0,
        ongoing: true,
        note: normalizeNote(data.note),
        createBy: OPENID || '',
        createTime: db.serverDate()
      }
      const res = await addWithCollectionInit(payload)
      return { success: true, _id: res._id }
    }

    if (action === 'stop') {
      if (!_id) return { success: false, error: '_id required' }
      if (!data || !isValidDate(data.endDate) || !isValidTime(data.endTime)) {
        return { success: false, error: '请选择有效的醒来日期与时间' }
      }
      const owned = await getOwnedRecord(_id, cleanFamily)
      if (owned.error) return { success: false, error: owned.error }
      const record = owned.record
      if (!record.ongoing) return { success: false, error: '该睡眠记录已结束' }
      const durationMinutes = calcDurationMinutes(record.startDate, record.startTime, data.endDate, data.endTime)
      if (durationMinutes < 0) return { success: false, error: '醒来时间不能早于入睡时间' }
      if (durationMinutes > MAX_SLEEP_MINUTES) return { success: false, error: '单次睡眠时长不能超过 24 小时，请改用编辑修正' }
      const updatePayload = {
        endDate: data.endDate,
        endTime: data.endTime,
        durationMinutes,
        ongoing: false,
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
      if (data.note !== undefined) updatePayload.note = normalizeNote(data.note)
      await db.collection(COLLECTION).doc(_id).update({ data: updatePayload })
      return { success: true, durationMinutes }
    }

    if (action === 'add') {
      if (!data || !isValidDate(data.startDate) || !isValidTime(data.startTime) ||
          !isValidDate(data.endDate) || !isValidTime(data.endTime)) {
        return { success: false, error: '请填写完整的入睡与醒来时间' }
      }
      const durationMinutes = calcDurationMinutes(data.startDate, data.startTime, data.endDate, data.endTime)
      if (durationMinutes < 1) return { success: false, error: '醒来时间必须晚于入睡时间' }
      if (durationMinutes > MAX_SLEEP_MINUTES) return { success: false, error: '单次睡眠时长不能超过 24 小时' }
      const payload = {
        familyCode: cleanFamily,
        startDate: data.startDate,
        startTime: data.startTime,
        endDate: data.endDate,
        endTime: data.endTime,
        durationMinutes,
        ongoing: false,
        note: normalizeNote(data.note),
        createBy: OPENID || '',
        createTime: db.serverDate()
      }
      const res = await addWithCollectionInit(payload)
      return { success: true, _id: res._id, durationMinutes }
    }

    if (action === 'update') {
      if (!_id || !data) return { success: false, error: '_id/data required' }
      if (!isValidDate(data.startDate) || !isValidTime(data.startTime)) {
        return { success: false, error: '请选择有效的入睡时间' }
      }
      const owned = await getOwnedRecord(_id, cleanFamily)
      if (owned.error) return { success: false, error: owned.error }
      const wantsCompleted = !owned.record.ongoing || Boolean(data.endDate || data.endTime)
      const updatePayload = {
        startDate: data.startDate,
        startTime: data.startTime,
        note: normalizeNote(data.note),
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
      if (wantsCompleted) {
        if (!isValidDate(data.endDate) || !isValidTime(data.endTime)) {
          return { success: false, error: '请选择有效的醒来时间' }
        }
        const durationMinutes = calcDurationMinutes(data.startDate, data.startTime, data.endDate, data.endTime)
        const minDuration = owned.record.ongoing ? 0 : 1
        if (durationMinutes < minDuration) return { success: false, error: '醒来时间必须晚于入睡时间' }
        if (durationMinutes > MAX_SLEEP_MINUTES) return { success: false, error: '单次睡眠时长不能超过 24 小时' }
        updatePayload.endDate = data.endDate
        updatePayload.endTime = data.endTime
        updatePayload.durationMinutes = durationMinutes
        updatePayload.ongoing = false
      }
      await db.collection(COLLECTION).doc(_id).update({ data: updatePayload })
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
