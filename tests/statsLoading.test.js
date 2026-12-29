const assert = require('assert')
const Module = require('module')

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const flush = () => new Promise(resolve => setImmediate(resolve))
const tap = range => ({ currentTarget: { dataset: { range } } })
const daily = (date, total = 600) => ({ date, breast: total / 2, formula: total / 2, total,
  feedingCount: 5, stoolCount: 1, solidCount: 1, solidGrams: 30 })

function makeWorld(useRealSnapshot = false) {
  const world = { familyCode: 'stats-a', today: '2026-10-25', calls: [], writes: [], snapshots: new Map(), pending: new Map(), storage: new Map(), diskOperations: [], loading: 0, hidden: 0, toasts: [] }
  let snapshot = {
    key(parts) { return JSON.stringify(Object.keys(parts).sort().map(key => [key, parts[key]])) },
    read(scope, key) { return world.snapshots.get(scope + key) || null },
    write(scope, key, value) { world.writes.push({ scope, key, value }); world.snapshots.set(scope + key, value) },
    fetch(scope, key, loader) {
      const id = scope + key
      if (world.pending.has(id)) return world.pending.get(id)
      const promise = Promise.resolve().then(loader)
      world.pending.set(id, promise)
      const clear = () => { if (world.pending.get(id) === promise) world.pending.delete(id) }
      promise.then(clear, clear)
      return promise
    }
  }
  if (useRealSnapshot) {
    const snapshotPath = require.resolve('../utils/pageSnapshot.js')
    delete require.cache[snapshotPath]
    const real = require(snapshotPath)
    snapshot = { ...real, write(scope, key, value) { world.writes.push({ scope, key, value }); real.write(scope, key, value) } }
  }
  world.snapshot = snapshot
  world.key = range => snapshot.key({ operation: 'getStats', familyCode: world.familyCode, range, cutoffDate: world.today })
  world.seed = (range, rows) => world.snapshots.set('stats' + world.key(range), rows)
  world.resolve = (index, rows) => world.calls[index].resolve({ result: { success: true, dailyStats: rows } })
  world.install = () => {
    global.wx = {
      getStorageSync(key) { return key === 'familyCode' ? world.familyCode : world.storage.get(key) },
      setStorage(options) { world.diskOperations.push(() => { world.storage.set(options.key, options.data); options.success() }) },
      removeStorage(options) { world.diskOperations.push(() => { world.storage.delete(options.key); options.success() }) },
      showLoading() { world.loading += 1 },
      hideLoading() { world.hidden += 1 },
      showToast(options) { world.toasts.push(options.title) },
      cloud: { callFunction(options) { const read = deferred(); world.calls.push({ ...read, options }); return read.promise } }
    }
  }
  const originalLoad = Module._load
  const filename = require.resolve('../pages/stats/stats.js')
  let config
  global.Page = value => { config = value }
  try {
    delete require.cache[filename]
    Module._load = function(request, parent, isMain) {
      if (request === '../../utils/pageSnapshot.js') return snapshot
      if (request === '../../utils/date.js') return { todayStr: () => world.today }
      return originalLoad.call(this, request, parent, isMain)
    }
    require(filename)
  } finally { Module._load = originalLoad }
  world.page = overrides => {
    world.install()
    const patches = []
    const page = { ...config, data: { ...JSON.parse(JSON.stringify(config.data)), ...overrides },
      setData(patch, callback) { patches.push(patch); Object.assign(this.data, patch); if (callback) callback() },
      drawChart(rows) { this.draws.push(rows) }, draws: [], patches }
    return page
  }
  return world
}

let failures = 0
async function test(name, fn) {
  try { await fn(); console.log('ok - ' + name) }
  catch (err) { failures += 1; console.error('not ok - ' + name); console.error(err.message) }
}

