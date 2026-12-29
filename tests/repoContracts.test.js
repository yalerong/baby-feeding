// 全仓静态与运行时契约守门测试：
// 自动检查所有页面/组件的 WXML 事件绑定、wx:key="index" 误用、页面跳转路由、
// 云函数名引用及拆分模块的同名方法冲突，防止“改一处坏另一处”。
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))

const EVENT_ATTR_RE = /(?:^|[\s<])(?:(?:mut-)?(?:bind|catch):?(?:tap|longpress|longtap|touchstart|touchmove|touchend|touchcancel|input|change|confirm|blur|focus|error|load|submit|reset))="([^"]+)"/g
const WX_KEY_INDEX_RE = /\bwx:key\s*=\s*["']index["']/
const NAV_RE = /wx\.(navigateTo|redirectTo|reLaunch|switchTab)\(\s*\{\s*url:\s*['"`]([^'"`${}]+)/g
const CALL_FN_RE = /callFunction\(\s*\{[\s\S]{0,120}?name:\s*['"]([a-zA-Z0-9_-]+)['"]/g

function walkFiles(dir, extFilter) {
  const results = []
  if (!fs.existsSync(dir)) return results
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) results.push(...walkFiles(full, extFilter))
    else if (!extFilter || extFilter.includes(path.extname(entry.name))) results.push(full)
  }
  return results
}

function loadPageDef(jsAbsPath) {
  let captured = null
  const prevPage = global.Page
  const prevApp = global.getApp
  const prevWx = global.wx
  global.Page = def => { captured = def }
  global.getApp = () => ({ globalData: {} })
  global.wx = {
    getStorageSync: () => '',
    setStorageSync() {},
    removeStorageSync() {},
    setStorage({ success }) { if (success) success() },
    removeStorage({ success }) { if (success) success() },
    getSystemInfoSync: () => ({ windowWidth: 375, pixelRatio: 2 }),
    showToast() {}, showLoading() {}, hideLoading() {}, showModal() {},
    navigateTo() {}, navigateBack() {}, switchTab() {},
    cloud: { callFunction: () => Promise.resolve({ result: { success: true } }) }
  }
  try {
    delete require.cache[require.resolve(jsAbsPath)]
    require(jsAbsPath)
  } finally {
    global.Page = prevPage
    global.getApp = prevApp
    global.wx = prevWx
  }
  return captured
}

function loadComponentDef(jsAbsPath) {
  let captured = null
  const prevComponent = global.Component
  const prevWx = global.wx
  global.Component = def => { captured = def }
  global.wx = { getStorageSync: () => '', setStorageSync() {}, showToast() {} }
  try {
    delete require.cache[require.resolve(jsAbsPath)]
    require(jsAbsPath)
  } finally {
    global.Component = prevComponent
    global.wx = prevWx
  }
  return captured
}

function extractHandlers(wxmlText) {
  const cleaned = wxmlText.replace(/<!--[\s\S]*?-->/g, '')
  const handlers = new Set()
  for (const match of cleaned.matchAll(EVENT_ATTR_RE)) {
    const value = match[1].trim()
    if (!value || value.includes('{{')) continue
    handlers.add(value)
  }
  return Array.from(handlers)
}

const tests = []
function test(name, fn) { tests.push({ name, fn }) }

test('every registered page in app.json has complete files and all WXML event handlers exist on Page', () => {
  assert.ok(Array.isArray(appJson.pages) && appJson.pages.length >= 10)
  for (const pagePath of appJson.pages) {
    for (const ext of ['.js', '.json', '.wxml', '.wxss']) {
      const full = path.join(ROOT, pagePath + ext)
      assert.ok(fs.existsSync(full), `missing ${pagePath}${ext}`)
    }
    const def = loadPageDef(path.join(ROOT, pagePath + '.js'))
    assert.ok(def && typeof def === 'object', `${pagePath}.js did not call Page()`)
    const wxml = fs.readFileSync(path.join(ROOT, pagePath + '.wxml'), 'utf8')
    const handlers = extractHandlers(wxml)
    for (const handler of handlers) {
      assert.strictEqual(typeof def[handler], 'function', `${pagePath}.wxml binds missing handler "${handler}"`)
    }
  }
})

test('every component WXML event handler exists on Component.methods', () => {
  const compDir = path.join(ROOT, 'components')
  for (const entry of fs.readdirSync(compDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const base = path.join(compDir, entry.name, entry.name)
    if (!fs.existsSync(base + '.wxml') || !fs.existsSync(base + '.js')) continue
    const def = loadComponentDef(base + '.js')
    assert.ok(def && def.methods, `component ${entry.name} missing methods`)
    const wxml = fs.readFileSync(base + '.wxml', 'utf8')
    for (const handler of extractHandlers(wxml)) {
      assert.strictEqual(typeof def.methods[handler], 'function', `component ${entry.name}.wxml binds missing method "${handler}"`)
    }
  }
})

test('no WXML template uses invalid wx:key="index"', () => {
  const wxmlFiles = [
    ...walkFiles(path.join(ROOT, 'pages'), ['.wxml']),
    ...walkFiles(path.join(ROOT, 'components'), ['.wxml'])
  ]
  for (const file of wxmlFiles) {
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(!WX_KEY_INDEX_RE.test(text), `${path.relative(ROOT, file)} must not use wx:key="index"`)
  }
})

test('all navigation URLs point to registered pages and switchTab targets are in tabBar', () => {
  const validPages = new Set(appJson.pages)
  const tabPages = new Set((appJson.tabBar && appJson.tabBar.list || []).map(item => item.pagePath))
  const jsFiles = [
    path.join(ROOT, 'app.js'),
    ...walkFiles(path.join(ROOT, 'pages'), ['.js']),
    ...walkFiles(path.join(ROOT, 'components'), ['.js']),
    ...walkFiles(path.join(ROOT, 'utils'), ['.js'])
  ]
  for (const file of jsFiles) {
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(NAV_RE)) {
      const api = match[1]
      const rawUrl = match[2]
      const route = rawUrl.split('?')[0].replace(/^\//, '')
      assert.ok(validPages.has(route), `${path.relative(ROOT, file)} calls wx.${api} with unregistered route "${route}"`)
      if (api === 'switchTab') {
        assert.ok(tabPages.has(route), `${path.relative(ROOT, file)} calls wx.switchTab on non-tab route "${route}"`)
      }
    }
  }
})

test('all static wx.cloud.callFunction names map to existing cloudfunctions/<name>/index.js', () => {
  const jsFiles = [
    path.join(ROOT, 'app.js'),
    ...walkFiles(path.join(ROOT, 'pages'), ['.js']),
    ...walkFiles(path.join(ROOT, 'components'), ['.js']),
    ...walkFiles(path.join(ROOT, 'utils'), ['.js'])
  ]
  const found = new Set()
  for (const file of jsFiles) {
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(CALL_FN_RE)) {
      const fnName = match[1]
      found.add(fnName)
      const entry = path.join(ROOT, 'cloudfunctions', fnName, 'index.js')
      assert.ok(fs.existsSync(entry), `${path.relative(ROOT, file)} calls missing cloud function "${fnName}"`)
    }
  }
  assert.ok(found.size >= 15, `expected at least 15 cloud function references, found ${found.size}`)
})

test('split page sub-modules have no colliding method names', () => {
  const menuTrial = require(path.join(ROOT, 'pages/menu/trial.js'))
  const menuLibrary = require(path.join(ROOT, 'pages/menu/library.js'))
  const menuOverlap = Object.keys(menuTrial).filter(k => Object.prototype.hasOwnProperty.call(menuLibrary, k))
  assert.deepStrictEqual(menuOverlap, [], `pages/menu/trial.js and library.js overlap on: ${menuOverlap.join(', ')}`)

  const stubDeps = {
    dateUtil: require(path.join(ROOT, 'utils/date.js')),
    feedingAudit: require(path.join(ROOT, 'utils/feedingAudit.js')),
    feedingReminderCache: require(path.join(ROOT, 'utils/feedingReminderCache.js')),
    pageSnapshot: require(path.join(ROOT, 'utils/pageSnapshot.js')),
    dailyReviewError: require(path.join(ROOT, 'utils/dailyReviewError.js')),
    sleepLog: require(path.join(ROOT, 'utils/sleepLog.js')),
    supplementSync: require(path.join(ROOT, 'utils/supplementSync.js')),
    dailyCare: require(path.join(ROOT, 'utils/dailyCare.js')),
    menuData: require(path.join(ROOT, 'utils/menuData.js')),
    solidFood: require(path.join(ROOT, 'utils/solidFood.js')),
    foodUnlock: require(path.join(ROOT, 'utils/foodUnlock.js')),
    menuStorage: require(path.join(ROOT, 'utils/menuStorage.js')),
    withChartCanvas: require(path.join(ROOT, 'utils/chartCanvas.js')).withChartCanvas,
    createRequestId: () => 'req-test'
  }
  const assertDisjoint = (groupName, entries) => {
    const seen = new Map()
    for (const [modName, methods] of entries) {
      for (const key of Object.keys(methods)) {
        assert.ok(!seen.has(key), `${groupName}/${modName}.js collides with ${seen.get(key)} on method "${key}"`)
        seen.set(key, modName)
      }
    }
  }
  assertDisjoint('pages/index', [
    ['review', require(path.join(ROOT, 'pages/index/review.js')).createReviewMethods(stubDeps)],
    ['supplement', require(path.join(ROOT, 'pages/index/supplement.js')).createSupplementMethods(stubDeps)],
    ['dailyCare', require(path.join(ROOT, 'pages/index/dailyCare.js')).createDailyCareMethods(stubDeps)],
    ['quickFeed', require(path.join(ROOT, 'pages/index/quickFeed.js')).createQuickFeedMethods(stubDeps)]
  ])
  assertDisjoint('pages/sleep', [
    ['nightRating', require(path.join(ROOT, 'pages/sleep/nightRating.js')).createNightRatingMethods(stubDeps)],
    ['napForm', require(path.join(ROOT, 'pages/sleep/napForm.js')).createNapFormMethods(stubDeps)]
  ])
  assertDisjoint('pages/add', [
    ['solidFoodPicker', require(path.join(ROOT, 'pages/add/solidFoodPicker.js')).createSolidFoodPickerMethods(stubDeps)],
    ['trialSync', require(path.join(ROOT, 'pages/add/trialSync.js')).createTrialSyncMethods(stubDeps)]
  ])
  const sleepStatsMod = require(path.join(ROOT, 'pages/stats/sleepStats.js')).createSleepStatsMethods(stubDeps)
  const feedingChartMod = require(path.join(ROOT, 'pages/stats/feedingChart.js')).createFeedingChartMethods(stubDeps)
  assert.ok(Object.keys(sleepStatsMod).length >= 10, 'pages/stats/sleepStats.js should export sleep stats methods')
  assert.ok(Object.keys(feedingChartMod).length >= 10, 'pages/stats/feedingChart.js should export chart methods')
  assertDisjoint('pages/stats', [
    ['sleepStats', sleepStatsMod],
    ['feedingChart', feedingChartMod]
  ])

  const { mergePageModules } = require(path.join(ROOT, 'utils/mergePageModules.js'))
  assert.throws(() => mergePageModules('demo', { dup() {} }, { dup() {} }), /Duplicate demo page property: dup/)
})

test('reloading split entry pages injects fresh pageSnapshot into all extracted sub-modules', async () => {
  // First load warms sub-module require.cache entries
  loadPageDef(path.join(ROOT, 'pages/index/index.js'))
  loadPageDef(path.join(ROOT, 'pages/sleep/sleep.js'))
  loadPageDef(path.join(ROOT, 'pages/add/add.js'))
  // Now evict ONLY pageSnapshot.js and entry pages (mirroring existing tests)
  const snapshotPath = require.resolve(path.join(ROOT, 'utils/pageSnapshot.js'))
  delete require.cache[snapshotPath]
  const freshSnapshot = require(snapshotPath)
  const indexDef = loadPageDef(path.join(ROOT, 'pages/index/index.js'))
  const sleepDef = loadPageDef(path.join(ROOT, 'pages/sleep/sleep.js'))
  const addDef = loadPageDef(path.join(ROOT, 'pages/add/add.js'))

  const prevWx = global.wx
  global.wx = {
    getStorageSync: () => 'FAM',
    setStorageSync() {},
    removeStorage({ success }) { if (success) success() },
    showToast() {},
    cloud: {
      callFunction: () => Promise.resolve({ result: { success: true, data: [] } })
    }
  }
  try {
    freshSnapshot.write('supplement', 'k1', true)
    const today = require(path.join(ROOT, 'utils/date.js')).todayStr()
    const page = {
      ...indexDef,
      _homeActive: true,
      _homeGeneration: 1,
      data: {
        ...JSON.parse(JSON.stringify(indexDef.data)),
        familyCode: 'FAM',
        todayDate: today,
        currentDate: today,
        supplementReminder: { visible: true, day: 10, name: 'VD', nextName: 'VAD', taken: false }
      },
      setData(patch) { Object.assign(this.data, patch) }
    }
    page.toggleSupplementTaken()
    await new Promise(resolve => setImmediate(resolve))
    assert.strictEqual(freshSnapshot.read('supplement', 'k1'), null, 'index sub-module must invalidate the freshly reloaded pageSnapshot instance')

    freshSnapshot.write('sleep', 'k2', [])
    const sleepPage = {
      ...sleepDef,
      _active: true,
      _unloaded: false,
      data: {
        ...JSON.parse(JSON.stringify(sleepDef.data)),
        familyCode: 'FAM',
        today,
        selectedDate: today,
        nightReady: true,
        summary: { nightRating: { rating: 'good', startDate: today, note: '' } }
      },
      setData(patch) { Object.assign(this.data, patch) }
    }
    await sleepPage.clearNightRating()
    assert.strictEqual(freshSnapshot.read('sleep', 'k2'), null, 'sleep sub-module must invalidate the freshly reloaded pageSnapshot instance')

    let fetchedWithFresh = false
    const origFetch = freshSnapshot.fetch
    freshSnapshot.fetch = (...args) => { fetchedWithFresh = true; return origFetch.apply(freshSnapshot, args) }
    const addPage = {
      ...addDef,
      _addActive: true,
      _addGeneration: 1,
      data: { ...JSON.parse(JSON.stringify(addDef.data)), date: today },
      setData(patch) { Object.assign(this.data, patch) }
    }
    await addPage.loadSolidFoodQuickTags()
    freshSnapshot.fetch = origFetch
    assert.strictEqual(fetchedWithFresh, true, 'add sub-module must use the freshly reloaded pageSnapshot instance')
  } finally {
    global.wx = prevWx
  }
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
