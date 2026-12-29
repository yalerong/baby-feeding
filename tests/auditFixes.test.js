const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const dateUtil = require('../utils/date.js')
const menuData = require('../utils/menuData.js')
const menuStorage = require('../utils/menuStorage.js')
const solidFood = require('../utils/solidFood.js')
const growthStandards = require('../utils/growthStandards.js')
const { formatDailyReviewError } = require('../utils/dailyReviewError.js')

const tests = []
function test(name, fn) { tests.push({ name, fn }) }
const flush = () => new Promise(resolve => setImmediate(resolve))

function loadCloudFunction(relPath, db, extraCloud = {}) {
  const filename = path.join(__dirname, '..', relPath)
  const module = { exports: {} }
  const cloud = {
    init() {},
    DYNAMIC_CURRENT_ENV: 'TEST',
    database: () => db,
    getWXContext: () => ({ OPENID: 'tester-openid' }),
    ...extraCloud
  }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    exports: module.exports,
    console: { error() {}, log() {}, warn() {} },
    require(id) {
      if (id === 'wx-server-sdk') return cloud
      if (id === 'crypto') return require('crypto')
      return require(path.resolve(path.dirname(filename), id))
    }
  }, { filename })
  return module.exports
}

function makeMissingColDb(existing = []) {
  const cols = new Map()
  const created = []
  existing.forEach(name => cols.set(name, []))
  const missingErr = name => Object.assign(new Error(`collection.get:fail -502005 database collection not exists: ${name}`), { errCode: -502005 })
  const ensure = name => { if (!cols.has(name)) throw missingErr(name); return cols.get(name) }
  const match = (doc, cond) => Object.entries(cond || {}).every(([k, v]) => doc[k] === v)
  const db = {
    created,
    cols,
    serverDate: () => new Date().toISOString(),
    command: {
      lt: v => ({ op: 'lt', v }),
      lte: v => ({ op: 'lte', v }),
      gte: v => ({ op: 'gte', v }),
      gt: v => ({ op: 'gt', v }),
      eq: v => ({ op: 'eq', v }),
      exists: v => ({ op: 'exists', v }),
      set: v => v
    },
    async createCollection(name) {
      created.push(name)
      if (!cols.has(name)) cols.set(name, [])
    },
    collection(name) {
      const state = { cond: {}, lim: 100 }
      const q = {
        where(c) { state.cond = { ...state.cond, ...c }; return q },
        orderBy() { return q },
        limit(n) { state.lim = n; return q },
        skip() { return q },
        async get() {
          const rows = ensure(name).filter(d => match(d, state.cond)).slice(0, state.lim)
          return { data: rows.map(r => JSON.parse(JSON.stringify(r))) }
        },
        async add({ data }) {
          const rows = ensure(name)
          const doc = { _id: data._id || `id_${rows.length + 1}`, ...JSON.parse(JSON.stringify(data)) }
          if (rows.some(r => r._id === doc._id)) throw new Error('duplicate key')
          rows.push(doc)
          return { _id: doc._id }
        },
        doc(id) {
          return {
            async get() {
              const rows = ensure(name)
              const hit = rows.find(r => r._id === id)
              if (!hit) throw Object.assign(new Error('document.get:fail document with _id does not exist'), { errCode: -502002 })
              return { data: JSON.parse(JSON.stringify(hit)) }
            },
            async update({ data }) {
              const rows = ensure(name)
              const hit = rows.find(r => r._id === id)
              if (!hit) throw Object.assign(new Error('document not exist'), { errCode: -502002 })
              Object.assign(hit, JSON.parse(JSON.stringify(data)))
              return { stats: { updated: 1 } }
            },
            async remove() {
              const rows = ensure(name)
              const idx = rows.findIndex(r => r._id === id)
              if (idx >= 0) rows.splice(idx, 1)
              return { stats: { removed: idx >= 0 ? 1 : 0 } }
            }
          }
        }
      }
      return q
    },
    async runTransaction(fn) {
      return await fn(db)
    }
  }
  return db
}

