const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const maintenance = require('./maintenance.js')
const crypto = require('crypto')

const MAX_ITEMS = 200

function vaccineKey(record) {
  return JSON.stringify([record.vaccineName, record.category || '', Number(record.dose) || 1])
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00.000Z')
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function addDays(dateStr, days) {
  if (!isValidDate(dateStr)) return ''
  const parts = dateStr.split('-').map(Number)
  const next = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days))
  return next.toISOString().slice(0, 10)
}

async function fetchAllForFamily(familyCode) {
  const all = []
  for (let offset = 0; ; offset += MAX_ITEMS) {
    const page = await db.collection('vaccine_records').where({ familyCode })
      .orderBy('_id', 'asc').skip(offset).limit(MAX_ITEMS).get()
    const batch = page.data || []
    all.push(...batch)
    if (batch.length < MAX_ITEMS) break
  }
  return all
}

async function getOwnedRecord(_id, familyCode) {
  const existing = await db.collection('vaccine_records').doc(_id).get().catch(() => null)
  if (!existing || !existing.data) {
    return { error: 'record not found' }
  }
  if (existing.data.familyCode !== familyCode) {
    return { error: 'familyCode mismatch' }
  }
  return { record: existing.data }
}

exports.main = async (event) => {
  const { action, familyCode, records, _id, record, data } = event
  const { OPENID } = cloud.getWXContext()

  if (!familyCode) {
    return { success: false, error: 'familyCode required' }
  }

  try {
    if (action === 'init') {
      if (!Array.isArray(records) || records.length === 0) {
        return { success: false, error: 'records required' }
      }
      if (records.length > MAX_ITEMS) {
        return { success: false, error: `too many records (max ${MAX_ITEMS})` }
      }
      const now = db.serverDate()
      const docs = records.map(r => ({
        familyCode,
        vaccineName: r.vaccineName,
        category: r.category,
        dose: Number(r.dose) || 1,
        plannedDate: r.plannedDate,
        actualDate: r.actualDate || '',
        status: r.status || 'planned',
        isCustomPlanned: Boolean(r.isCustomPlanned),
        note: r.note || '',
        createBy: OPENID || '',
        createTime: now
      }))
      // 保留旧版随机 ID 记录及家长填写的接种信息；新初始化使用固定 ID 抵御双手机并发。
      const existingKeys = new Set((await fetchAllForFamily(familyCode)).map(vaccineKey))
      const results = await Promise.all(docs.map(async item => {
        const key = vaccineKey(item)
        if (existingKeys.has(key)) return false
        const documentId = 'vaccine-' + crypto.createHash('sha256').update(JSON.stringify([familyCode, key])).digest('hex')
        try {
          await db.collection('vaccine_records').add({ data: { _id: documentId, ...item } })
          return true
        } catch (err) {
          const raced = await db.collection('vaccine_records').doc(documentId).get().catch(() => null)
          if (raced && raced.data && raced.data.familyCode === familyCode && vaccineKey(raced.data) === key) return false
          throw err
        }
      }))
      return { success: true, count: results.filter(Boolean).length }
    }

    // 修改出生日期时仅重算未接种且非手动调整的预设剂次，保留已接种记录、备注与自定义疫苗。
    if (action === 'recalculatePlanned') {
      if (!Array.isArray(records) || records.length === 0) {
        return { success: false, error: 'records required' }
      }
      if (records.length > MAX_ITEMS) {
        return { success: false, error: `too many records (max ${MAX_ITEMS})` }
      }
      const scheduleByGroup = new Map()
      const seenSpecs = new Set()
      for (const r of records) {
        if (!r || !r.vaccineName || !r.category || r.category === '自定义' || !isValidDate(r.plannedDate)) {
          return { success: false, error: 'valid preset records required' }
        }
        const dose = Number(r.dose)
        if (!Number.isInteger(dose) || dose < 1) {
          return { success: false, error: 'positive integer dose required' }
        }
        const intervalDays = r.intervalDays === undefined ? 0 : Number(r.intervalDays)
        if (!Number.isInteger(intervalDays) || intervalDays < 0) {
          return { success: false, error: 'non-negative integer intervalDays required' }
        }
        const specKey = vaccineKey({ vaccineName: r.vaccineName, category: r.category, dose })
        if (seenSpecs.has(specKey)) {
          return { success: false, error: 'duplicate preset dose' }
        }
        seenSpecs.add(specKey)
        const groupKey = JSON.stringify([r.vaccineName, r.category])
        if (!scheduleByGroup.has(groupKey)) scheduleByGroup.set(groupKey, [])
        scheduleByGroup.get(groupKey).push({
          vaccineName: r.vaccineName,
          category: r.category,
          dose,
          plannedDate: r.plannedDate,
          intervalDays
        })
      }

      const existing = await fetchAllForFamily(familyCode)
      const byKey = new Map()
      existing.forEach(item => {
        const key = vaccineKey(item)
        if (!byKey.has(key)) byKey.set(key, [])
        byKey.get(key).push(item)
      })

      const updates = []
      scheduleByGroup.forEach(group => {
        group.sort((a, b) => a.dose - b.dose)
        let previousDate = ''
        group.forEach(spec => {
          const matches = byKey.get(vaccineKey(spec)) || []
          if (matches.length === 0) return
          let anchorDate = ''
          matches.forEach(record => {
            let plannedDate = record.plannedDate
            const locked = record.status === 'completed' || Boolean(record.actualDate) || Boolean(record.isCustomPlanned)
            if (!locked) {
              const intervalDate = previousDate && spec.intervalDays > 0 ? addDays(previousDate, spec.intervalDays) : spec.plannedDate
              plannedDate = intervalDate && intervalDate > spec.plannedDate ? intervalDate : spec.plannedDate
              if (plannedDate !== record.plannedDate) {
                updates.push({ _id: record._id, plannedDate })
              }
            }
            const effective = record.actualDate || plannedDate
            if (effective && (!anchorDate || effective > anchorDate)) anchorDate = effective
          })
          if (anchorDate) previousDate = anchorDate
        })
      })

      const now = db.serverDate()
      await Promise.all(updates.map(item =>
        db.collection('vaccine_records').doc(item._id).update({
          data: {
            plannedDate: item.plannedDate,
            updateBy: OPENID || '',
            updateTime: now
          }
        })
      ))
      return { success: true, count: updates.length }
    }

    if (action === 'clear') {
      const count = await maintenance.removeAllForFamily(db.collection('vaccine_records'), familyCode, MAX_ITEMS)
      return { success: true, count }
    }

    if (action === 'list') {
      const res = await db.collection('vaccine_records')
        .where({ familyCode })
        .orderBy('plannedDate', 'asc')
        .limit(MAX_ITEMS)
        .get()
      return { success: true, data: res.data }
    }

    if (action === 'get') {
      if (!_id) return { success: false, error: '_id required' }
      const owned = await getOwnedRecord(_id, familyCode)
      if (owned.error) return { success: false, error: owned.error }
      return { success: true, data: owned.record }
    }

    if (action === 'add') {
      if (!record || !record.vaccineName || !record.plannedDate) {
        return { success: false, error: 'record required' }
      }
      const res = await db.collection('vaccine_records').add({
        data: {
          familyCode,
          vaccineName: record.vaccineName,
          category: record.category || '自定义',
          dose: Number(record.dose) || 1,
          plannedDate: record.plannedDate,
          actualDate: record.actualDate || '',
          status: record.status || 'planned',
          isCustomPlanned: Boolean(record.isCustomPlanned),
          note: record.note || '',
          createBy: OPENID || '',
          createTime: db.serverDate(),
          updateTime: db.serverDate()
        }
      })
      return { success: true, _id: res._id }
    }

    if (action === 'update') {
      if (!_id || !data) return { success: false, error: '_id/data required' }
      const owned = await getOwnedRecord(_id, familyCode)
      if (owned.error) return { success: false, error: owned.error }

      const payload = {
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
      const allowed = ['plannedDate', 'actualDate', 'status', 'note', 'isCustomPlanned']
      allowed.forEach(k => {
        if (data[k] !== undefined) payload[k] = data[k]
      })
      if (owned.record.category === '自定义') {
        if (data.vaccineName !== undefined) {
          if (typeof data.vaccineName !== 'string' || !data.vaccineName.trim()) return { success: false, error: 'vaccineName required' }
          payload.vaccineName = data.vaccineName.trim()
        }
        if (data.dose !== undefined) {
          const dose = Number(data.dose)
          if (!Number.isInteger(dose) || dose < 1) return { success: false, error: 'positive integer dose required' }
          payload.dose = dose
        }
      }
      await db.collection('vaccine_records').doc(_id).update({ data: payload })
      return { success: true }
    }

    if (action === 'remove') {
      if (!_id) return { success: false, error: '_id required' }
      const owned = await getOwnedRecord(_id, familyCode)
      if (owned.error) return { success: false, error: owned.error }
      await db.collection('vaccine_records').doc(_id).remove()
      return { success: true }
    }

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
