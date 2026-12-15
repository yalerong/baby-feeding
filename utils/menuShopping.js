const menuData = require('./menuData.js')

const MEAL_ORDER = ['breakfast', 'lunch', 'dinner', 'snack']

// 按周菜单汇总需要准备的食材，支持“今日及以后”或“整周全部”两种范围。
function buildShoppingList({ plan, today, scope = 'remaining', checked = {} }) {
  if (!plan || !Array.isArray(plan.days) || plan.days.length === 0) {
    return { items: [], scopeUsed: scope, dayCount: 0 }
  }
  let days = plan.days
  let scopeUsed = scope
  if (scope === 'remaining' && today) {
    const remaining = plan.days.filter(day => day && day.date && day.date >= today)
    if (remaining.length > 0) days = remaining
    else scopeUsed = 'all'
  }
  const checkedMap = checked && typeof checked === 'object' ? checked : {}
  const byName = {}
  let dayCount = 0
  days.forEach(day => {
    if (!day || !day.meals) return
    let dayHasDish = false
    MEAL_ORDER.forEach(mealType => {
      ;(day.meals[mealType] || []).forEach(dish => {
        if (!dish || !dish.name) return
        dayHasDish = true
        const ingredients = Array.isArray(dish.ingredients) && dish.ingredients.length
          ? dish.ingredients
          : (Array.isArray(dish.foods) ? dish.foods : [])
        const seenInDish = new Set()
        ingredients.forEach(raw => {
          menuData.canonicalizeIngredient(raw).forEach(food => {
            if (!food || seenInDish.has(food)) return
            seenInDish.add(food)
            if (!byName[food]) {
              byName[food] = { name: food, dishCount: 0, dishes: [], dates: [] }
            }
            byName[food].dishCount += 1
            if (!byName[food].dishes.includes(dish.name)) byName[food].dishes.push(dish.name)
            if (day.date && !byName[food].dates.includes(day.date)) byName[food].dates.push(day.date)
          })
        })
      })
    })
    if (dayHasDish) dayCount += 1
  })
  const items = Object.values(byName)
    .map(item => ({
      name: item.name,
      dishCount: item.dishCount,
      dishesLabel: item.dishes.slice(0, 3).join('、') + (item.dishes.length > 3 ? ` 等${item.dishes.length}道` : ''),
      checked: Boolean(checkedMap[item.name])
    }))
    .sort((a, b) => {
      if (a.checked !== b.checked) return a.checked ? 1 : -1
      if (b.dishCount !== a.dishCount) return b.dishCount - a.dishCount
      return a.name.localeCompare(b.name, 'zh-CN')
    })
  return { items, scopeUsed, dayCount }
}

function formatShoppingText(items, weekStart, scopeUsed) {
  const list = Array.isArray(items) ? items : []
  const scopeLabel = scopeUsed === 'remaining' ? '今日及以后' : '整周'
  const header = `【${weekStart || '本周'} 辅食采购清单（${scopeLabel}）】`
  if (list.length === 0) return `${header}\n暂无需要采购的食材`
  const unchecked = list.filter(item => !item.checked)
  const checked = list.filter(item => item.checked)
  const lines = [header]
  unchecked.forEach(item => lines.push(`☐ ${item.name}（${item.dishCount}顿：${item.dishesLabel}）`))
  if (checked.length > 0) {
    lines.push('--- 已备齐 ---')
    checked.forEach(item => lines.push(`☑ ${item.name}`))
  }
  return lines.join('\n')
}

module.exports = { buildShoppingList, formatShoppingText }