test('customDish handles missing custom_dishes collection cleanly on list/remove and auto-creates on save', async () => {
  const db = makeMissingColDb([])
  const fn = loadCloudFunction('cloudfunctions/customDish/index.js', db)

  const listed = await fn.main({ action: 'list', familyCode: 'FAM' })
  assert.strictEqual(listed.success, true)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(listed.data)), [])
  assert.strictEqual(db.created.length, 0, 'list must not create collection')

  const removed = await fn.main({ action: 'remove', familyCode: 'FAM', _id: 'nonexistent' })
  assert.strictEqual(removed.success, true)
  assert.strictEqual(removed.missing, true)

  const saved = await fn.main({ action: 'save', familyCode: 'FAM', dish: { name: '南瓜泥', ingredients: ['南瓜'] } })
  assert.strictEqual(saved.success, true)
  assert.ok(db.created.includes('custom_dishes'))
  assert.strictEqual(db.cols.get('custom_dishes').length, 1)
})

test('foodTrial setTrialMode creates missing families collection instead of crashing with -502005', async () => {
  const db = makeMissingColDb(['food_trials'])
  const fn = loadCloudFunction('cloudfunctions/foodTrial/index.js', db)

  const res = await fn.main({ action: 'setTrialMode', familyCode: 'FAM', mode: 'relaxed', date: '2026-12-20' })
  assert.strictEqual(res.success, true)
  assert.strictEqual(res.settings.trialMode, 'relaxed')
  assert.ok(db.created.includes('families'))
  assert.strictEqual(db.cols.get('families')[0].trialMode, 'relaxed')
})

test('homeSummary fetches up to 200 upcoming vaccines without 20-doc truncation', async () => {
  let vaccineLimit = 0
  const command = {}
  for (const op of ['lt', 'lte', 'gte', 'gt']) command[op] = v => ({ op, v, and(o) { return { op: 'and', values: [this, o] } } })
  const db = {
    command,
    collection(name) {
      return {
        where() { return this },
        orderBy() { return this },
        skip() { return this },
        limit(n) { if (name === 'vaccine_records') vaccineLimit = n; return this },
        get() {
          if (name === 'vaccine_records') {
            return Promise.resolve({
              data: Array.from({ length: 25 }, (_, i) => ({
                _id: `v${i}`, vaccineName: `疫苗${i}`, dose: 1, plannedDate: '2026-12-10', status: 'planned'
              }))
            })
          }
          return Promise.resolve({ data: [] })
        }
      }
    }
  }
  const fn = loadCloudFunction('cloudfunctions/homeSummary/index.js', db)
  const res = await fn.main({ familyCode: 'FAM', date: '2026-12-20', vaccineAlertUntil: '2026-12-27' })
  assert.strictEqual(res.success, true)
  assert.strictEqual(vaccineLimit, 200)
  assert.strictEqual(res.upcomingVaccines.length, 25)
})

test('updateRecord normalizes missing document errors inside transactions to record not found', async () => {
  const db = makeMissingColDb(['feeding_records'])
  const fn = loadCloudFunction('cloudfunctions/updateRecord/index.js', db)
  const res = await fn.main({
    _id: 'deleted-id',
    familyCode: 'FAM',
    date: '2026-12-20',
    time: '08:00',
    breastMilk: 0,
    formula: 120,
    waterMl: 0
  })
  assert.strictEqual(res.success, false)
  assert.strictEqual(res.error, 'record not found')
})

test('menuData separates 凤梨 and 鳄梨 from 梨, handles ageMonth > 24, and sets previewDishes on transition weeks', () => {
  assert.deepStrictEqual(menuData.matchFoodsInName('凤梨'), [])
  assert.strictEqual(menuData.resolveFoodName('凤梨'), '凤梨')
  assert.deepStrictEqual(menuData.filterExtraFoods(['凤梨']), ['凤梨'])
  assert.deepStrictEqual(menuData.matchFoodsInName('凤梨泥', ['凤梨']), ['凤梨'])
  assert.deepStrictEqual(menuData.matchFoodsInName('凤梨苹果泥'), ['苹果'])
  assert.deepStrictEqual(menuData.canonicalizeIngredient('凤梨'), ['凤梨'])
  assert.deepStrictEqual(menuData.canonicalizeIngredient('鳄梨'), ['牛油果'])
  assert.deepStrictEqual(menuData.matchFoodsInName('雪梨泥'), ['梨'])

  assert.ok(menuData.getMealTypesForAge(30).length > 0)
  assert.ok(menuData.getDishesFor(30, 'lunch', []).length > 0)
  assert.ok(menuData.getDishCatalog({ ageMonth: 30 }).length > 0)

  // Baby born 2026-02-26 turns 6m on Wed 2026-08-26 (Monday 2026-08-24 is milk phase)
  const week = menuData.generateWeeklyMenu({ birthDate: '2026-02-26', weekStart: '2026-08-24', unlockedFoods: ['米粉'] })
  assert.strictEqual(week.status, 'ready')
  assert.strictEqual(week.days[0].phase, 'milk')
  assert.ok(Array.isArray(week.previewDishes) && week.previewDishes.length > 0)
})

