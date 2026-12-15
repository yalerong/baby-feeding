const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function parseMeasurement(value, min, max, label) {
  if (value === undefined) return { provided: false, value: undefined }
  if (value === null || value === '') return { provided: true, value: null }
  if (typeof value === 'boolean') return { error: `${label}数值超出合理范围` }
  const num = Number(value)
  if (!Number.isFinite(num) || num <= min || num > max) {
    return { error: `${label}数值超出合理范围` }
  }
  return { provided: true, value: Math.round(num * 100) / 100 }
}

async function getOwnedRecord(_id, familyCode) {
  const existing = await db.collection('growth_records').doc(_id).get().catch(() => null)
  if (!existing || !existing.data) {
    return { error: 'record not found' }
  }
  if (existing.data.familyCode !== familyCode) {
    return { error: 'familyCode mismatch' }
  }
  return { record: existing.data }
}

exports.main = async (event) => {
  const { action, familyCode, _id, data } = event || {}
  const { OPENID } = cloud.getWXContext()

  if (!familyCode || typeof familyCode !== 'string' || !familyCode.trim()) {
    return { success: false, error: 'familyCode required' }
  }

  try {
    if (action === 'get') {
      if (!_id) return { success: false, error: '_id required' }
      const owned = await getOwnedRecord(_id, familyCode)
      if (owned.error) return { success: false, error: owned.error }
      return { success: true, data: owned.record }
    }

    if (action === 'add') {
      if (!data || !isValidDate(data.date)) return { success: false, error: 'valid data.date required' }
      const weight = parseMeasurement(data.weight, 0, 200, '体重')
      const height = parseMeasurement(data.height, 0, 250, '身高')
      const head = parseMeasurement(data.head, 0, 100, '头围')
      if (weight.error) return { success: false, error: weight.error }
      if (height.error) return { success: false, error: height.error }
      if (head.error) return { success: false, error: head.error }
      const hasAny = (weight.value !== undefined && weight.value !== null) ||
        (height.value !== undefined && height.value !== null) ||
        (head.value !== undefined && head.value !== null)
      if (!hasAny) return { success: false, error: 'at least one of weight/height/head required' }

      const payload = {
        familyCode,
        date: data.date,
        note: String(data.note == null ? '' : data.note).trim().slice(0, 200),
        createBy: OPENID || '',
        createTime: db.serverDate()
      }
      if (weight.value !== undefined && weight.value !== null) payload.weight = weight.value
      if (height.value !== undefined && height.value !== null) payload.height = height.value
      if (head.value !== undefined && head.value !== null) payload.head = head.value
      const res = await db.collection('growth_records').add({ data: payload })
      return { success: true, _id: res._id }
    }

    if (action === 'update') {
      if (!_id || !data) return { success: false, error: '_id/data required' }
      if (!isValidDate(data.date)) return { success: false, error: 'valid data.date required' }
      const weight = parseMeasurement(data.weight, 0, 200, '体重')
      const height = parseMeasurement(data.height, 0, 250, '身高')
      const head = parseMeasurement(data.head, 0, 100, '头围')
      if (weight.error) return { success: false, error: weight.error }
      if (height.error) return { success: false, error: height.error }
      if (head.error) return { success: false, error: head.error }

      const owned = await getOwnedRecord(_id, familyCode)
      if (owned.error) return { success: false, error: owned.error }

      const finalWeight = weight.provided ? weight.value : (owned.record.weight > 0 ? owned.record.weight : null)
      const finalHeight = height.provided ? height.value : (owned.record.height > 0 ? owned.record.height : null)
      const finalHead = head.provided ? head.value : (owned.record.head > 0 ? owned.record.head : null)
      if (finalWeight === null && finalHeight === null && finalHead === null) {
        return { success: false, error: 'at least one of weight/height/head required' }
      }

      const payload = {
        familyCode,
        date: data.date,
        note: String(data.note == null ? '' : data.note).trim().slice(0, 200),
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
      if (weight.provided) payload.weight = weight.value === null ? db.command.remove() : weight.value
      if (height.provided) payload.height = height.value === null ? db.command.remove() : height.value
      if (head.provided) payload.head = head.value === null ? db.command.remove() : head.value
      await db.collection('growth_records').doc(_id).update({ data: payload })
      return { success: true }
    }

    if (action === 'remove') {
      if (!_id) return { success: false, error: '_id required' }
      const owned = await getOwnedRecord(_id, familyCode)
      if (owned.error) return { success: false, error: owned.error }
      await db.collection('growth_records').doc(_id).remove()
      return { success: true }
    }

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
