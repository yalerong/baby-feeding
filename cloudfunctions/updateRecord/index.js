const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const { normalizeSolidFood, normalizeImages, normalizeNote } = require('./validation.js')
const { normalizeMilk, normalizeWaterMl } = require('./milkValidation.js')
const { deleteFeedingPhotos } = require('./photoCleanup.js')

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

  try {
    const existing = await db.collection('feeding_records').doc(_id).get().catch(() => null)
    if (!existing || !existing.data) {
      return { success: false, error: 'record not found' }
    }
    if (existing.data.familyCode !== familyCode) {
      return { success: false, error: 'familyCode mismatch' }
    }

    const existingImages = Array.isArray(existing.data.images) ? existing.data.images : []
    const nextImages = images === undefined ? existingImages : normalizeImages(images)

    const res = await db.collection('feeding_records').doc(_id).update({
      data: {
        date,
        time,
        ...milk,
        ...(event.waterMl === undefined ? {} : { waterMl }),
        stool: Boolean(stool),
        stoolDesc: stoolDesc || '',
        ...normalizedSolidFood,
        note: event.note === undefined ? (existing.data.note || '') : normalizeNote(event.note),
        // 旧版客户端不带这两个字段：没传（undefined）就保留原值，传了空数组才是真的清空
        solidFoodFoods: solidFoodFoods === undefined && normalizedSolidFood.solidFood
          ? (Array.isArray(existing.data.solidFoodFoods) ? existing.data.solidFoodFoods : [])
          : normalizedSolidFood.solidFoodFoods,
        images: nextImages,
        updateBy: OPENID || '',
        updateTime: db.serverDate()
      }
    })
    const removedImages = images === undefined ? [] : existingImages.filter(id => !nextImages.includes(id))
    const photosCleaned = await deleteFeedingPhotos(cloud, removedImages)
    return { success: true, stats: res.stats, photosCleaned }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
