const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const dateUtil = require('../utils/date.js')
const healthLog = require('../utils/healthLog.js')

const tests = []
function test(name, fn) { tests.push({ name, fn }) }
const flush = () => new Promise(resolve => setImmediate(resolve))

function loadCloudFunction(relPath, db, openid = 'user-1') {
  const filename = path.join(__dirname, '..', relPath)
  const mod = { exports: {} }
  const cloud = {
    init() {},
    DYNAMIC_CURRENT_ENV: 'TEST',
    database: () => db,
    getWXContext: () => ({ OPENID: openid })
  }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: mod,
    exports: mod.exports,
    console: { error() {} },
    require(id) {
      return id === 'wx-server-sdk' ? cloud : require(path.resolve(path.dirname(filename), id))
    }
  }, { filename })
  return mod.exports
}

function createFakeHealthDb({ missingInitially = false, seed = [] } = {}) {
  let exists = !missingInitially
  let nextId = 1
  const docs = seed.map(d => ({ ...d }))
  const createdCollections = []
  const command = {
    gte: value => ({ op: 'gte', value, and(other) { return { op: 'and', values: [this, other] } } }),
    lt: value => ({ op: 'lt', value, and(other) { return { op: 'and', values: [this, other] } } })
  }
  function matchCond(doc, cond) {
    return Object.entries(cond || {}).every(([k, v]) => {
      if (v && typeof v === 'object' && v.op) {
        if (v.op === 'gte') return doc[k] >= v.value
        if (v.op === 'lt') return doc[k] < v.value
        if (v.op === 'and') return v.values.every(sub => matchCond(doc, { [k]: sub }))
      }
      return doc[k] === v
    })
  }
  const db = {
    command,
    serverDate: () => 'SERVER_DATE',
    async createCollection(name) {
      createdCollections.push(name)
      exists = true
    },
    collection() {
      let whereCond = {}
      let skipN = 0
      let limitN = 200
      return {
        where(c) { whereCond = c; return this },
        orderBy() { return this },
        skip(n) { skipN = n; return this },
        limit(n) { limitN = n; return this },
        async get() {
          if (!exists) {
            const err = new Error('collection not exist')
            err.errCode = -502005
            throw err
          }
          const matched = docs.filter(d => matchCond(d, whereCond))
            .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.time || '').localeCompare(a.time || ''))
          return { data: matched.slice(skipN, skipN + limitN).map(d => ({ ...d })) }
        },
        async add({ data }) {
          if (!exists) {
            const err = new Error('collection not exist')
            err.errCode = -502005
            throw err
          }
          const _id = `h_${nextId++}`
          docs.push({ _id, ...data })
          return { _id }
        },
        doc(_id) {
          return {
            async update({ data }) {
              const target = docs.find(d => d._id === _id)
              if (!target) throw new Error('not found')
              Object.assign(target, data)
            },
            async remove() {
              const idx = docs.findIndex(d => d._id === _id)
              if (idx >= 0) docs.splice(idx, 1)
            }
          }
        }
      }
    }
  }
  return { db, docs, createdCollections }
}

