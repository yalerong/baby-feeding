const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const dateUtil = require('../utils/date.js')
const menuData = require('../utils/menuData.js')
const menuStorage = require('../utils/menuStorage.js')
const menuShopping = require('../utils/menuShopping.js')
const solidFood = require('../utils/solidFood.js')
const vaccineAlert = require('../utils/vaccineAlert.js')

const tests = []
function test(name, fn) { tests.push({ name, fn }) }
const flush = () => new Promise(resolve => setImmediate(resolve))

test('vaccineAlert surfaces overdue and 7-day upcoming doses and ignores completed or distant ones', () => {
  const today = '2026-12-15'
  assert.strictEqual(vaccineAlert.buildVaccineAlert([], today).visible, false)
  const distantOnly = vaccineAlert.buildVaccineAlert([
    { vaccineName: '麻腮风疫苗', dose: 1, status: 'planned', plannedDate: '2026-12-23' },
    { vaccineName: '乙肝疫苗', dose: 1, status: 'completed', plannedDate: '2026-12-10' }
  ], today)
  assert.strictEqual(distantOnly.visible, false)

  const upcoming = vaccineAlert.buildVaccineAlert([
    { vaccineName: '乙肝疫苗', dose: 3, status: 'planned', plannedDate: '2026-12-18' }
  ], today)
  assert.strictEqual(upcoming.visible, true)
  assert.strictEqual(upcoming.isOverdue, false)
  assert.ok(upcoming.desc.includes('3 天后预计接种'))

  const mixed = vaccineAlert.buildVaccineAlert([
    { vaccineName: '流感疫苗', dose: 2, status: 'planned', plannedDate: '2026-12-18' },
    { vaccineName: '乙肝疫苗', dose: 3, status: 'planned', plannedDate: '2026-12-12' }
  ], today)
  assert.strictEqual(mixed.visible, true)
  assert.strictEqual(mixed.isOverdue, true)
  assert.strictEqual(mixed.overdueCount, 1)
  assert.strictEqual(mixed.totalCount, 2)
  assert.ok(mixed.desc.includes('已逾期 3 天') && mixed.desc.includes('另有 1 剂临近'))
})

test('homeSummary optionally fetches upcoming vaccines in parallel and degrades cleanly on error', async () => {
  for (const failVaccines of [false, true]) {
    const queried = []
    const command = {}
    for (const op of ['lt', 'lte', 'gte', 'gt']) command[op] = value => ({ op, value, and(other) { return { op: 'and', values: [this, other] } } })
    const db = {
      command,
      collection(name) {
        return {
          where(cond) { queried.push({ name, cond }); return this },
          orderBy() { return this },
          skip() { return this },
          limit() { return this },
          get() {
            if (name === 'vaccine_records') {
              if (failVaccines) return Promise.reject(new Error('collection missing'))
              return Promise.resolve({ data: [{ _id: 'v1', vaccineName: '流感疫苗', dose: 1, plannedDate: '2026-12-16', status: 'planned' }] })
            }
            return Promise.resolve({ data: [] })
          }
        }
      }
    }
    const filename = path.join(__dirname, '../cloudfunctions/homeSummary/index.js')
    const module = { exports: {} }
    const cloud = { init() {}, DYNAMIC_CURRENT_ENV: 'TEST', database: () => db }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, console: { error() {} },
      require(id) { return id === 'wx-server-sdk' ? cloud : require(path.resolve(path.dirname(filename), id)) }
    }, { filename })

    const res = await module.exports.main({ familyCode: 'FAM', date: '2026-12-15', vaccineAlertUntil: '2026-12-22' })
    assert.strictEqual(res.success, true)
    assert.ok(queried.some(q => q.name === 'vaccine_records'))
    if (failVaccines) assert.strictEqual(res.upcomingVaccines, null)
    else assert.strictEqual(res.upcomingVaccines.length, 1)
  }
})

