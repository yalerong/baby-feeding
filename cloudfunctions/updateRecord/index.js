const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const { normalizeSolidFood, normalizeImages, normalizeNote } = require('./validation.js')
const { normalizeMilk, normalizeWaterMl } = require('./milkValidation.js')
const { deleteFeedingPhotos } = require('./photoCleanup.js')

function isDocMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502002 || code === 'DATABASE_DOCUMENT_NOT_EXIST' || /document.*not exist|cannot find document|not found/i.test(text)
}

exports.main = async (event) => {
  const { _id, familyCode, date, time, breastMilk, formula, stool, stoolDesc, solidFood, solidFoodDishId, solidFoodDishName, solidFoodGrams, solidFoodFoods, images } = event
  const { OPENID } = cloud.getWXContext()

  if (!_id || !familyCode || !date || !time) {
    return { success: false, error: '_id/familyCode/date/time required' }
  }
  const milk = normalizeMilk({ breastMilk, formula })
  if (!milk) return { success: false, error: 'finite non-negative milk quantities required' }
  const waterMl = normalizeWaterMl(event.waterMl)
  if (waterMl === null) return { success: false, error: 'non-negative integer waterMl required' }
  const normalizedSolidFood = normalizeSolidFood({ solidFood, solidFoodDishId, solidFoodDishName, solidFoodGrams, solidFoodFoods })
  if (!normalizedSolidFood) return { success: false, error: 'valid solid food name and grams required' }

  const before = event.before
  if (before !== undefined && (!before || typeof before !== 'object' || Array.isArray(before))) {
    return { success: false, error: 'invalid edit' }
  }

  try {
    let outcome
    await db.runTransaction(async transaction => {
      const doc = transaction.collection('feeding_records').doc(_id)
      let existing = null
      try {
        const snap = await doc.get()
        existing = snap && snap.data
      } catch (err) {
        if (isDocMissing(err)) {
          outcome = { success: false, error: 'record not found' }
          return
        }
        throw err
      }
      if (!existing || existing.familyCode !== familyCode) {
        outcome = { success: false, error: existing ? 'familyCode mismatch' : 'record not found' }
        return
      }
      const existingImages = Array.isArray(existing.images) ? existing.images : []
      const data = {
        date,
        time,
        ...milk,
        ...(event.waterMl === undefined ? {} : { waterMl }),
        stool: Boolean(stool),
        stoolDesc: stoolDesc || '',
        ...normalizedSolidFood,
        note: event.note === undefined ? (existing.note || '') : normalizeNote(event.note),
        solidFoodFoods: solidFoodFoods === undefined && normalizedSolidFood.solidFood
          ? (Array.isArray(existing.solidFoodFoods) ? existing.solidFoodFoods : [])
          : normalizedSolidFood.solidFoodFoods,
        images: images === undefined ? existingImages : normalizeImages(images)
      }

      // 旧客户端仍按原协议提交整条记录。新客户端仅更新带原值的字段。
      if (before) {
        for (const key of Object.keys(data)) {
          if (key === 'total') continue
          if (!(key in before)) {
            delete data[key]
            continue
          }
          const current = JSON.stringify(existing[key] === undefined ? null : existing[key])
          if (current !== JSON.stringify(before[key]) && current !== JSON.stringify(data[key])) {
            outcome = { success: false, error: 'record changed' }
            return
          }
        }
        if ('breastMilk' in data || 'formula' in data) {
          const merged = normalizeMilk({ ...existing, ...data })
          if (!merged) throw new Error('invalid milk quantities')
          data.total = merged.total
        } else {
          delete data.total
        }
      }
      const removedImages = data.images ? existingImages.filter(id => !data.images.includes(id)) : []
      const res = await doc.update({ data: { ...data, updateBy: OPENID || '', updateTime: db.serverDate() } })
      outcome = { success: true, stats: res.stats, removedImages }
    })
    if (!outcome.success) return outcome
    const photosCleaned = await deleteFeedingPhotos(cloud, outcome.removedImages)
    return { success: true, stats: outcome.stats, photosCleaned }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