test('healthLog computes antipyretic intervals, home banner, and doctor-visit summary accurately', () => {
  const nowTs = dateUtil.toBeijingTimestamp('2026-12-15', '15:00')
  const records = [
    { _id: '1', date: '2026-12-15', time: '12:30', temperature: 38.6, medicineName: '布洛芬(美林)', dosage: '2.5ml', symptoms: ['咳嗽'], note: '精神一般' },
    { _id: '2', date: '2026-12-15', time: '09:00', temperature: 38.2, medicineName: '对乙酰氨基酚(泰诺林)', dosage: '3ml', symptoms: ['流涕'], note: '' },
    { _id: '3', date: '2026-12-14', time: '10:00', temperature: 37.9, medicineName: '布洛芬(美林)', dosage: '2.5ml', symptoms: [], note: '' }
  ]

  const status = healthLog.getAntipyreticStatus(records, nowTs)
  assert.strictEqual(status.visible, true)
  assert.strictEqual(status.items.length, 2)
  // 最新是布洛芬（2h30m 前，需 6h -> 还差 3h30m）
  assert.strictEqual(status.items[0].key, 'ibuprofen')
  assert.strictEqual(status.items[0].canRetake, false)
  assert.strictEqual(status.items[0].elapsedMinutes, 150)
  assert.strictEqual(status.items[0].remainingMinutes, 210)
  assert.strictEqual(status.items[0].dosesIn24h, 1, 'dose > 24h ago must not count in 24h window')
  // 对乙酰氨基酚（6h 前，需 4h -> 已满参考间隔）
  assert.strictEqual(status.items[1].key, 'acetaminophen')
  assert.strictEqual(status.items[1].canRetake, true)

  const banner = healthLog.buildRecentHealthBanner(records, nowTs)
  assert.strictEqual(banner.visible, true)
  assert.strictEqual(banner.isFever, true)
  assert.ok(banner.title.includes('38.6℃'))
  assert.ok(banner.desc.includes('布洛芬'))

  const normalOnly = healthLog.buildRecentHealthBanner([
    { _id: '4', date: '2026-12-15', time: '14:00', temperature: 36.8, medicineName: '', symptoms: [] }
  ], nowTs)
  assert.strictEqual(normalOnly.visible, false, 'normal temperature without medicine must not show banner')

  // 先高烧后退烧到正常体温时，横幅仍展示最高温，同时“最近”必须显示最新正常体温而非旧高烧
  const cooledDown = healthLog.buildRecentHealthBanner([
    { _id: 'f1', date: '2026-12-15', time: '10:00', temperature: 39.0, medicineName: '', symptoms: [] },
    { _id: 'f2', date: '2026-12-15', time: '12:00', temperature: 36.8, medicineName: '', symptoms: [] }
  ], nowTs)
  assert.strictEqual(cooledDown.visible, true)
  assert.ok(cooledDown.title.includes('39.0℃'))
  assert.ok(cooledDown.desc.includes('12:00 36.8℃'), 'latest normal temperature must not be dropped from banner')

  const summary = healthLog.buildIllnessSummary(records, { days: 3, today: '2026-12-15', babyAgeText: '9 个月 21 天' })
  assert.ok(summary.includes('9 个月 21 天'))
  assert.ok(summary.includes('最高体温：38.6℃'))
  assert.ok(summary.includes('布洛芬(美林) 2.5ml'))
  const timeline = summary.split('详细时间线：')[1] || ''
  assert.ok(timeline.indexOf('12-14 10:00') >= 0 && timeline.indexOf('12-14 10:00') < timeline.indexOf('12-15 12:30'), 'timeline must be chronological')
})

test('healthRecord cloud function handles missing collection, validation, and family ownership', async () => {
  const { db, docs, createdCollections } = createFakeHealthDb({ missingInitially: true })
  const fn = loadCloudFunction('cloudfunctions/healthRecord/index.js', db)

  const emptyList = await fn.main({ action: 'list', familyCode: 'FAM-A' })
  assert.strictEqual(emptyList.success, true)
  assert.strictEqual(emptyList.data.length, 0)
  assert.strictEqual(createdCollections.length, 0, 'list must not create collection eagerly')

  const invalidTemp = await fn.main({
    action: 'add', familyCode: 'FAM-A',
    data: { date: '2026-12-15', time: '10:00', temperature: 45 }
  })
  assert.strictEqual(invalidTemp.success, false)

  const emptyContent = await fn.main({
    action: 'add', familyCode: 'FAM-A',
    data: { date: '2026-12-15', time: '10:00' }
  })
  assert.strictEqual(emptyContent.success, false)

  const added = await fn.main({
    action: 'add', familyCode: 'FAM-A',
    data: { date: '2026-12-15', time: '10:00', temperature: 38.44, medicineName: '布洛芬', dosage: '2.5ml', symptoms: ['咳嗽', '咳嗽'] }
  })
  assert.strictEqual(added.success, true)
  assert.deepStrictEqual(createdCollections, ['health_records'])
  assert.strictEqual(docs[0].temperature, 38.4)
  assert.deepStrictEqual(Array.from(docs[0].symptoms), ['咳嗽'])

  // 跨家庭修改/删除必须拒绝
  const foreignUpdate = await fn.main({
    action: 'update', familyCode: 'FAM-B', _id: added._id,
    data: { date: '2026-12-15', time: '10:00', note: 'hack' }
  })
  assert.strictEqual(foreignUpdate.success, false)
  const foreignRemove = await fn.main({ action: 'remove', familyCode: 'FAM-B', _id: added._id })
  assert.strictEqual(foreignRemove.success, false)
  assert.strictEqual(docs.length, 1)

  const updated = await fn.main({
    action: 'update', familyCode: 'FAM-A', _id: added._id,
    data: { date: '2026-12-15', time: '10:30', temperature: 37.8, note: '退热中' }
  })
  assert.strictEqual(updated.success, true)
  assert.strictEqual(docs[0].temperature, 37.8)

  const removed = await fn.main({ action: 'remove', familyCode: 'FAM-A', _id: added._id })
  assert.strictEqual(removed.success, true)
  assert.strictEqual(docs.length, 0)
})