test('solidFood deduplicates same-named catalog and custom dishes and assigns unique planned keys', () => {
  const ranked = solidFood.rankFrequentDishes({
    records: [
      { solidFood: true, solidFoodDishId: 'pumpkin-rice-puree', solidFoodDishName: '南瓜米糊' },
      { solidFood: true, solidFoodDishId: '', solidFoodDishName: '南瓜米糊', solidFoodFoods: ['南瓜', '米粉'] }
    ],
    ageMonth: 6
  })
  assert.strictEqual(ranked.filter(item => item.name === '南瓜米糊').length, 1)

  const plan = {
    days: [{
      date: '2026-12-20',
      meals: {
        lunch: [{ id: 'pumpkin-rice-puree', name: '南瓜米糊' }],
        dinner: [{ id: 'pumpkin-rice-puree', name: '南瓜米糊' }]
      }
    }]
  }
  const planned = solidFood.plannedDishesForDate(plan, '2026-12-20')
  assert.strictEqual(planned.length, 2)
  assert.notStrictEqual(planned[0].key, planned[1].key)
})

test('dailyReviewError reads WeChat errMsg objects and growthStandards rejects out-of-range months', () => {
  assert.strictEqual(formatDailyReviewError({ errCode: -501000, errMsg: 'cloud.callFunction:fail dailyReview function not found' }), '请先部署 dailyReview 云函数')
  assert.strictEqual(formatDailyReviewError({ errCode: -502005, errMsg: 'database collection not exists: daily_reviews' }), '请创建 daily_reviews 集合后重试')
  assert.strictEqual(growthStandards.percentileOf('weight', 'boy', 65, 20), null)
  assert.strictEqual(growthStandards.percentileOf('weight', 'boy', -1, 3), null)
})

test('photo-uploader hides loading before error toast and skips hideLoading on cancel', async () => {
  const events = []
  let def
  global.Component = cfg => { def = cfg }
  let failUpload = true
  let cancelPick = false
  global.wx = {
    getStorageSync: () => 'FAM',
    showLoading: () => events.push('showLoading'),
    hideLoading: () => events.push('hideLoading'),
    showToast: opts => events.push(`toast:${opts.title}`),
    chooseMedia: () => cancelPick
      ? Promise.reject({ errMsg: 'chooseMedia:fail cancel' })
      : Promise.resolve({ tempFiles: [{ tempFilePath: '/tmp/a.jpg' }] }),
    cloud: {
      uploadFile: () => failUpload ? Promise.reject(new Error('upload err')) : Promise.resolve({ fileID: 'cloud://x/feeding-photos/1-a.jpg' })
    }
  }
  delete require.cache[require.resolve('../components/photo-uploader/photo-uploader.js')]
  require('../components/photo-uploader/photo-uploader.js')
  const comp = {
    ...def.methods,
    properties: { maxCount: 3, recordId: '' },
    data: { uploading: false, imageList: [], imageUrls: {} },
    _photoActive: true,
    setData(patch) { Object.assign(this.data, patch) },
    triggerEvent() {}
  }

  const origErr = console.error
  try {
    console.error = () => {}
    await comp.chooseAndUpload()
  } finally {
    console.error = origErr
  }
  const hideIdx = events.indexOf('hideLoading')
  const toastIdx = events.findIndex(e => e.startsWith('toast:'))
  assert.ok(hideIdx >= 0 && toastIdx > hideIdx, 'hideLoading must occur before showToast so error toast is not dismissed')
  assert.strictEqual(events.filter(e => e === 'hideLoading').length, 1)

  events.length = 0
  cancelPick = true
  await comp.chooseAndUpload()
  assert.strictEqual(events.length, 0, 'canceling media picker must not call hideLoading or showToast')
})