;(async () => {
  await test('water totals survive month drill-down and chart selection without changing milk averages', async () => {
    const world = makeWorld(), page = world.page({ range: 'all' })
    page.onShow()
    await flush()
    world.resolve(0, [
      { date: '2026-10-24', waterMl: 50, total: 0, breast: 0, formula: 0 },
      { ...daily('2026-10-23'), waterMl: 25 },
      daily('2026-09-30')
    ])
    await flush()
    assert.strictEqual(page.data.stats.totalWaterMl, 75)
    assert.strictEqual(page.data.stats.totalMilk, 1200)
    assert.deepStrictEqual(page.data.monthList.map(m => [m.month, m.days, m.waterMl]), [
      ['2026-10', 2, 75], ['2026-09', 1, 0]
    ])
    page.onMonthTap({ currentTarget: { dataset: { month: '2026-10' } } })
    assert.deepStrictEqual(page.data.displayDailyStats.map(day => day.waterMl), [25, 50])
    assert.strictEqual(page.data.hasChartWater, true)
    assert.strictEqual(page.data.chartMetric, 'all')
    page.switchChartMetric({ currentTarget: { dataset: { metric: 'water' } } })
    assert.strictEqual(page.data.chartMetric, 'water')
    assert.strictEqual(page.data.stats.totalCount, 5)
    assert.deepStrictEqual(page.data.avgStats, { days: 1, milk: 600, breast: 300, formula: 300 })
    page.data.chartHitAreas = [page.createHitArea(0, 0, 20, 20, page._dailyStats[1])]
    page.onChartTap({ detail: { x: 10, y: 10 } })
    assert.strictEqual(page.data.selectedChartItem.waterMl, 50)
    assert.strictEqual(page.data.stats.totalWaterMl, 50)
    assert.strictEqual(page.data.stats.totalMilk, 0)
    assert.strictEqual(page.data.avgStats.days, 0)
    page.backToMonthList()
    assert.strictEqual(page.data.stats.totalWaterMl, 75)
    assert.strictEqual(page.data.hasChartWater, false)
    assert.strictEqual(page.data.chartMetric, 'all')
    // 切到没有饮水记录的旧月份时不能切进仅饮水视图
    page.onMonthTap({ currentTarget: { dataset: { month: '2026-09' } } })
    assert.strictEqual(page.data.hasChartWater, false)
    page.switchChartMetric({ currentTarget: { dataset: { metric: 'water' } } })
    assert.strictEqual(page.data.chartMetric, 'all')
  })

  await test('all-time stats send monthly summaries rather than three full daily arrays', async () => {
    const world = makeWorld(), page = world.page({ range: 'all' })
    const rows = Array.from({ length: 365 }, (_, i) => daily(new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)))
    page.onShow()
    await flush()
    world.resolve(0, rows)
    await flush()
    const bytes = page.patches.reduce((sum, patch) => sum + Buffer.byteLength(JSON.stringify(patch)), 0)
    assert.ok(bytes < 16000, '365-day month view must send under 16KB; got ' + bytes)
    assert.strictEqual(page.data.viewMode, 'monthList')
    assert.strictEqual(page.data.monthList.length, 12)
    assert.deepStrictEqual(page.data.displayDailyStats, [])
    assert.strictEqual(page.data.allDailyStats, undefined)
    assert.strictEqual(page.data.dailyStats, undefined)
    assert.strictEqual(page._allDailyStats.length, 365)
    page.onMonthTap({ currentTarget: { dataset: { month: '2025-01' } } })
    assert.strictEqual(page.data.displayDailyStats.length, 31)
    assert.strictEqual(page.data.stats.totalMilk, 31 * 600)
    page.backToMonthList()
    assert.deepStrictEqual(page.data.displayDailyStats, [])
    assert.strictEqual(page.data.stats.totalMilk, 365 * 600)
    console.log('stats payload: 365 days, ' + bytes + ' bytes')
  })

  await test('clicking the selected range does not restart its request', async () => {
    const world = makeWorld(), page = world.page()
    page.onShow()
    page.switchRange(tap('7'))
    await flush()
    assert.strictEqual(world.calls.length, 1)
    world.resolve(0, [daily('2026-10-24')])
    await flush()
  })

  await test('a request crossing Beijing midnight reloads the new cutoff after success or failure', async () => {
    for (const fail of [false, true]) {
      const world = makeWorld(true), page = world.page()
      const pending = page.onShow()
      await flush()
      world.today = '2026-10-26'
      if (fail) world.calls[0].reject(new Error('old request failed'))
      else world.resolve(0, [daily('2026-10-24', 100)])
      await flush()
      assert.strictEqual(world.calls.length, 2)
      assert.strictEqual(world.writes.length, 0)
      world.resolve(1, [daily('2026-10-25', 500)])
      await pending
      await flush()
      assert.strictEqual(page.data.showStats, true)
      assert.strictEqual(page.data.stats.totalMilk, 500)
      assert.strictEqual(world.writes.length, 1)
      assert.strictEqual(world.writes[0].key, world.key('7'))
      assert.strictEqual(page._statsLoading, false)
    }
  })

  await test('tapping the same range after midnight refreshes old data', async () => {
    const world = makeWorld(), page = world.page()
    page.onShow()
    await flush()
    world.resolve(0, [daily('2026-10-24', 750)])
    await flush()
    world.today = '2026-10-26'
    page.switchRange(tap('7'))
    await flush()
    assert.strictEqual(world.calls.length, 2)
    assert.strictEqual(page.data.showStats, false)
    world.resolve(1, [daily('2026-10-25', 600)])
    await flush()
    assert.strictEqual(page.data.stats.totalMilk, 600)
  })

  await test('cached stats display before the network and still refresh without a loading overlay', async () => {
    const world = makeWorld()
    world.seed('7', [daily('2026-10-24', 400)])
    const page = world.page()
    page.onShow()
    assert.strictEqual(page.data.stats.totalMilk, 400)
    assert.strictEqual(world.loading, 0)
    await flush()
    assert.strictEqual(world.calls.length, 1)
    world.resolve(0, [daily('2026-10-24', 500)])
    await flush()
    assert.strictEqual(page.data.stats.totalMilk, 500)
    assert.strictEqual(world.writes.length, 1)
  })

  await test('hidden and unloaded pages ignore delayed responses and never write snapshots', async () => {
    for (const method of ['onHide', 'onUnload']) {
      const world = makeWorld(), page = world.page()
      page.onShow()
      await flush()
      page[method]()
      const patches = page.patches.length
      const draws = page.draws.length
      world.resolve(0, [daily('2026-10-24')])
      await flush()
      assert.strictEqual(page.patches.length, patches)
      assert.strictEqual(page.draws.length, draws)
      assert.strictEqual(world.writes.length, 0)
    }
  })

  await test('late failures after hiding do not show errors or cache anything', async () => {
    const world = makeWorld(), page = world.page()
    page.onShow()
    await flush()
    page.onHide()
    world.calls[0].reject(new Error('request finished after leaving'))
    await flush()
    assert.deepStrictEqual(world.toasts, [])
    assert.strictEqual(world.writes.length, 0)
  })

  await test('changing family clears the previous family immediately when there is no matching snapshot', async () => {
    const world = makeWorld()
    world.seed('7', [daily('2026-10-24')])
    const page = world.page()
    page.onShow()
    await flush()
    page.onHide()
    world.familyCode = 'stats-b'
    page.onShow()
    assert.strictEqual(page.data.stats.totalMilk, 0)
    assert.deepStrictEqual(page.data.displayDailyStats, [])
    assert.deepStrictEqual(page._allDailyStats, [])
    await flush()
    world.resolve(0, [daily('2026-10-24', 900)])
    world.resolve(1, [daily('2026-10-24', 300)])
    await flush()
    assert.strictEqual(page.data.stats.totalMilk, 300)
    assert.strictEqual(world.writes.length, 1)
    assert.strictEqual(world.writes[0].key, world.key('7'))
  })

  await test('range, cutoff date and request generation isolate results while pending reads are shared', async () => {
    const world = makeWorld(), page = world.page()
    page.onShow()
    await flush()
    page.onHide()
    page.onShow()
    await flush()
    assert.strictEqual(world.calls.length, 1, 'same-query in-flight read should be shared')
    page.switchRange(tap('30'))
    await flush()
    world.resolve(1, [daily('2026-10-20', 300)])
    await flush()
    world.resolve(0, [daily('2026-10-24', 900)])
    await flush()
    assert.strictEqual(page.data.stats.totalMilk, 300)
    assert.strictEqual(world.writes.length, 1)
    page.onHide()
    world.today = '2026-10-26'
    page.onShow()
    assert.strictEqual(page.data.stats.totalMilk, 0, 'new Beijing cutoff cannot reuse yesterday\'s display')
    await flush()
    world.resolve(2, [daily('2026-10-25', 450)])
    await flush()
    assert.strictEqual(page.data.stats.totalMilk, 450)
  })

  await test('failed refresh preserves matching cached stats without caching a failure', async () => {
    const world = makeWorld()
    world.seed('7', [daily('2026-10-24', 400)])
    const page = world.page()
    page.onShow()
    await flush()
    world.calls[0].resolve({ result: { success: false, error: 'temporarily unavailable', dailyStats: [] } })
    const originalError = console.error
    try { console.error = () => {}; await flush() } finally { console.error = originalError }
    assert.strictEqual(page.data.stats.totalMilk, 400)
    assert.strictEqual(world.writes.length, 0)
    assert.ok(page.data.loadError.includes('上次'))
  })

  await test('a getStats process exit shows a retry on the same range without reporting zero consumption', async () => {
    const world = makeWorld(true), page = world.page()
    const originalError = console.error
    const errors = []
    try {
      console.error = error => errors.push(error)
      const first = page.onShow()
      await flush()
      const exit = { errCode: -504002, errMsg: 'functions execute fail | 145 code exit unexpected' }
      world.calls[0].reject(exit)
      await first
      assert.strictEqual(errors[0], exit)
      assert.ok(page.data.loadError.includes('-504002'))
      assert.strictEqual(page.data.showStats, false)
      assert.strictEqual(world.writes.length, 0)
      const retry = page.switchRange(tap('7'))
      await flush()
      assert.strictEqual(world.calls.length, 2)
      world.resolve(1, [daily('2026-10-24', 500)])
      await retry
      assert.strictEqual(page.data.loadError, '')
      assert.strictEqual(page.data.showStats, true)
      assert.strictEqual(page.data.stats.totalMilk, 500)
    } finally { console.error = originalError }
  })

  await test('a stalled request times out, releases the pending key and ignores its late response', async () => {
    const world = makeWorld(true), page = world.page()
    const originalTimeout = global.setTimeout
    const originalError = console.error
    let expire
    try {
      console.error = () => {}
      global.setTimeout = callback => { expire = callback; return 1 }
      const first = page.onShow()
      await flush()
      assert.strictEqual(typeof expire, 'function')
      expire()
      await first
      assert.ok(page.data.loadError.includes('超时'))
      assert.strictEqual(page._statsLoading, false)
      const retry = page.loadStats()
      await flush()
      world.resolve(1, [daily('2026-10-24', 600)])
      await retry
      world.resolve(0, [daily('2026-10-24', 100)])
      await flush()
      assert.strictEqual(page.data.stats.totalMilk, 600)
      assert.strictEqual(world.writes.length, 1)
    } finally {
      global.setTimeout = originalTimeout
      console.error = originalError
    }
  })

  await test('invalid cached dates do not prevent reloading, and cloud errors retain their cause', async () => {
    const world = makeWorld(), page = world.page({ range: 'all' })
    world.seed('all', [daily(null)])
    const originalError = console.error
    const errors = []
    try {
      console.error = error => errors.push(error)
      const read = page.onShow()
      await flush()
      assert.strictEqual(world.calls.length, 1)
      world.calls[0].resolve({ result: { success: false, error: 'simulated query failure' } })
      await read
      assert.strictEqual(errors[0].message, 'simulated query failure')
      assert.strictEqual(world.writes.length, 0)
    } finally { console.error = originalError }
  })

  await test('chart selection reads the private current range without sending its whole source again', async () => {
    const world = makeWorld(), page = world.page()
    page.onShow()
    await flush()
    world.resolve(0, [daily('2026-10-24', 400), daily('2026-10-23', 700)])
    await flush()
    page.data.chartHitAreas = [page.createHitArea(0, 0, 20, 20, page._dailyStats[1])]
    page.onChartTap({ detail: { x: 10, y: 10 } })
    assert.strictEqual(page.data.stats.totalMilk, 700)
    assert.strictEqual(page.data.displayDailyStats.length, 1)
    assert.strictEqual(page.data.selectedChartItem.date, '2026-10-23')
    assert.strictEqual(page._dailyStats.length, 2)
    assert.strictEqual(page.data.dailyStats, undefined)
    assert.strictEqual(world.calls.length, 1)

    // 再点同一柱子可取消选中并恢复整个周期的汇总
    page.onChartTap({ detail: { x: 10, y: 10 } })
    assert.strictEqual(page.data.selectedChartItem, null)
    assert.strictEqual(page.data.stats.totalMilk, 1100)
    assert.strictEqual(page.data.displayDailyStats.length, 2)
  })

  await test('real touchstart+tap selects once, second tap deselects, and empty-area tap or button clears selection', async () => {
    const world = makeWorld(), page = world.page()
    page.onShow()
    await flush()
    world.resolve(0, [daily('2026-10-24', 400), daily('2026-10-23', 700)])
    await flush()
    page.data.chartHitAreas = [
      page.createHitArea(0, 0, 20, 20, page._dailyStats[0]),
      page.createHitArea(30, 0, 20, 20, page._dailyStats[1])
    ]
    // 第一次点击：真机 touchstart 是画布坐标，随后的 tap e.detail 是带视口偏移的坐标，必须保持选中
    page.onChartTouch({ type: 'touchstart', touches: [{ x: 10, y: 10 }] })
    page.onChartTap({ detail: { x: 25, y: 310 } })
    assert.strictEqual(page.data.selectedChartItem.date, '2026-10-24')
    assert.strictEqual(page.data.stats.totalMilk, 400)

    // 第二次点击同一柱子：touchstart + 视口偏移 tap 取消选中
    page.onChartTouch({ type: 'touchstart', touches: [{ x: 10, y: 10 }] })
    page.onChartTap({ detail: { x: 25, y: 310 } })
    assert.strictEqual(page.data.selectedChartItem, null)
    assert.strictEqual(page.data.stats.totalMilk, 1100)

    // 选中后点击画布空白区域恢复全部
    page.onChartTouch({ type: 'touchstart', touches: [{ x: 40, y: 10 }] })
    page.onChartTap({ detail: { x: 55, y: 310 } })
    assert.strictEqual(page.data.selectedChartItem.date, '2026-10-23')
    page.onChartTouch({ type: 'touchstart', touches: [{ x: 200, y: 10 }] })
    page.onChartTap({ detail: { x: 215, y: 310 } })
    assert.strictEqual(page.data.selectedChartItem, null)
    assert.strictEqual(page.data.displayDailyStats.length, 2)

    // 滑动切换后再松手不应误清选中
    page.onChartTouch({ type: 'touchstart', touches: [{ x: 10, y: 10 }] })
    page.onChartTouch({ type: 'touchmove', touches: [{ x: 40, y: 10 }] })
    page.onChartTap({ detail: { x: 55, y: 310 } })
    assert.strictEqual(page.data.selectedChartItem.date, '2026-10-23')

    // clearChartSelection 按钮同样可恢复全部
    page.clearChartSelection()
    assert.strictEqual(page.data.selectedChartItem, null)
    assert.strictEqual(page.data.stats.totalMilk, 1100)
    const template = require('fs').readFileSync(require('path').join(__dirname, '../pages/stats/stats.wxml'), 'utf8')
    assert.ok(template.includes('bindtap="clearChartSelection"'))
  })

  await test('a lost family code clears old records and invalidates the pending result', async () => {
    const world = makeWorld()
    world.seed('7', [daily('2026-10-24', 400)])
    const page = world.page()
    page.onShow()
    await flush()
    world.familyCode = ''
    page.onShow()
    assert.strictEqual(page.data.stats.totalMilk, 0)
    assert.deepStrictEqual(page._allDailyStats, [])
    world.resolve(0, [daily('2026-10-24', 900)])
    await flush()
    assert.strictEqual(world.writes.length, 0)
    assert.strictEqual(page.data.stats.totalMilk, 0)
  })

  await test('real snapshot storage hydrates a matching family and persists only the current family after refresh', async () => {
    const world = makeWorld(true)
    world.storage.set('pageSnapshot:v1:stats', {
      scope: 'stats', key: world.key('7'), savedAt: Date.now(), value: [daily('2026-10-24', 400)]
    })
    const page = world.page()
    page.onShow()
    assert.strictEqual(page.data.stats.totalMilk, 400, 'disk snapshot must paint before the pending cloud read')
    assert.strictEqual(world.loading, 0)
    await flush()
    page.onHide()
    world.familyCode = 'stats-b'
    page.onShow()
    assert.strictEqual(page.data.stats.totalMilk, 0)
    await flush()
    world.resolve(0, [daily('2026-10-24', 900)])
    await flush()
    assert.strictEqual(world.writes.length, 0)
    world.resolve(1, [daily('2026-10-24', 300)])
    await flush()
    assert.strictEqual(world.writes.length, 1)
    assert.strictEqual(world.diskOperations.length, 1)
    while (world.diskOperations.length) world.diskOperations.shift()()
    assert.strictEqual(world.storage.get('pageSnapshot:v1:stats').key, world.key('7'))
    assert.strictEqual(world.storage.get('pageSnapshot:v1:stats').value[0].total, 300)
    page.onHide()
    const reopened = world.page()
    reopened.onShow()
    assert.strictEqual(reopened.data.stats.totalMilk, 300)
    await flush()
    assert.strictEqual(world.calls.length, 3, 'memory snapshot must still refresh')
    world.resolve(2, [daily('2026-10-24', 350)])
    await flush()
    assert.strictEqual(reopened.data.stats.totalMilk, 350)
    while (world.diskOperations.length) world.diskOperations.shift()()
  })

  await test('sleep stats tab aligns night calendar to sleep night date, matches same-day feeding, and redraws feeding chart when returning', async () => {
    const world = makeWorld()
    const navigated = []
    const page = world.page()
    wx.navigateTo = opts => navigated.push(opts.url)
    page.onShow()
    await flush()
    world.resolve(0, [daily('2026-10-24', 680)])
    await flush()
    const drawsBeforeSleep = page.draws.length

    // 切到睡眠统计页签：拉取本月（含月末当晚存于次月 1 日的记录）+ 近 14 晚与当日喂养辅助上下文
    page.switchStatsSection({ currentTarget: { dataset: { section: 'sleep' } } })
    await flush()
    assert.strictEqual(page.data.statsSection, 'sleep')
    const feedCall = world.calls.find(c => c.options.name === 'getStats' && c.options.data.range === 'all')
    const sleepCall = world.calls.find(c => c.options.name === 'sleepRecord' && c.options.data.action === 'list')
    assert.ok(sleepCall, 'sleep section must query sleepRecord list')
    assert.strictEqual(sleepCall.options.data.startDate, '2026-10-01')
    assert.strictEqual(sleepCall.options.data.endDateExclusive, '2026-11-02')
    sleepCall.resolve({
      result: {
        success: true,
        data: [
          // 存于起床日 10-25 -> 归属入睡当晚 10-24（昨晚）
          { _id: 'n1', recordType: 'night_rating', startDate: '2026-10-25', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '自主接觉', ongoing: false },
          // 存于起床日 10-24 -> 归属入睡当晚 10-23（1+1 良）
          { _id: 'n2', recordType: 'night_rating', startDate: '2026-10-24', wakeCount: 2, firstHalfWakeCount: 1, secondHalfWakeCount: 1, rating: 'fair', note: '各醒一次', ongoing: false },
          // 存于起床日 10-16 -> 归属入睡当晚 10-15（旧记录 4次 差）
          { _id: 'n3', recordType: 'night_rating', startDate: '2026-10-16', wakeCount: 4, rating: 'poor', note: '哭闹', ongoing: false }
        ]
      }
    })
    if (feedCall) {
      feedCall.resolve({
        result: {
          success: true,
          dailyStats: [
            { date: '2026-10-24', total: 720, breast: 0, formula: 720, waterMl: 60, stoolCount: 1 },
            { date: '2026-10-23', total: 650, breast: 0, formula: 650, waterMl: 40, stoolCount: 2 }
          ]
        }
      })
    }
    await flush()
    assert.strictEqual(page.data.sleepMonth, '2026-10')
    assert.strictEqual(page.data.sleepMonthLabel, '2026年10月')
    assert.strictEqual(page.data.sleepSummary.recordedNights, 3)
    assert.strictEqual(page.data.sleepSummary.goodCount, 1)
    assert.strictEqual(page.data.sleepSummary.fairCount, 1)
    assert.strictEqual(page.data.sleepSummary.poorCount, 1)
    assert.strictEqual(page.data.sleepSummary.halfWakeNights, 2)
    assert.strictEqual(page.data.sleepSummary.avgFirstHalfWake, 0.5)
    assert.strictEqual(page.data.sleepSummary.avgSecondHalfWake, 1)
    assert.strictEqual(page.data.sleepSummary.firstHalfPct, 33)
    assert.strictEqual(page.data.sleepSummary.secondHalfPct, 67)
    assert.strictEqual(page.data.sleepTrend.visible, true)
    assert.strictEqual(page.data.sleepTrend.tone, 'better')
    assert.ok(page.data.sleepTrend.halfSummary.includes('前半夜均 0.5 次'))
    // 默认选中昨晚（10-24），并且喂养联动严格对齐当日（10-24），不再错位到前天
    assert.strictEqual(page.data.selectedSleepDate, '2026-10-24')
    assert.strictEqual(page.data.selectedSleepDay.isLastNight, true)
    assert.strictEqual(page.data.selectedSleepDay.wakeDate, '2026-10-25')
    assert.strictEqual(page.data.selectedSleepDay.halfWakeDetailText, '前半夜(入睡–01:00) 0 次 · 后半夜(01:00–起床) 1 次')
    const oct24Cell = page.data.sleepCalendarCells.find(c => c.date === '2026-10-24')
    const oct15Cell = page.data.sleepCalendarCells.find(c => c.date === '2026-10-15')
    assert.strictEqual(oct24Cell.wakeShortText, '0+1')
    assert.strictEqual(oct15Cell.wakeShortText, '4次')
    assert.strictEqual(page.data.sleepNightItems[0].date, '2026-10-24')
    assert.strictEqual(page.data.sleepNightItems[0].wakeDate, '2026-10-25')
    assert.strictEqual(page.data.sleepNightItems[0].halfWakeCompactText, '前0+后1')
    assert.ok(page.data.selectedSleepDay.dayFeedingText.includes('当日(10-24)'))
    assert.ok(page.data.selectedSleepDay.dayFeedingText.includes('奶量 720ml'))
    assert.ok(page.data.selectedSleepDay.dayFeedingText.includes('饮水 60ml'))

    // 切上个月并拒绝跳到未来月份；点「今」可回到当月昨晚
    page.nextSleepMonth()
    assert.strictEqual(page.data.sleepMonth, '2026-10', 'nextSleepMonth must not advance past current month')
    page.prevSleepMonth()
    await flush()
    const sepCall = world.calls[world.calls.length - 1]
    assert.strictEqual(sepCall.options.name, 'sleepRecord')
    assert.strictEqual(sepCall.options.data.startDate, '2026-09-01')
    assert.strictEqual(sepCall.options.data.endDateExclusive, '2026-10-02')
    sepCall.resolve({ result: { success: true, data: [] } })
    await flush()
    assert.strictEqual(page.data.sleepMonth, '2026-09')
    assert.strictEqual(page.data.sleepTrend.visible, false)
    page.goSleepTodayMonth()
    await flush()
    const octRefresh = world.calls[world.calls.length - 1]
    octRefresh.resolve({
      result: {
        success: true,
        data: [
          { _id: 'n1', recordType: 'night_rating', startDate: '2026-10-25', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '自主接觉', ongoing: false },
          { _id: 'n2', recordType: 'night_rating', startDate: '2026-10-24', wakeCount: 2, firstHalfWakeCount: 1, secondHalfWakeCount: 1, rating: 'fair', note: '各醒一次', ongoing: false }
        ]
      }
    })
    await flush()
    assert.strictEqual(page.data.sleepMonth, '2026-10')
    assert.strictEqual(page.data.selectedSleepDate, '2026-10-24')

    // 点击未来日期被忽略，点击历史日期（10-23 晚）切换选中并按对应起床日（10-24）跳转编辑
    page.onSleepDayTap({ currentTarget: { dataset: { date: '2026-10-28' } } })
    assert.strictEqual(page.data.selectedSleepDate, '2026-10-24')
    page.onSleepDayTap({ currentTarget: { dataset: { date: '2026-10-23' } } })
    assert.strictEqual(page.data.selectedSleepDate, '2026-10-23')
    assert.ok(page.data.selectedSleepDay.dayFeedingText.includes('当日(10-23)') && page.data.selectedSleepDay.dayFeedingText.includes('奶量 650ml'))
    page.toggleSleepDetail()
    assert.strictEqual(page.data.sleepShowDetail, true)
    page.goSleepForDate({ currentTarget: { dataset: { date: '2026-10-23', wakeDate: '2026-10-24' } } })
    assert.strictEqual(navigated[0], '/pages/sleep/sleep?date=2026-10-24')
    // 点今天（10-25，今晚未睡）跳转时限幅到今天（用于记今日小睡），不得传未来日期
    page.goSleepForDate({ currentTarget: { dataset: { date: '2026-10-25', wakeDate: '2026-10-26' } } })
    assert.strictEqual(navigated[1], '/pages/sleep/sleep?date=2026-10-25')

    // 离开修改喂养记录后回到睡眠统计，必须重新校验当日喂养上下文；切回喂养统计时重绘并重新拉取喂养数据
    page.onHide()
    world.snapshots.clear()
    page.onShow()
    await flush()
    const revalFeedCall = world.calls.slice().reverse().find(c => c.options.name === 'getStats' && c.options.data.range === 'all')
    const revalSleepCall = world.calls.slice().reverse().find(c => c.options.name === 'sleepRecord' && c.options.data.action === 'list')
    assert.ok(revalFeedCall && revalFeedCall !== feedCall, 'returning to sleep stats after feeding mutation must revalidate feeding context')
    revalSleepCall.resolve({
      result: {
        success: true,
        data: [
          { _id: 'n1', recordType: 'night_rating', startDate: '2026-10-25', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '自主接觉', ongoing: false },
          { _id: 'n2', recordType: 'night_rating', startDate: '2026-10-24', wakeCount: 2, firstHalfWakeCount: 1, secondHalfWakeCount: 1, rating: 'fair', note: '各醒一次', ongoing: false }
        ]
      }
    })
    revalFeedCall.resolve({
      result: {
        success: true,
        dailyStats: [{ date: '2026-10-24', total: 810, breast: 0, formula: 810, waterMl: 90, stoolCount: 2 }]
      }
    })
    await flush()
    page.onSleepDayTap({ currentTarget: { dataset: { date: '2026-10-24' } } })
    assert.ok(page.data.selectedSleepDay.dayFeedingText.includes('奶量 810ml'), 'selected day must show refreshed same-day feeding')

    // 切回喂养统计时先重绘 canvas，同时后台刷新喂养统计
    const callsBeforeReturn = world.calls.length
    page.switchStatsSection({ currentTarget: { dataset: { section: 'feeding' } } })
    assert.strictEqual(page.data.statsSection, 'feeding')
    assert.strictEqual(page.draws.length, drawsBeforeSleep + 1, 'returning to feeding tab must redraw canvas after remount')
    await flush()
    assert.strictEqual(world.calls.length, callsBeforeReturn + 1, 'returning to feeding tab must refresh feeding stats')
    assert.strictEqual(world.calls[world.calls.length - 1].options.name, 'getStats')
    assert.strictEqual(world.calls[world.calls.length - 1].options.data.range, '7')
    world.calls[world.calls.length - 1].resolve({ result: { success: true, dailyStats: [daily('2026-10-24', 810)] } })
    await flush()
    assert.strictEqual(page.data.stats.totalMilk, 810)

    // 每月 1 日打开睡眠统计时默认展示上月（含上月末晚），避免月初空白页
    const firstOfMonthWorld = makeWorld()
    firstOfMonthWorld.today = '2026-11-01'
    const firstPage = firstOfMonthWorld.page({ statsSection: 'sleep' })
    firstPage.onShow()
    await flush()
    const firstSleepCall = firstOfMonthWorld.calls.find(c => c.options.name === 'sleepRecord')
    assert.strictEqual(firstPage.data.sleepMonth, '2026-10')
    assert.strictEqual(firstSleepCall.options.data.startDate, '2026-10-01')
    assert.strictEqual(firstSleepCall.options.data.endDateExclusive, '2026-11-02')
    firstSleepCall.resolve({
      result: {
        success: true,
        data: [
          { _id: 'oct31', recordType: 'night_rating', startDate: '2026-11-01', wakeCount: 2, firstHalfWakeCount: 1, secondHalfWakeCount: 1, rating: 'fair', ongoing: false }
        ]
      }
    })
    await flush()
    assert.strictEqual(firstPage.data.selectedSleepDate, '2026-10-31')
    assert.strictEqual(firstPage.data.selectedSleepDay.rating, 'fair')
    assert.strictEqual(firstPage.data.selectedSleepDay.wakeDate, '2026-11-01')

    // 跨午夜后在同月点「今」或重新选择同月，必须重新拉取并刷新 sleepToday
    const midnightWorld = makeWorld()
    midnightWorld.today = '2026-10-25'
    const midPage = midnightWorld.page({ statsSection: 'sleep' })
    midPage.onShow()
    await flush()
    midnightWorld.calls.find(c => c.options.name === 'sleepRecord').resolve({ result: { success: true, data: [] } })
    const midFeed = midnightWorld.calls.find(c => c.options.name === 'getStats')
    if (midFeed) midFeed.resolve({ result: { success: true, dailyStats: [] } })
    await flush()
    assert.strictEqual(midPage.data.sleepToday, '2026-10-25')
    midnightWorld.today = '2026-10-26'
    const beforeGoToday = midnightWorld.calls.length
    midPage.goSleepTodayMonth()
    await flush()
    assert.ok(midnightWorld.calls.length > beforeGoToday, 'goSleepTodayMonth must refresh after midnight rollover')
    midnightWorld.calls[midnightWorld.calls.length - 1].resolve({ result: { success: true, data: [] } })
    await flush()
    assert.strictEqual(midPage.data.sleepToday, '2026-10-26')

    midnightWorld.today = '2026-10-27'
    const beforeMonthPick = midnightWorld.calls.length
    midPage.onSleepMonthPick({ detail: { value: '2026-10' } })
    await flush()
    assert.ok(midnightWorld.calls.length > beforeMonthPick, 'onSleepMonthPick must refresh same month after midnight rollover')
    midnightWorld.calls[midnightWorld.calls.length - 1].resolve({ result: { success: true, data: [] } })
    await flush()
    assert.strictEqual(midPage.data.sleepToday, '2026-10-27')

    // 缓存过期且带有 loadError 时切去睡眠再切回喂养，仍应立刻重绘已渲染的 canvas
    const errWorld = makeWorld()
    errWorld.seed('7', [daily('2026-10-24', 500)])
    const errPage = errWorld.page()
    errPage.onShow()
    await flush()
    const origErr = console.error
    try {
      console.error = () => {}
      errWorld.calls[0].reject(new Error('temporary refresh failure'))
      await flush()
    } finally { console.error = origErr }
    assert.ok(errPage.data.loadError)
    errWorld.snapshots.clear()
    const drawsBeforeTab = errPage.draws.length
    errPage.switchStatsSection({ currentTarget: { dataset: { section: 'sleep' } } })
    errPage.switchStatsSection({ currentTarget: { dataset: { section: 'feeding' } } })
    assert.strictEqual(errPage.draws.length, drawsBeforeTab + 1, 'cached feeding chart with loadError must still redraw when returning from sleep tab')
    await flush()
    errPage.onHide()
    errWorld.calls.forEach(c => c.resolve({ result: { success: true, dailyStats: [], data: [] } }))
    await flush()
  })

  process.exitCode = failures ? 1 : 0
})()
