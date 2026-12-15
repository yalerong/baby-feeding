// solidFoodFoods：自定义菜保存时带上的规范食材名（如 ['胡萝卜','土豆']），供试吃打卡与回退使用；菜库菜不需要
function normalizeFoods(foods) {
  if (!Array.isArray(foods)) return []
  const result = []
  foods.forEach(item => {
    const name = String(item || '').trim()
    if (name && !result.includes(name) && result.length < 10) result.push(name)
  })
  return result
}

function normalizeSolidFood({ solidFood, solidFoodDishId, solidFoodDishName, solidFoodGrams, solidFoodFoods }) {
  if (!solidFood) {
    return { solidFood: false, solidFoodDishId: '', solidFoodDishName: '', solidFoodGrams: 0, solidFoodFoods: [] }
  }
  const amount = Number(solidFoodGrams)
  const name = String(solidFoodDishName || '').trim()
  if (!name || !Number.isFinite(amount) || amount <= 0) return null
  return {
    solidFood: true,
    solidFoodDishId: String(solidFoodDishId || '').trim(),
    solidFoodDishName: name,
    solidFoodGrams: amount,
    solidFoodFoods: normalizeFoods(solidFoodFoods)
  }
}

// 记录照片：云存储 fileID 列表，最多 3 张
function normalizeImages(images) {
  if (!Array.isArray(images)) return []
  return images
    .map(item => String(item || '').trim())
    .filter(item => item.startsWith('cloud://'))
    .slice(0, 3)
}

// 通用备注：吐奶、换奶、胃口等，最长 200 字
function normalizeNote(note) {
  return String(note == null ? '' : note).trim().slice(0, 200)
}

module.exports = { normalizeSolidFood, normalizeImages, normalizeNote }