test('menuDish merges fresh cloud plan days without overwriting edited dish and assigns custom id on save', async () => {
  const birthDate = '2026-03-05'
  const weekStart = '2026-09-21'
  const cachedPlan = menuData.generateWeeklyMenu({ birthDate, weekStart, unlockedFoods: ['米粉', '南瓜'] })
  const cloudPlan = JSON.parse(JSON.stringify(cachedPlan))
  cloudPlan.days[2].meals.lunch[0] = { id: 'custom-peer', name: '爸爸刚改的周三午餐', isCustom: true, ingredients: ['南瓜'] }

  const storage = { familyCode: 'A', babyBirthDate: birthDate, [menuStorage.planKey('A', weekStart)]: cachedPlan }
  const calls = []
  global.wx = {
    getStorageSync: k => storage[k] || '',
    setStorageSync: (k, v) => { storage[k] = v },
    removeStorageSync: k => { delete storage[k] },
    showToast() {}, showLoading() {}, hideLoading() {}, navigateBack() {},
    cloud: {
      callFunction(req) {
        let resolve
        const promise = new Promise(yes => { resolve = yes })
        calls.push({ ...req, resolve })
        return promise
      }
    }
  }
  let def
  global.Page = v => { def = v }
  delete require.cache[require.resolve('../pages/menuDish/menuDish.js')]
  require('../pages/menuDish/menuDish.js')
  const page = {
    ...def,
    data: JSON.parse(JSON.stringify(def.data)),
    setData(patch) {
      Object.entries(patch).forEach(([k, v]) => {
        const parts = k.split('.')
        let t = this.data
        parts.slice(0, -1).forEach(p => { t = t[p] })
        t[parts[parts.length - 1]] = v
      })
    }
  }
  page.onLoad({ weekStart, dayIndex: '1', mealType: 'lunch', dishIndex: '0' })
  page.bindNameInput({ detail: { value: '妈妈改的周二午餐' } })
  calls.find(c => c.name === 'foodTrial').resolve({ result: { success: true, data: [] } })
  calls.find(c => c.name === 'weeklyMenu').resolve({ result: { success: true, data: { _id: 'menu-doc', ...cloudPlan } } })
  await flush()

  assert.strictEqual(page.data.dish.name, '妈妈改的周二午餐', 'user form edit must be preserved')
  assert.strictEqual(page.data.plan.days[2].meals.lunch[0].name, '爸爸刚改的周三午餐', 'fresh cloud days must be merged into plan')

  page.saveDish()
  calls.find(c => c.name === 'customDish').resolve({ result: { success: true, _id: 'lib99' } })
  await flush()
  const saveMenu = calls.find(c => c.name === 'weeklyMenu' && c.data.action === 'save')
  assert.strictEqual(saveMenu.data.data.days[1].meals.lunch[0].id, 'custom-lib99', 'edited built-in dish must get custom library id')
  assert.strictEqual(saveMenu.data.data.days[2].meals.lunch[0].name, '爸爸刚改的周三午餐', 'peer edit must survive save')
  saveMenu.resolve({ result: { success: true, _id: 'menu-doc' } })
  await flush()
  page.onUnload()
})