test('home page supports prevDay, nextDay clamping at today, viewReviewDay and vaccine alert navigation', async () => {
  const today = dateUtil.todayStr()
  const yesterday = dateUtil.addDays(today, -1)
  const switchedTabs = []
  const calls = []
  const storage = new Map([['familyCode', 'FAM'], ['babyBirthDate', '2026-02-24']])
  global.wx = {
    getStorageSync: key => storage.get(key) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    setStorage({ key, data, success }) { storage.set(key, data); if (success) success() },
    removeStorage({ key, success }) { storage.delete(key); if (success) success() },
    showToast() {}, showLoading() {}, hideLoading() {},
    switchTab: opts => switchedTabs.push(opts.url),
    cloud: {
      callFunction(req) {
        calls.push(req)
        if (req.name === 'homeSummary') {
          return Promise.resolve({
            result: {
              success: true, records: [], prevFeeding: null,
              review: { date: yesterday, confirmed: false, records: [] },
              supplementTaken: false,
              upcomingVaccines: [{ _id: 'v1', vaccineName: '流感疫苗', dose: 1, plannedDate: today, status: 'planned' }]
            }
          })
        }
        return Promise.resolve({ result: { success: true, data: [] } })
      },
      database() { return { collection() { return { where() { return this }, orderBy() { return this }, watch() { return { close() {} } } } } } }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/index/index.js')]
  let def
  global.Page = v => { def = v }
  global.getApp = () => ({ globalData: { cryAlertTemplateId: '' } })
  require('../pages/index/index.js')
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p, cb) { Object.assign(this.data, p); if (cb) cb() } }
  page.onShow()
  await flush()
  assert.strictEqual(page.data.vaccineAlert.visible, true)
  page.goVaccine()
  assert.deepStrictEqual(switchedTabs, ['/pages/vaccine/vaccine'])

  // 今天不能往后翻一天
  page.nextDay()
  assert.strictEqual(page.data.currentDate, today)
  // 往前翻一天到昨天，再翻回今天
  page.prevDay()
  assert.strictEqual(page.data.currentDate, yesterday)
  page.nextDay()
  assert.strictEqual(page.data.currentDate, today)
  // 昨日审查直达按钮切到昨日
  page.viewReviewDay()
  assert.strictEqual(page.data.currentDate, yesterday)
  page.onHide()
})

test('feeding records normalize and preserve note across addRecord, updateRecord and add/batch templates', async () => {
  const validation = require('../cloudfunctions/addRecord/validation.js')
  assert.strictEqual(validation.normalizeNote('  有点吐奶  '), '有点吐奶')
  assert.strictEqual(validation.normalizeNote('a'.repeat(250)).length, 200)
  assert.strictEqual(validation.normalizeNote(undefined), '')

  const addWxml = fs.readFileSync(path.join(__dirname, '../pages/add/add.wxml'), 'utf8')
  const batchWxml = fs.readFileSync(path.join(__dirname, '../pages/batch/batch.wxml'), 'utf8')
  assert.ok(addWxml.includes('end="{{today}}"'), 'add date picker must block future dates')
  assert.ok(batchWxml.includes('end="{{today}}"'), 'batch date picker must block future dates')
  assert.ok(addWxml.includes('bindinput="bindNoteInput"'))
  assert.ok(addWxml.includes('solidFoodPlannedDishes'))
})

test('solidFood.plannedDishesForDate extracts meal dishes for the target day', () => {
  const plan = menuData.generateWeeklyMenu({ birthDate: '2026-02-24', weekStart: '2026-12-14', unlockedFoods: ['米粉', '南瓜', '猪肉', '土豆', '胡萝卜'] })
  const targetDate = '2026-12-15'
  const dishes = solidFood.plannedDishesForDate(plan, targetDate, menuData.MEAL_LABELS)
  assert.ok(dishes.length >= 2)
  assert.ok(dishes.every(d => d.name && d.mealLabel && d.imageEmoji))
})

