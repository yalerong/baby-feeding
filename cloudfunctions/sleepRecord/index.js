const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COLLECTION = 'sleep_records'
const PAGE_SIZE = 200
const MAX_RECORDS = 1000
const MAX_SLEEP_MINUTES = 24 * 60
const MAX_NIGHT_WAKE_COUNT = 30
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const NIGHT_RATINGS = ['good', 'fair', 'poor']

function parseWakeCount(value) {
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

function ratingFromWakeCount(wakeCount, firstHalfWakeCount, secondHalfWakeCount) {
  if (Number.isInteger(firstHalfWakeCount) && Number.isInteger(secondHalfWakeCount)) {
    if (wakeCount <= 1) return 'good'
    if (wakeCount <= 3 && firstHalfWakeCount <= 2 && secondHalfWakeCount <= 2) return 'fair'
    return 'poor'
  }
  if (wakeCount <= 1) return 'good'
  if (wakeCount <= 3) return 'fair'
  return 'poor'
}

function ongoingDocId(familyCode) {
  return `sleep_ongoing_${crypto.createHash('sha256').update(String(familyCode)).digest('hex')}`
}

function nightRatingDocId(familyCode, date) {
  return `sleep_night_${crypto.createHash('sha256').update(JSON.stringify([String(familyCode), String(date)])).digest('hex')}`
}

function isCollectionMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || code === 'DATABASE_COLLECTION_NOT_EXIST' || /collection.*not exist/i.test(text)
}

function isDocMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502002 || code === 'DATABASE_DOCUMENT_NOT_EXIST' || /document.*not exist|cannot find document|not found/i.test(text)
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

