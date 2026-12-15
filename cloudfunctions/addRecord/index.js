const cloud = require('wx-server-sdk')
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

  try {
    const res = await db.collection('feeding_records').add({
      data: {
        familyCode,
        date,
        time,
        ...milk,
        waterMl,
        stool: Boolean(stool),
        stoolDesc: stoolDesc || '',
        ...normalizedSolidFood,
        note: normalizeNote(event.note),
        images: normalizeImages(images),
        createBy: OPENID || '',
        createTime: db.serverDate()
      }
    })
    return { success: true, _id: res._id }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