test('menuShopping aggregates unique ingredients for remaining vs full week and formats text', () => {
  const plan = {
    weekStart: '2026-12-14',
    days: [
      { date: '2026-12-14', meals: { lunch: [{ name: '南瓜米糊', ingredients: ['南瓜', '温水', '铁强化婴儿米粉'] }] } },
      { date: '2026-12-15', meals: { lunch: [{ name: '南瓜猪肉泥', ingredients: ['南瓜', '瘦猪肉'] }] } },
      { date: '2026-12-16', meals: { dinner: [{ name: '胡萝卜土豆泥', ingredients: ['胡萝卜', '土豆'] }] } }
    ]
  }
  const remaining = menuShopping.buildShoppingList({ plan, today: '2026-12-15', scope: 'remaining', checked: { '南瓜': true } })
  assert.strictEqual(remaining.scopeUsed, 'remaining')
  assert.strictEqual(remaining.dayCount, 2)
  assert.deepStrictEqual(remaining.items.map(i => i.name).sort(), ['南瓜', '土豆', '胡萝卜', '猪肉'].sort())
  // 已勾选的排到后面
  assert.strictEqual(remaining.items[remaining.items.length - 1].name, '南瓜')
  assert.strictEqual(remaining.items[remaining.items.length - 1].checked, true)

  const all = menuShopping.buildShoppingList({ plan, today: '2026-12-15', scope: 'all', checked: {} })
  assert.strictEqual(all.dayCount, 3)
  assert.strictEqual(all.items.find(i => i.name === '南瓜').dishCount, 2)
  assert.ok(!all.items.some(i => i.name === '温水'), 'non-food water must not appear in shopping list')

  const text = menuShopping.formatShoppingText(remaining.items, '2026-12-14', remaining.scopeUsed)
  assert.ok(text.includes('☐ 猪肉') && text.includes('☑ 南瓜'))
})

test('stats extraAvgStats computes daily water and solid averages over active days without changing avgStats', () => {
  let def
  global.Page = v => { def = v }
  delete require.cache[require.resolve('../pages/stats/stats.js')]
  require('../pages/stats/stats.js')
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)) }
  const daily = [
    { date: '2026-12-14', total: 600, breast: 0, formula: 600, waterMl: 80, solidGrams: 120 },
    { date: '2026-12-13', total: 600, breast: 0, formula: 600, waterMl: 0, solidGrams: 60 },
    { date: '2026-12-12', total: 0, breast: 0, formula: 0, waterMl: 40, solidGrams: 0 }
  ]
  assert.deepStrictEqual(page.calculateAverageStats(daily), { days: 2, milk: 600, breast: 0, formula: 600 })
  assert.deepStrictEqual(page.calculateExtraAverageStats(daily), { waterDays: 2, waterMl: 60, solidDays: 2, solidGrams: 90 })
})

test('menuDish finishes two-step save and clears scoped draft even when hidden mid-save for the same family', async () => {
  const birthDate = '2026-03-05', weekStart = '2026-09-21'
  const plan = menuData.generateWeeklyMenu({ birthDate, weekStart, unlockedFoods: ['米粉', '南瓜'] })
  const key = menuStorage.planKey('A', weekStart)
  const draftKey = menuStorage.draftKey('A', weekStart)
  const storage = { familyCode: 'A', babyBirthDate: birthDate, [key]: plan, [draftKey]: plan }
  const calls = [], toasts = []
  let navigated = 0
  const timers = []
  const origTimeout = global.setTimeout
  global.setTimeout = fn => { timers.push(fn); return timers.length }
  global.clearTimeout = () => {}
  global.wx = {
    getStorageSync: k => storage[k] || '',
    setStorageSync: (k, v) => { storage[k] = v },
    removeStorageSync: k => { delete storage[k] },
    showToast: v => toasts.push(v), showLoading() {}, hideLoading() {},
    navigateBack: () => { navigated += 1 },
    cloud: {
      callFunction(req) {
        let resolve
        const promise = new Promise(yes => { resolve = yes })
        calls.push({ ...req, resolve })
        return promise
      }
    }
  }
  try {
    let def
    global.Page = v => { def = v }
    delete require.cache[require.resolve('../pages/menuDish/menuDish.js')]
    require('../pages/menuDish/menuDish.js')
    const page = {
      ...def, data: JSON.parse(JSON.stringify(def.data)),
      setData(patch) { Object.assign(this.data, patch) }
    }
    page.onLoad({ weekStart, dayIndex: '1', mealType: 'lunch', dishIndex: '0' })
    calls.find(c => c.name === 'foodTrial').resolve({ result: { success: true, data: [] } })
    calls.find(c => c.name === 'weeklyMenu').resolve({ result: { success: true, data: null } })
    await flush()

    page.saveDish()
    const lib = calls.find(c => c.name === 'customDish')
    assert.ok(lib)
    // 保存期间用户切后台（家庭未变）
    page.onHide()
    lib.resolve({ result: { success: true, _id: 'lib-1' } })
    await flush()
    const saveMenu = calls.find(c => c.name === 'weeklyMenu' && c.data.action === 'save')
    assert.ok(saveMenu, 'background hide must not abort weeklyMenu save for same family')
    saveMenu.resolve({ result: { success: true, _id: 'menu-1' } })
    await flush()
    assert.strictEqual(storage[draftKey], undefined, 'draft must be cleaned once cloud save succeeds')
    assert.strictEqual(storage[key], undefined)
    assert.strictEqual(navigated, 0, 'navigation must wait until user returns')

    page.onShow()
    assert.ok(toasts.some(t => t.title === '已保存'))
    assert.strictEqual(timers.length, 1)
    timers[0]()
    assert.strictEqual(navigated, 1)
  } finally {
    global.setTimeout = origTimeout
  }
})