test('health page invalidates health and home snapshots on save and remove', async () => {
  const storage = new Map([['familyCode', 'FAM']])
  const calls = []
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    setStorage({ key, data, success }) { storage.set(key, data); if (success) success() },
    removeStorage({ key, success }) { storage.delete(key); if (success) success() },
    showToast() {},
    showModal: opts => opts.success && opts.success({ confirm: true }),
    cloud: {
      callFunction(req) {
        let resolve
        const promise = new Promise(yes => { resolve = yes })
        calls.push({ ...req, resolve })
        return promise
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  const pageSnapshot = require('../utils/pageSnapshot.js')
  delete require.cache[require.resolve('../pages/health/health.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/health/health.js')
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  page.onShow()
  calls[0].resolve({ result: { success: true, data: [] } })
  await flush()

  const snapKey = pageSnapshot.key({ familyCode: 'FAM' })
  pageSnapshot.write('health', snapKey, [{ _id: 'stale' }])
  pageSnapshot.write('home', snapKey, { records: [] })
  page.bindTempInput({ detail: { value: '38.5' } })
  const savePromise = page.saveRecord()
  page.onHide()
  calls[1].resolve({ result: { success: true, _id: 'h1' } })
  await savePromise
  assert.strictEqual(pageSnapshot.read('health', snapKey), null, 'health snapshot must be invalidated even when hidden')
  assert.strictEqual(pageSnapshot.read('home', snapKey), null, 'home snapshot must be invalidated')
})

test('vaccineEdit allows typing multi-digit custom dose and clearing actualDate triggers following recalculation', async () => {
  const calls = []
  const storage = new Map([['familyCode', 'FAM'], ['babyBirthDate', '2026-02-24']])
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorage({ success }) { if (success) success() },
    showToast() {}, showLoading() {}, hideLoading() {}, navigateBack() {},
    cloud: {
      callFunction(req) {
        calls.push(req)
        if (req.data.action === 'get') {
          return Promise.resolve({
            result: {
              success: true,
              data: { _id: 'v1', vaccineName: '乙肝疫苗', category: '一类', dose: 1, plannedDate: '2026-02-24', actualDate: '2026-02-24', status: 'completed', note: '' }
            }
          })
        }
        if (req.data.action === 'list') return Promise.resolve({ result: { success: true, data: [] } })
        return Promise.resolve({ result: { success: true } })
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/vaccineEdit/vaccineEdit.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/vaccineEdit/vaccineEdit.js')

  const customPage = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  customPage.onLoad({})
  customPage.bindNameInput({ detail: { value: '手足口疫苗' } })
  customPage.bindPlannedChange({ detail: { value: '2026-09-01' } })
  customPage.bindDoseInput({ detail: { value: '' } })
  assert.strictEqual(customPage.data.dose, '', 'backspacing dose must not snap back to 1')
  customPage.bindDoseInput({ detail: { value: '2' } })
  customPage.submit()
  await flush()
  assert.strictEqual(calls[0].data.record.dose, 2)
  customPage.onUnload()

  calls.length = 0
  const editPage = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  editPage.onLoad({ id: 'v1' })
  await flush()
  assert.strictEqual(editPage.data.actualDate, '2026-02-24')
  editPage.clearActualDate()
  assert.strictEqual(editPage.data.actualDate, '')
  editPage.submit()
  await flush()
  assert.strictEqual(calls.find(c => c.data.action === 'update').data.data.status, 'planned')
  assert.ok(calls.some(c => c.data.action === 'list'), 'clearing actualDate on preset vaccine should trigger following dose recalculation')
  editPage.onUnload()
})

test('sleep page enables pull-down refresh and auto-resyncs on conflict errors', async () => {
  const sleepJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../pages/sleep/sleep.json'), 'utf8'))
  assert.strictEqual(sleepJson.enablePullDownRefresh, true)

  const calls = []
  let stopped = 0
  global.wx = {
    getStorageSync: k => k === 'familyCode' ? 'FAM' : '',
    setStorage({ success }) { if (success) success() },
    removeStorage({ success }) { if (success) success() },
    showToast() {},
    stopPullDownRefresh: () => { stopped += 1 },
    cloud: {
      callFunction(req) {
        calls.push(req)
        if (req.data.action === 'start') {
          return Promise.resolve({ result: { success: false, error: '当前已有进行中的睡眠记录', existing: { _id: 'ongoing', ongoing: true } } })
        }
        return Promise.resolve({ result: { success: true, data: [] } })
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/sleep/sleep.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/sleep/sleep.js')
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  page.onShow()
  await flush()
  const beforeStart = calls.length
  await page.startSleep()
  await flush()
  assert.ok(calls.slice(beforeStart).some(c => c.data.action === 'list'), 'startSleep conflict with existing must re-fetch records')

  const beforeRefresh = calls.length
  page.onPullDownRefresh()
  await flush()
  assert.ok(calls.slice(beforeRefresh).some(c => c.data.action === 'list'))
  assert.strictEqual(stopped, 1)
  page.onUnload()
})

test('batch page clears stoolDesc when stool is false and uses stable rowId keys', () => {
  const wxml = fs.readFileSync(path.join(__dirname, '../pages/batch/batch.wxml'), 'utf8')
  assert.ok(wxml.includes('wx:key="rowId"'))

  let submitted = null
  global.wx = {
    getStorageSync: k => k === 'familyCode' ? 'FAM' : '',
    removeStorageSync() {},
    showToast() {}, showLoading() {}, hideLoading() {},
    cloud: {
      callFunction(req) {
        if (req.name === 'batchFeeding') submitted = req.data
        return Promise.resolve({ result: { success: true, data: [] } })
      }
    }
  }
  delete require.cache[require.resolve('../pages/batch/batch.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/batch/batch.js')
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  page.onLoad()
  assert.ok(page.data.rows[0].rowId && page.data.rows[0].rowId !== page.data.rows[1].rowId)
  page.bindTimeChange({ currentTarget: { dataset: { index: 0 } }, detail: { value: '09:00' } })
  page.bindFormulaInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '120' } })
  page.bindStoolChange({ currentTarget: { dataset: { index: 0 } }, detail: { value: true } })
  page.bindStoolDescInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: '黄软' } })
  page.bindStoolChange({ currentTarget: { dataset: { index: 0 } }, detail: { value: false } })
  page.submitBatch()
  assert.ok(submitted)
  assert.strictEqual(submitted.records[0].stool, false)
  assert.strictEqual(submitted.records[0].stoolDesc, '')
  page.onUnload()
})

test('index page resets supplement on day rollover, rejects failed fallback reviews, and allows retryDailyCare after unavailable', async () => {
  const origToday = dateUtil.todayStr
  let day = '2026-12-20'
  dateUtil.todayStr = () => day
  try {
    const calls = []
    const storage = new Map([['familyCode', 'FAM'], ['babyBirthDate', '2026-02-24']])
    const reminderCache = require('../utils/feedingReminderCache.js')
    storage.set(reminderCache.getKey('FAM', '2026-12-20'), { daytime: { minutes: 240 }, nighttime: { minutes: 240 } })
    storage.set(reminderCache.getKey('FAM', '2026-12-21'), { daytime: { minutes: 240 }, nighttime: { minutes: 240 } })
    global.getApp = () => ({ globalData: { cryAlertTemplateId: '' } })
    global.wx = {
      getStorageSync: k => storage.get(k) || '',
      setStorageSync: (k, v) => storage.set(k, v),
      removeStorageSync: k => storage.delete(k),
      setStorage({ key, data, success }) { storage.set(key, data); if (success) success() },
      removeStorage({ key, success }) { storage.delete(key); if (success) success() },
      showToast() {}, showLoading() {}, hideLoading() {},
      cloud: {
        callFunction(req) {
          let resolve, reject
          const promise = new Promise((y, n) => { resolve = y; reject = n })
          calls.push({ ...req, resolve, reject })
          return promise
        },
        database() { return { collection() { return { where() { return this }, orderBy() { return this }, watch() { return { close() {} } } } } } }
      }
    }
    delete require.cache[require.resolve('../utils/pageSnapshot.js')]
    delete require.cache[require.resolve('../pages/index/index.js')]
    let def
    global.Page = v => { def = v }
    require('../pages/index/index.js')
    const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p, cb) { Object.assign(this.data, p); if (cb) cb() } }

    page.onShow()
    await flush()
    calls[0].resolve({
      result: {
        success: true, records: [], prevFeeding: null, review: { confirmed: true },
        supplementTaken: true,
        upcomingVaccines: [{ _id: 'v1', vaccineName: '流感疫苗', dose: 1, plannedDate: day, status: 'planned' }],
        dailyCare: { plan: { homeReminderEnabled: false, homeItems: ['乳果糖'] }, todayRecords: [], recentRecords: [] }
      }
    })
    await flush()
    assert.strictEqual(page.data.supplementReminder.taken, true)
    assert.strictEqual(page.data.vaccineAlert.visible, true)

    // Cross midnight -> taken and vaccineAlert must reset immediately before new network settles
    day = '2026-12-21'
    page.onShow()
    assert.strictEqual(page.data.supplementReminder.taken, false)
    assert.strictEqual(page.data.vaccineAlert.visible, false)
    await flush()

    // Simulate FUNCTION_NOT_FOUND -> retryDailyCare must clear _homeSummaryUnavailable and re-call homeSummary
    const summaryCall = calls.filter(c => c.name === 'homeSummary').slice(-1)[0]
    const origErr = console.error
    try {
      console.error = () => {}
      summaryCall.reject({ errMsg: 'FUNCTION_NOT_FOUND' })
      await flush()
    } finally { console.error = origErr }
    assert.strictEqual(page._homeSummaryUnavailable, true)
    const beforeRetry = calls.length
    page.retryDailyCare()
    await flush()
    assert.strictEqual(page._homeSummaryUnavailable, false)
    assert.strictEqual(calls.slice(beforeRetry).some(c => c.name === 'homeSummary'), true)

    // Fallback refreshDailyReview must not display fake 0ml review when dailyReview returns { success: false }
    page._dailyReviewRequestDate = ''
    const beforeReview = calls.length
    page.refreshDailyReview()
    const origErr2 = console.error
    try {
      console.error = () => {}
      calls[beforeReview].resolve({ result: { success: false, error: 'db err' } })
      await flush()
    } finally { console.error = origErr2 }
    assert.strictEqual(page.data.dailyReview.visible, false)
    assert.strictEqual(page._dailyReviewRequestDate, '')
    page.onHide()
  } finally {
    dateUtil.todayStr = origToday
  }
})

test('add page navigates back when editing a deleted record and reuses requestId on retry', async () => {
  let navigated = 0
  const toasts = []
  const calls = []
  const storage = new Map([['familyCode', 'FAM'], ['babyBirthDate', '2026-02-24']])
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    setNavigationBarTitle() {},
    showLoading() {}, hideLoading() {},
    showToast: t => toasts.push(t),
    navigateBack: () => { navigated += 1 },
    cloud: {
      callFunction(req) {
        calls.push(req)
        if (req.name === 'getRecords') return Promise.resolve({ result: { success: true, data: [] } })
        if (req.name === 'addRecord') {
          if (calls.filter(c => c.name === 'addRecord').length === 1) {
            return Promise.resolve({ result: { success: false, error: 'timeout' } })
          }
          return Promise.resolve({ result: { success: true, _id: 'new-1' } })
        }
        return Promise.resolve({ result: { success: true, data: [] } })
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/add/add.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/add/add.js')

  const editPage = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  editPage.onLoad({ id: 'gone-id' })
  await flush()
  assert.strictEqual(navigated, 1)
  assert.ok(toasts.some(t => t.title.includes('不存在')))
  editPage.onUnload()

  const addPage = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  addPage.onLoad({})
  await flush()
  const payload = { date: dateUtil.todayStr(), time: '09:00', breastMilk: 0, formula: 120, total: 120, waterMl: 0, stool: false, stoolDesc: '', solidFood: false, note: '', images: [] }
  addPage.saveRecord({ ...payload })
  await flush()
  addPage.saveRecord({ ...payload })
  await flush()
  const addCalls = calls.filter(c => c.name === 'addRecord')
  assert.strictEqual(addCalls.length, 2)
  assert.ok(addCalls[0].data.requestId)
  assert.strictEqual(addCalls[0].data.requestId, addCalls[1].data.requestId, 'retrying failed addRecord must reuse requestId')
  addPage.onUnload()
})

test('menu library replaceDish computes target age via dateUtil without ReferenceError', () => {
  const birthDate = '2026-02-24'
  const weekStart = '2026-10-19'
  const plan = menuData.generateWeeklyMenu({ birthDate, weekStart, unlockedFoods: ['米粉', '南瓜', '西兰花'] })
  global.wx = {
    getStorageSync: () => 'FAM',
    setStorageSync() {},
    removeStorageSync() {},
    showToast() {},
    cloud: { callFunction: () => Promise.resolve({ result: { success: true, data: [] } }) }
  }
  delete require.cache[require.resolve('../pages/menu/library.js')]
  delete require.cache[require.resolve('../pages/menu/menu.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/menu/menu.js')
  const page = {
    ...def,
    data: {
      ...JSON.parse(JSON.stringify(def.data)),
      birthDate,
      currentPlan: plan,
      selectedDayIndex: 0,
      unlockedFoods: ['米粉', '南瓜', '西兰花'],
      excludedIngredients: []
    },
    setData(patch) { Object.assign(this.data, patch) }
  }
  page.replaceDish({ currentTarget: { dataset: { mealType: 'lunch', dishIndex: 0 } } })
  assert.strictEqual(page.data.viewMode, 'hall')
  assert.ok(Array.isArray(page.data.hallDishes) && page.data.hallDishes.length > 0)
  assert.strictEqual(page.data.hallContext.mealType, 'lunch')
})

;(async () => {
  let failed = 0
  for (const entry of tests) {
    try {
      await entry.fn()
      console.log('ok - ' + entry.name)
    } catch (err) {
      failed += 1
      console.error('not ok - ' + entry.name)
      console.error(err.stack || err)
    }
  }
  process.exitCode = failed ? 1 : 0
})()
