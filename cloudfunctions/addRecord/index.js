const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const { normalizeSolidFood, normalizeImages, normalizeNote } = require('./validation.js')
const { normalizeMilk, normalizeWaterMl } = require('./milkValidation.js')

exports.main = async (event) => {
  const { familyCode, date, time, breastMilk, formula, stool, stoolDesc, solidFood, solidFoodDishId, solidFoodDishName, solidFoodGrams, solidFoodFoods, images } = event
  const { OPENID } = cloud.getWXContext()

  if (!familyCode || !date || !time) {
    return { success: false, error: 'familyCode/date/time required' }
  }
  const milk = normalizeMilk({ breastMilk, formula })
  if (!milk) return { success: false, error: 'finite non-negative milk quantities required' }
  const waterMl = normalizeWaterMl(event.waterMl)
  if (waterMl === null) return { success: false, error: 'non-negative integer waterMl required' }
  const normalizedSolidFood = normalizeSolidFood({ solidFood, solidFoodDishId, solidFoodDishName, solidFoodGrams, solidFoodFoods })
  if (!normalizedSolidFood) return { success: false, error: 'valid solid food name and grams required' }

  const { requestId } = event
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId))) {
    return { success: false, error: 'invalid requestId' }
  }
  const id = requestId && 'feeding_' + crypto.createHash('sha256').update(JSON.stringify([familyCode, requestId])).digest('hex')
  const record = {
    familyCode, date, time, ...milk, waterMl, stool: Boolean(stool), stoolDesc: stoolDesc || '',
    ...normalizedSolidFood, note: normalizeNote(event.note), images: normalizeImages(images)
  }
  try {
    const res = await db.collection('feeding_records').add({
      data: { ...record, ...(id ? { _id: id } : {}), createBy: OPENID || '', createTime: db.serverDate() }
    })
    return { success: true, _id: res._id }
  } catch (err) {
    if (id) {
      const saved = await db.collection('feeding_records').doc(id).get().catch(() => null)
      if (saved && saved.data && Object.keys(record).every(k => JSON.stringify(saved.data[k]) === JSON.stringify(record[k]))) {
        return { success: true, _id: id }
      }
    }
    console.error(err)
    return { success: false, error: err.message }
  }
}