test('menuDish revalidates after a resumed save fails so retry succeeds without losing edits', async () => {
  const birthDate = '2026-03-05', weekStart = '2026-09-21'
  const plan = menuData.generateWeeklyMenu({ birthDate, weekStart, unlockedFoods: ['米粉', '南瓜'] })
  const key = menuStorage.planKey('A', weekStart)
  const storage = { familyCode: 'A', babyBirthDate: birthDate, [key]: plan }
  const calls = [], toasts = []
  global.wx = {
    getStorageSync: k => storage[k] || '',
    setStorageSync: (k, v) => { storage[k] = v },
    removeStorageSync: k => { delete storage[k] },
    showToast: v => toasts.push(v), showLoading() {}, hideLoading() {},
    navigateBack() {},
    cloud: {
      callFunction(req) {
        let resolve, reject
        const promise = new Promise((yes, no) => { resolve = yes; reject = no })
        calls.push({ ...req, resolve, reject })
        return promise
      }
    }
  }
  let def
  global.Page = v => { def = v }
  delete require.cache[require.resolve('../pages/menuDish/menuDish.js')]
  require('../pages/menuDish/menuDish.js')
  const page = {
    ...def, data: JSON.parse(JSON.stringify(def.data)),
    setData(patch) {
      Object.keys(patch).forEach(k => {
        if (k === 'dish.name') this.data.dish.name = patch[k]
        else this.data[k] = patch[k]
      })
    }
  }
  page.onLoad({ weekStart, dayIndex: '1', mealType: 'lunch', dishIndex: '0' })
  calls.shift().resolve({ result: { success: true, data: [] } })
  calls.shift().resolve({ result: { success: true, data: null } })
  await flush()

  page.bindNameInput({ detail: { value: '自定义南瓜糊' } })
  page.saveDish()
  const lib1 = calls.shift()
  assert.strictEqual(lib1.name, 'customDish')
  // 保存期间切后台又切回，此时仍在保存中
  page.onHide()
  page.onShow()
  lib1.resolve({ result: { success: true, _id: 'lib-1' } })
  await flush()
  const save1 = calls.shift()
  assert.strictEqual(save1.name, 'weeklyMenu')
  save1.reject(new Error('network error'))
  await flush()

  // 失败后自动重新核对，并保留用户的编辑
  assert.strictEqual(page.data.dish.name, '自定义南瓜糊')
  assert.ok(toasts.some(t => t.title.includes('保存失败')))
  const reTrial = calls.shift()
  const reMenu = calls.shift()
  assert.strictEqual(reTrial.name, 'foodTrial')
  assert.strictEqual(reMenu.name, 'weeklyMenu')
  reTrial.resolve({ result: { success: true, data: [] } })
  reMenu.resolve({ result: { success: true, data: null } })
  await flush()
  assert.strictEqual(page.data.canSave, true)

  // 再次点击保存必须正常发出请求
  page.saveDish()
  const lib2 = calls.shift()
  assert.ok(lib2 && lib2.name === 'customDish', 'retry save must proceed after revalidation')
})