test('homeSummary optionally fetches recentHealthRecords and degrades cleanly on error', async () => {
  for (const failHealth of [false, true]) {
    const queried = []
    const command = {}
    for (const op of ['lt', 'lte', 'gte', 'gt']) command[op] = value => ({ op, value, and(other) { return { op: 'and', values: [this, other] } } })
    const allHealth = Array.from({ length: 105 }, (_, i) => ({
      _id: `h${i + 1}`,
      date: '2026-12-15',
      time: `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
      temperature: i === 0 ? 39.0 : 36.8,
      medicineName: i === 0 ? '布洛芬' : '',
      dosage: i === 0 ? '2.5ml' : ''
    }))
    const db = {
      command,
      collection(name) {
        let skipN = 0
        let limitN = 100
        return {
          where(cond) { queried.push({ name, cond }); return this },
          orderBy() { return this },
          skip(n) { skipN = n; return this },
          limit(n) { limitN = n; return this },
          get() {
            if (name === 'health_records') {
              if (failHealth) return Promise.reject(new Error('collection not exist'))
              return Promise.resolve({ data: allHealth.slice(skipN, skipN + limitN) })
            }
            return Promise.resolve({ data: [] })
          }
        }
      }
    }
    const fn = loadCloudFunction('cloudfunctions/homeSummary/index.js', db)
    const res = await fn.main({ familyCode: 'FAM', date: '2026-12-15', recentHealthSince: '2026-12-14' })
    assert.strictEqual(res.success, true)
    assert.ok(queried.some(q => q.name === 'health_records'))
    if (failHealth) assert.strictEqual(res.recentHealthRecords, null)
    else assert.strictEqual(res.recentHealthRecords.length, 105, 'homeSummary must paginate full 24h health window')
  }
})

test('health page handlers match WXML and hide/show during save does not leave saving stuck', async () => {
  const storage = new Map([['familyCode', 'FAM-A'], ['babyBirthDate', '2026-02-24']])
  const calls = []
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    showToast() {}, showModal() {}, pageScrollTo() {}, setClipboardData() {},
    cloud: {
      callFunction(req) {
        let resolve, reject
        const promise = new Promise((yes, no) => { resolve = yes; reject = no })
        calls.push({ ...req, resolve, reject })
        return promise
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/health/health.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/health/health.js')

  const wxml = fs.readFileSync(path.join(__dirname, '../pages/health/health.wxml'), 'utf8')
  const handlers = [...wxml.matchAll(/(?:bind|catch)(?:tap|input|change)="([^"]+)"/g)].map(m => m[1])
  assert.ok(handlers.length > 0)
  handlers.forEach(name => {
    assert.strictEqual(typeof def[name], 'function', `health.wxml handler ${name} must exist on Page`)
  })

  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p, cb) { Object.assign(this.data, p); if (cb) cb() } }
  page.onShow()
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()

  page.bindTempInput({ detail: { value: '38.5' } })
  page.saveRecord()
  assert.strictEqual(page.data.saving, true)
  const saveCall = calls.shift()
  assert.strictEqual(saveCall.data.action, 'add')

  // 保存中途切后台再切回，保存完成后必须解锁按钮
  page.onHide()
  page.onShow()
  assert.strictEqual(page.data.saving, true)
  calls.shift().resolve({ result: { success: true, data: [] } })
  saveCall.resolve({ result: { success: true, _id: 'h1' } })
  await flush()
  assert.strictEqual(page.data.saving, false, 'saving must unlock after resumed save resolves')
  const refreshCall = calls.shift()
  assert.ok(refreshCall && refreshCall.data.action === 'list')
  refreshCall.resolve({ result: { success: true, data: [] } })
  await flush()

  // 较早的 list 晚于较新的 list 返回时不得覆盖新结果
  const oldFetch = page.fetchRecords('FAM-A')
  const oldReq = calls.shift()
  const newFetch = page.fetchRecords('FAM-A')
  const newReq = calls.shift()
  newReq.resolve({ result: { success: true, data: [{ _id: 'newer', date: page.data.today, time: '10:00', temperature: 38.2 }] } })
  await newFetch
  assert.strictEqual(page.data.records.length, 1)
  assert.strictEqual(page.data.records[0]._id, 'newer')
  oldReq.resolve({ result: { success: true, data: [] } })
  await oldFetch
  assert.strictEqual(page.data.records.length, 1, 'superseded list response must not overwrite newer records')

  // 跨午夜回到空白表单时，日期与时间必须同步刷新而不是把昨天时间拼到今天
  page.setData({ today: '2026-12-14', formDate: '2026-12-14', formTime: '23:55', formTemperature: '', formMedicine: '', formNote: '' })
  page.onShow()
  assert.strictEqual(page.data.formDate, dateUtil.todayStr())
  assert.strictEqual(page.data.formTime, dateUtil.nowTimeStr())
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()

  // 若有未提交草稿，跨午夜切回时保留原草稿日期与时间
  page.setData({ today: '2026-12-14', formDate: '2026-12-14', formTime: '23:50', formTemperature: '38.3' })
  page.onShow()
  assert.strictEqual(page.data.formDate, '2026-12-14')
  assert.strictEqual(page.data.formTime, '23:50')
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()

  // 保存完成时处于后台：回到前台必须清空已提交表单并提示，避免重复保存同一笔退烧药
  const toasts = []
  const clipboards = []
  wx.showToast = opts => toasts.push(opts)
  wx.setClipboardData = opts => { clipboards.push(opts.data); if (opts.success) opts.success() }
  page.bindTempInput({ detail: { value: '38.8' } })
  page.bindMedicineInput({ detail: { value: '布洛芬' } })
  const hiddenSave = page.saveRecord()
  const hiddenSaveCall = calls.shift()
  page.onHide()
  hiddenSaveCall.resolve({ result: { success: true, _id: 'h-hidden' } })
  await hiddenSave
  assert.strictEqual(page.data.formTemperature, '38.8', 'hidden save must not mutate UI until onShow')
  page.onShow()
  assert.strictEqual(page.data.formTemperature, '', 'returning after hidden save must reset submitted form')
  assert.strictEqual(page.data.formMedicine, '')
  assert.ok(toasts.some(t => t.title === '已记录'))
  // 加载失败时：设置 loadFailed、禁止复制空病程摘要，并通过 retryLoad 恢复
  const origErr = console.error
  try {
    console.error = () => {}
    calls.shift().reject(new Error('network error'))
    await flush()
  } finally { console.error = origErr }
  assert.strictEqual(page.data.loadFailed, true)
  page.copySummary()
  assert.strictEqual(clipboards.length, 0, 'copySummary must not copy incomplete summary when loadFailed')
  const retryPromise = page.retryLoad()
  calls.shift().resolve({ result: { success: true, data: [{ _id: 'h-hidden', date: page.data.today, time: '10:00', temperature: 38.8, medicineName: '布洛芬' }] } })
  await retryPromise
  assert.strictEqual(page.data.loadFailed, false)
  page.copySummary()
  assert.strictEqual(clipboards.length, 1)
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