async function setDocWithCollectionInit(docId, payload) {
  try {
    return await db.collection(COLLECTION).doc(docId).set({ data: payload })
  } catch (err) {
    if (!isCollectionMissing(err)) throw err
    await db.createCollection(COLLECTION).catch(() => {})
    return await db.collection(COLLECTION).doc(docId).set({ data: payload })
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

async function completeOngoingAtomic({ _id, familyCode, instanceId, startDate, startTime, endDate, endTime, note, openid }) {
  const activeId = ongoingDocId(familyCode)
  let outcome = null
  await db.runTransaction(async transaction => {
    let current = null
    try {
      const res = await transaction.collection(COLLECTION).doc(_id).get()
      current = res && res.data
    } catch (err) {
      if (isDocMissing(err) || isCollectionMissing(err)) {
        outcome = { success: false, error: 'record not found' }
        return
      }
      throw err
    }
    if (!current || current.familyCode !== familyCode) {
      outcome = { success: false, error: 'record not found' }
      return
    }
    if (!current.ongoing) {
      outcome = { success: false, error: '该睡眠记录已结束' }
      return
    }
    if (current.instanceId && current.instanceId !== instanceId) {
      outcome = { success: false, error: '该睡眠计时已变化，请刷新后重试' }
      return
    }
    const finalStartDate = startDate || current.startDate
    const finalStartTime = startTime || current.startTime
    const durationMinutes = calcDurationMinutes(finalStartDate, finalStartTime, endDate, endTime)
    if (durationMinutes < 0) {
      outcome = { success: false, error: '醒来时间不能早于入睡时间' }
      return
    }
    if (durationMinutes > MAX_SLEEP_MINUTES) {
      outcome = { success: false, error: '单次睡眠时长不能超过 24 小时，请改用编辑修正' }
      return
    }
    const finalNote = note !== undefined ? normalizeNote(note) : (current.note || '')
    if (_id === activeId) {
      const completed = {
        familyCode,
        startDate: finalStartDate,
        startTime: finalStartTime,
        endDate,
        endTime,
        durationMinutes,
        ongoing: false,
        note: finalNote,
        createBy: current.createBy || openid || '',
        createTime: current.createTime || db.serverDate(),
        updateBy: openid || '',
        updateTime: db.serverDate()
      }
      const added = await transaction.collection(COLLECTION).add({ data: completed })
      await transaction.collection(COLLECTION).doc(_id).remove()
      outcome = { success: true, _id: added._id, durationMinutes }
    } else {
      await transaction.collection(COLLECTION).doc(_id).update({
        data: {
          startDate: finalStartDate,
          startTime: finalStartTime,
          endDate,
          endTime,
          durationMinutes,
          ongoing: false,
          note: finalNote,
          updateBy: openid || '',
          updateTime: db.serverDate()
        }
      })
      outcome = { success: true, _id, durationMinutes }
    }
  })
  return outcome || { success: false, error: 'record not found' }
}

async function mutateOngoingAtomic({ _id, familyCode, instanceId, mode, updateData }) {
  let outcome = null
  await db.runTransaction(async transaction => {
    let current = null
    try {
      const res = await transaction.collection(COLLECTION).doc(_id).get()
      current = res && res.data
    } catch (err) {
      if (isDocMissing(err) || isCollectionMissing(err)) {
        outcome = { success: false, error: 'record not found' }
        return
      }
      throw err
    }
    if (!current || current.familyCode !== familyCode) {
      outcome = { success: false, error: 'record not found' }
      return
    }
    if (current.instanceId && current.instanceId !== instanceId) {
      outcome = { success: false, error: '该睡眠计时已变化，请刷新后重试' }
      return
    }
    if (mode === 'remove') {
      await transaction.collection(COLLECTION).doc(_id).remove()
    } else {
      if (!current.ongoing) {
        outcome = { success: false, error: '该睡眠记录已结束' }
        return
      }
      await transaction.collection(COLLECTION).doc(_id).update({ data: updateData })
    }
    outcome = { success: true }
  })
  return outcome || { success: false, error: 'record not found' }
}

exports.main = async event => {
  const { action, familyCode, _id, instanceId, data, startDate, endDateExclusive } = event || {}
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
      const activeId = ongoingDocId(cleanFamily)
      const newInstanceId = crypto.randomBytes(12).toString('hex')
      const payload = {
        _id: activeId,
        instanceId: newInstanceId,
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
      try {
        const res = await addWithCollectionInit(payload)
        return { success: true, _id: res._id || activeId, instanceId: newInstanceId }
      } catch (err) {
        const existingRes = await db.collection(COLLECTION)
          .where({ _id: activeId, familyCode: cleanFamily })
          .limit(1)
          .get()
          .catch(() => null)
        const existing = existingRes && existingRes.data && existingRes.data[0]
        if (existing) {
          return { success: false, error: '当前已有进行中的睡眠记录，请先点“已醒来”结束', existing }
        }
        throw err
      }
    }

    if (action === 'stop') {
      if (!_id) return { success: false, error: '_id required' }
      if (!data || !isValidDate(data.endDate) || !isValidTime(data.endTime)) {
        return { success: false, error: '请选择有效的醒来日期与时间' }
      }
      return await completeOngoingAtomic({
        _id,
        familyCode: cleanFamily,
        instanceId,
        endDate: data.endDate,
        endTime: data.endTime,
        note: data.note,
        openid: OPENID
      })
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
      if (owned.record.recordType === 'night_rating') {
        return { success: false, error: '夜间睡眠评级请直接使用评级卡片修改' }
      }
      const wantsCompleted = !owned.record.ongoing || Boolean(data.endDate || data.endTime)
      if (owned.record.ongoing && wantsCompleted) {
        if (!isValidDate(data.endDate) || !isValidTime(data.endTime)) {
          return { success: false, error: '请选择有效的醒来时间' }
        }
        return await completeOngoingAtomic({
          _id,
          familyCode: cleanFamily,
          instanceId,
          startDate: data.startDate,
          startTime: data.startTime,
          endDate: data.endDate,
          endTime: data.endTime,
          note: data.note,
          openid: OPENID
        })
      }
      const updatePayload = {
        startDate: data.startDate,
        startTime: data.startTime,
        note: normalizeNote(data.note),
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
      if (owned.record.ongoing) {
        return await mutateOngoingAtomic({
          _id,
          familyCode: cleanFamily,
          instanceId,
          mode: 'update',
          updateData: updatePayload
        })
      }
      if (wantsCompleted) {
        if (!isValidDate(data.endDate) || !isValidTime(data.endTime)) {
          return { success: false, error: '请选择有效的醒来时间' }
        }
        const durationMinutes = calcDurationMinutes(data.startDate, data.startTime, data.endDate, data.endTime)
        if (durationMinutes < 1) return { success: false, error: '醒来时间必须晚于入睡时间' }
        if (durationMinutes > MAX_SLEEP_MINUTES) return { success: false, error: '单次睡眠时长不能超过 24 小时' }
        updatePayload.endDate = data.endDate
        updatePayload.endTime = data.endTime
        updatePayload.durationMinutes = durationMinutes
        updatePayload.ongoing = false
      }
      await db.collection(COLLECTION).doc(_id).update({ data: updatePayload })
      return { success: true }
    }

    if (action === 'setNightRating' || action === 'createNightRating') {
      if (!data || !isValidDate(data.date)) {
        return { success: false, error: '请选择有效日期' }
      }
      const isNoteOnly = action === 'setNightRating' && Boolean(data.noteOnly)
      const hasFirstHalf = data.firstHalfWakeCount !== undefined && data.firstHalfWakeCount !== null && data.firstHalfWakeCount !== ''
      const hasSecondHalf = data.secondHalfWakeCount !== undefined && data.secondHalfWakeCount !== null && data.secondHalfWakeCount !== ''
      const hasAnyHalf = hasFirstHalf || hasSecondHalf
      const hasWakeInput = data.wakeCount !== undefined && data.wakeCount !== null && data.wakeCount !== ''
      let wakeCount = null
      let firstHalfWakeCount = null
      let secondHalfWakeCount = null
      let rating = ''
      let ratingManual = false

      if (isNoteOnly) {
        if (typeof data.note !== 'string') return { success: false, error: '请提供备注内容' }
        if (data.rating !== undefined && !NIGHT_RATINGS.includes(data.rating)) {
          return { success: false, error: '请选择有效的夜间睡眠评级（优/良/差）' }
        }
      } else if (hasAnyHalf) {
        if (!hasFirstHalf || !hasSecondHalf) {
          return { success: false, error: '请同时填写前半夜与后半夜夜醒次数' }
        }
        firstHalfWakeCount = parseWakeCount(data.firstHalfWakeCount)
        secondHalfWakeCount = parseWakeCount(data.secondHalfWakeCount)
        if (firstHalfWakeCount === null || secondHalfWakeCount === null) {
          return { success: false, error: `前半夜/后半夜夜醒次数需为 0–${MAX_NIGHT_WAKE_COUNT} 的整数` }
        }
        const halfSum = firstHalfWakeCount + secondHalfWakeCount
        if (halfSum > MAX_NIGHT_WAKE_COUNT) {
          return { success: false, error: `夜醒总次数不能超过 ${MAX_NIGHT_WAKE_COUNT} 次` }
        }
        if (hasWakeInput) {
          const parsedWake = parseWakeCount(data.wakeCount)
          if (parsedWake === null || parsedWake !== halfSum) {
            return { success: false, error: '总夜醒次数与前/后半夜之和不一致' }
          }
        }
        wakeCount = halfSum
        const autoRating = ratingFromWakeCount(wakeCount, firstHalfWakeCount, secondHalfWakeCount)
        if (data.ratingManual === true && NIGHT_RATINGS.includes(data.rating) && data.rating !== autoRating) {
          rating = data.rating
          ratingManual = true
        } else {
          rating = autoRating
          ratingManual = false
        }
      } else if (hasWakeInput) {
        wakeCount = parseWakeCount(data.wakeCount)
        if (wakeCount === null) {
          return { success: false, error: `夜醒次数需为 0–${MAX_NIGHT_WAKE_COUNT} 的整数` }
        }
        const autoRating = ratingFromWakeCount(wakeCount)
        if (data.ratingManual === true && NIGHT_RATINGS.includes(data.rating) && data.rating !== autoRating) {
          rating = data.rating
          ratingManual = true
        } else {
          rating = autoRating
          ratingManual = false
        }
      } else {
        if (!NIGHT_RATINGS.includes(data.rating)) {
          return { success: false, error: '请填写有效的夜醒次数（0–30）或睡眠评级' }
        }
        rating = data.rating
      }

      const docId = nightRatingDocId(cleanFamily, data.date)
      const record = {
        familyCode: cleanFamily,
        recordType: 'night_rating',
        startDate: data.date,
        startTime: '',
        endDate: '',
        endTime: '',
        durationMinutes: 0,
        ongoing: false,
        rating,
        ratingManual,
        wakeCount,
        firstHalfWakeCount,
        secondHalfWakeCount,
        note: normalizeNote(data.note),
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
      if (action === 'createNightRating') {
        // 首页只补空缺，同一家庭同一天由唯一文档 ID 保证先写入的评级不会被覆盖。
        try {
          await addWithCollectionInit({ ...record, _id: docId })
        } catch (err) {
          const existing = await getOwnedRecord(docId, cleanFamily)
          if (!existing.record) throw err
          return { success: false, error: '昨晚睡眠已记录', existing: existing.record }
        }
      } else if (isNoteOnly || data.note === undefined) {
        // 只写本次修改的字段，另一位家人改过的备注或夜醒次数仍以数据库为准。
        const { record: current } = await getOwnedRecord(docId, cleanFamily)
        if (!current) {
          if (isNoteOnly) return { success: false, error: '评级已清除，请刷新后重试' }
          try {
            await addWithCollectionInit({ ...record, _id: docId })
          } catch (err) {
            const { record: raced } = await getOwnedRecord(docId, cleanFamily)
            if (!raced) throw err
            const patch = {
              rating: record.rating,
              ratingManual: record.ratingManual,
              wakeCount: record.wakeCount,
              firstHalfWakeCount: record.firstHalfWakeCount,
              secondHalfWakeCount: record.secondHalfWakeCount
            }
            await db.collection(COLLECTION).doc(docId).update({
              data: { ...patch, updateBy: record.updateBy, updateTime: record.updateTime }
            })
            return { success: true, _id: docId, data: { ...raced, ...patch } }
          }
        } else {
          const patch = isNoteOnly
            ? { note: record.note }
            : {
                rating: record.rating,
                ratingManual: record.ratingManual,
                wakeCount: record.wakeCount,
                firstHalfWakeCount: record.firstHalfWakeCount,
                secondHalfWakeCount: record.secondHalfWakeCount
              }
          await db.collection(COLLECTION).doc(docId).update({
            data: { ...patch, updateBy: record.updateBy, updateTime: record.updateTime }
          })
          return { success: true, _id: docId, data: { ...current, ...patch } }
        }
      } else {
        await setDocWithCollectionInit(docId, record)
      }
      return { success: true, _id: docId, data: { _id: docId, ...record } }
    }

    if (action === 'clearNightRating') {
      if (!data || !isValidDate(data.date)) {
        return { success: false, error: '请选择有效日期' }
      }
      const docId = nightRatingDocId(cleanFamily, data.date)
      const owned = await getOwnedRecord(docId, cleanFamily)
      if (owned.error) {
        return owned.error === 'record not found' ? { success: true } : { success: false, error: owned.error }
      }
      await db.collection(COLLECTION).doc(docId).remove()
      return { success: true }
    }

    if (action === 'remove') {
      if (!_id) return { success: false, error: '_id required' }
      if (_id === ongoingDocId(cleanFamily) || instanceId) {
        return await mutateOngoingAtomic({
          _id,
          familyCode: cleanFamily,
          instanceId,
          mode: 'remove'
        })
      }
      const owned = await getOwnedRecord(_id, cleanFamily)
      if (owned.error) return { success: false, error: owned.error }
      if (owned.record.recordType === 'night_rating') {
        return { success: false, error: '夜间睡眠评级请直接使用评级卡片修改' }
      }
      await db.collection(COLLECTION).doc(_id).remove()
      return { success: true }
    }

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