test('menu refreshes open shopping list when applyLoadedWeek updates currentPlan', () => {
  const storage = new Map([['familyCode', 'FAM'], ['babyBirthDate', '2026-02-24']])
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    showToast() {}, showLoading() {}, hideLoading() {},
    cloud: { callFunction: () => Promise.resolve({ result: { success: true, data: null } }), database: () => ({}) }
  }
  let def
  global.Page = v => { def = v }
  delete require.cache[require.resolve('../pages/menu/menu.js')]
  require('../pages/menu/menu.js')
  const page = {
    ...def,
    data: {
      ...JSON.parse(JSON.stringify(def.data)),
      birthDate: '2026-02-24',
      weekStart: '2026-12-14',
      today: '2026-12-15'
    },
    setData(patch, cb) { Object.assign(this.data, patch); if (cb) cb() }
  }
  page._menuActive = true
  page._menuGeneration = 1
  page._weekRequestVersion = 1
  const initialPlan = {
    status: 'ready', ageMonth: 9, weekStart: '2026-12-14',
    days: [{ date: '2026-12-15', meals: { lunch: [{ name: '南瓜泥', ingredients: ['南瓜'], foodGroups: [] }] } }]
  }
  page.data.currentPlan = initialPlan
  page.openShoppingList()
  assert.deepStrictEqual(page.data.shoppingItems.map(i => i.name), ['南瓜'])

  const updatedPlan = {
    status: 'ready', ageMonth: 9, weekStart: '2026-12-14',
    days: [{ date: '2026-12-15', meals: { lunch: [{ name: '牛肉胡萝卜泥', ingredients: ['牛肉', '胡萝卜'], foodGroups: [] }] } }]
  }
  page.applyLoadedWeek(updatedPlan, null, null)
  assert.deepStrictEqual(page.data.shoppingItems.map(i => i.name).sort(), ['牛肉', '胡萝卜'].sort())
})

test('home refreshes vaccine alert when reopened on a historical date and returning to today', async () => {
  const today = dateUtil.todayStr()
  const yesterday = dateUtil.addDays(today, -1)
  const calls = []
  const storage = new Map([['familyCode', 'FAM'], ['babyBirthDate', '2026-02-24']])
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    setStorage({ key, data, success }) { storage.set(key, data); if (success) success() },
    removeStorage({ key, success }) { storage.delete(key); if (success) success() },
    showToast() {}, showLoading() {}, hideLoading() {},
    cloud: {
      callFunction(req) {
        calls.push(req)
        if (req.name === 'homeSummary') {
          return Promise.resolve({
            result: {
              success: true, records: [], prevFeeding: null,
              review: { confirmed: true }, supplementTaken: false,
              upcomingVaccines: [{ _id: 'v2', vaccineName: '麻腮风疫苗', dose: 1, plannedDate: today, status: 'planned' }]
            }
          })
        }
        return Promise.resolve({ result: { success: true, data: [] } })
      },
      database() { return { collection() { return { where() { return this }, orderBy() { return this }, watch() { return { close() {} } } } } } }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/index/index.js')]
  let def
  global.Page = v => { def = v }
  global.getApp = () => ({ globalData: { cryAlertTemplateId: '' } })
  require('../pages/index/index.js')
  const page = {
    ...def,
    data: { ...JSON.parse(JSON.stringify(def.data)), todayDate: today, currentDate: yesterday },
    setData(p, cb) { Object.assign(this.data, p); if (cb) cb() }
  }
  page.onShow()
  await flush()
  const summaryCall = calls.find(c => c.name === 'homeSummary')
  assert.ok(summaryCall && summaryCall.data.vaccineAlertUntil, 'historical-date onShow must still fetch vaccine alerts for today')
  assert.strictEqual(page.data.vaccineAlert.visible, true)
  page.goToday()
  assert.strictEqual(page.data.currentDate, today)
  assert.strictEqual(page.data.vaccineAlert.visible, true)
  page.onHide()
})

;(async () => {
  let failed = 0
  for (const entry of tests) {
    try { await entry.fn(); console.log('ok - ' + entry.name) }
    catch (err) { failed += 1; console.error('not ok - ' + entry.name); console.error(err.stack) }
  }
  process.exitCode = failed ? 1 : 0
})()
