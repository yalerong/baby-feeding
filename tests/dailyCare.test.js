const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const dailyCare = require('../utils/dailyCare.js')
const dateUtil = require('../utils/date.js')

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
      if (id === 'wx-server-sdk') return cloud
      return id.startsWith('.') ? require(path.resolve(path.dirname(filename), id)) : require(id)
    }
  }, { filename })
  return mod.exports
}

function makeRangeCommand() {
  function wrap(conds) {
    return {
      __conds: conds,
      and(other) {
        return wrap(conds.concat(other.__conds || []))
      }
    }
  }
  return {
    gte: v => wrap([{ op: 'gte', v }]),
    lte: v => wrap([{ op: 'lte', v }]),
    lt: v => wrap([{ op: 'lt', v }]),
    gt: v => wrap([{ op: 'gt', v }])
  }
}

function matchCondition(doc, cond) {
  return Object.entries(cond || {}).every(([k, expected]) => {
    const val = doc[k]
    if (expected && Array.isArray(expected.__conds)) {
      return expected.__conds.every(c => {
        if (c.op === 'gte') return val >= c.v
        if (c.op === 'lte') return val <= c.v
        if (c.op === 'lt') return val < c.v
        if (c.op === 'gt') return val > c.v
        return true
      })
    }
    return val === expected
  })
}

function makeMemoryDb({ existingCollections = ['daily_care_records', 'families', 'feeding_records'], initial = {} } = {}) {
  const collections = new Map()
  existingCollections.forEach(name => collections.set(name, (initial[name] || []).map(d => ({ ...d }))))
  const createdCollections = []
  const queryLog = []
  let seq = 1

  function missingErr(name) {
    const err = new Error(`collection ${name} does not exist`)
    err.errCode = -502005
    return err
  }

  return {
    collections,
    createdCollections,
    queryLog,
    command: makeRangeCommand(),
    async runTransaction(fn) { return fn(this) },
    serverDate: () => 'SERVER_DATE',
    async createCollection(name) {
      createdCollections.push(name)
      if (!collections.has(name)) collections.set(name, [])
    },
    collection(name) {
      return {
        where(cond) {
          const state = { cond, orders: [], skipCount: 0, limitCount: 1000, fields: null }
          return {
            field(f) { state.fields = f; return this },
            orderBy(f, dir) { state.orders.push([f, dir]); return this },
            skip(n) { state.skipCount = n; return this },
            limit(n) { state.limitCount = n; return this },
            async update({ data }) {
              const matches = collections.get(name).filter(doc => matchCondition(doc, state.cond))
              matches.forEach(doc => Object.assign(doc, data))
              return { stats: { updated: matches.length } }
            },
            async get() {
              queryLog.push({ collection: name, op: 'get', cond: state.cond })
              if (!collections.has(name)) throw missingErr(name)
              let rows = collections.get(name).filter(doc => matchCondition(doc, state.cond))
              if (state.orders.length) {
                rows = rows.slice().sort((a, b) => {
                  for (const [f, dir] of state.orders) {
                    const cmp = String(a[f] || '').localeCompare(String(b[f] || ''))
                    if (cmp !== 0) return dir === 'desc' ? -cmp : cmp
                  }
                  return 0
                })
              }
              rows = rows.slice(state.skipCount, state.skipCount + state.limitCount).map(doc => {
                if (!state.fields) return { ...doc }
                const projected = {}
                Object.keys(state.fields).forEach(k => { if (state.fields[k]) projected[k] = doc[k] })
                return projected
              })
              return { data: rows }
            }
          }
        },
        async add({ data }) {
          queryLog.push({ collection: name, op: 'add' })
          if (!collections.has(name)) throw missingErr(name)
          const rows = collections.get(name)
          const _id = data._id || `${name}_${seq++}`
          if (rows.some(r => r._id === _id)) throw new Error('duplicate key error')
          rows.push({ ...data, _id })
          return { _id }
        },
        doc(_id) {
          return {
            async get() {
              queryLog.push({ collection: name, op: 'doc.get', _id })
              if (!collections.has(name)) throw missingErr(name)
              const found = collections.get(name).find(r => r._id === _id)
              if (!found) throw new Error('not found')
              return { data: { ...found } }
            },
            async update({ data }) {
              queryLog.push({ collection: name, op: 'doc.update', _id })
              if (!collections.has(name)) throw missingErr(name)
              const found = collections.get(name).find(r => r._id === _id)
              if (!found) throw new Error('not found')
              Object.assign(found, data)
            },
            async remove() {
              queryLog.push({ collection: name, op: 'doc.remove', _id })
              if (!collections.has(name)) throw missingErr(name)
              const rows = collections.get(name)
              const idx = rows.findIndex(r => r._id === _id)
              if (idx >= 0) rows.splice(idx, 1)
            }
          }
        }
      }
    }
  }
}

test('utils/dailyCare suggests last dosage, builds chips, and formats Home card states', () => {
  const history = [
    { _id: '1', date: '2026-12-18', time: '08:00', itemName: '乳果糖', dosage: '5ml' },
    { _id: '2', date: '2026-12-19', time: '08:30', itemName: '乳果糖', dosage: '2.5ml' }
  ]
  assert.strictEqual(dailyCare.suggestDosage('乳果糖', history), '2.5ml')
  assert.strictEqual(dailyCare.suggestDosage('益生菌', history), '', 'a preset is not a previous dosage')
  assert.ok(dailyCare.getDosageChips('益生菌', history).includes('1袋'), 'an explicit preset remains available')
  assert.strictEqual(dailyCare.suggestDosage('益生菌', [{ itemName: '益生菌', dosage: '1袋' }]), '1袋')
  assert.strictEqual(dailyCare.suggestDosage('未知调理', history), '')

  const customHistory = [{ _id: '3', date: '2026-12-19', time: '09:00', itemName: '乳果糖', dosage: '4ml' }]
  const chips = dailyCare.getDosageChips('乳果糖', customHistory)
  assert.strictEqual(chips[0], '4ml', 'custom last dosage should lead dosage chips')
  assert.strictEqual(chips.filter(c => c === '4ml').length, 1)

  const hidden = dailyCare.buildHomeDailyCareCard({
    plan: { homeReminderEnabled: false, homeItems: ['乳果糖'] },
    todayRecords: [],
    recentRecords: history,
    today: '2026-12-20'
  })
  assert.strictEqual(hidden.visible, false)

  const notTaken = dailyCare.buildHomeDailyCareCard({
    plan: { homeReminderEnabled: true, homeItems: ['乳果糖'] },
    todayRecords: [],
    recentRecords: history,
    today: '2026-12-20'
  })
  assert.strictEqual(notTaken.visible, true)
  assert.strictEqual(notTaken.items[0].taken, false)
  assert.strictEqual(notTaken.items[0].statusText, '今日未登记 · 上次 2.5ml')
  assert.strictEqual(notTaken.items[0].actionText, '已服 2.5ml')

  const takenOnce = dailyCare.buildHomeDailyCareCard({
    plan: { homeReminderEnabled: true, homeItems: ['乳果糖'] },
    todayRecords: [{ _id: 't1', date: '2026-12-20', time: '08:15', itemName: '乳果糖', dosage: '2.5ml' }],
    recentRecords: history,
    today: '2026-12-20'
  })
  assert.strictEqual(takenOnce.items[0].taken, true)
  assert.strictEqual(takenOnce.items[0].statusText, '已服 08:15 · 2.5ml')
  assert.strictEqual(takenOnce.items[0].actionText, '+ 再记')

  const takenTwice = dailyCare.buildHomeDailyCareCard({
    plan: { homeReminderEnabled: true, homeItems: ['乳果糖'] },
    todayRecords: [
      { _id: 't1', date: '2026-12-20', time: '08:15', itemName: '乳果糖', dosage: '2.5ml' },
      { _id: 't2', date: '2026-12-20', time: '19:00', itemName: '乳果糖', dosage: '2.5ml' }
    ],
    recentRecords: history,
    today: '2026-12-20'
  })
  assert.strictEqual(takenTwice.items[0].takenCount, 2)
  assert.ok(takenTwice.items[0].statusText.includes('今日已服 2 次') && takenTwice.items[0].statusText.includes('19:00 2.5ml'))
})

test('utils/dailyCare timeline includes 0-stool days during course, flags hard stools, and builds doctor summary', () => {
  const careRecords = [
    { _id: 'c1', date: '2026-12-18', time: '08:00', itemName: '乳果糖', dosage: '5ml', note: '兑温水' },
    { _id: 'c2', date: '2026-12-20', time: '08:30', itemName: '乳果糖', dosage: '2.5ml', note: '减量' }
  ]
  const stoolRecords = [
    { _id: 's1', date: '2026-12-18', time: '15:00', stoolDesc: '干硬羊屎球' },
    { _id: 's2', date: '2026-12-20', time: '10:00', stoolDesc: '黄软条状' }
  ]
  const timeline = dailyCare.buildCareStoolTimeline({ careRecords, stoolRecords, days: 14, today: '2026-12-20' })
  assert.deepStrictEqual(timeline.map(d => d.date), ['2026-12-20', '2026-12-19', '2026-12-18'])
  assert.strictEqual(timeline[0].stoolTone, 'ok')
  assert.strictEqual(timeline[1].stoolTone, 'none')
  assert.strictEqual(timeline[1].stoolLabel, '无排便记录')
  assert.strictEqual(timeline[2].stoolTone, 'warn', 'hard stool description must highlight warning tone')

  const summary = dailyCare.buildCareFollowupSummary({
    careRecords,
    stoolRecords,
    days: 14,
    today: '2026-12-20',
    babyAgeText: '9 个月 26 天'
  })
  assert.ok(summary.includes('月龄：9 个月 26 天'))
  assert.ok(summary.includes('乳果糖：服用 2 天（共 2 次），剂量变化：5ml → 2.5ml'))
  assert.ok(summary.includes('12-19 | 无用药记录 | 无排便记录'))
  assert.ok(summary.includes('12-20 | 08:30 乳果糖 2.5ml（减量） | 大便 1 次：黄软条状'))
})

test('follow-up includes stool-only days and handles negative descriptions without hiding positive signs', () => {
  const today = '2026-12-20'
  const day = stoolDesc => dailyCare.buildCareStoolTimeline({ today, stoolRecords: [{ date: today, stoolDesc }] })[0]
  for (const desc of ['成型，不硬，不费力', '无便秘，排便不费力', '没有硬颗粒', '干净']) {
    assert.strictEqual(day(desc).stoolTone, 'ok', desc)
  }
  for (const desc of ['硬颗粒，排便不费力', '不硬，但排便费力', '干硬', '偏干', '羊屎球']) {
    assert.strictEqual(day(desc).stoolTone, 'warn', desc)
  }
  const text = dailyCare.buildCareFollowupSummary({ today, stoolRecords: [{ date: today, stoolDesc: '黄软' }] })
  assert.ok(text.includes('大便 1 次：黄软'))
  assert.ok(text.includes('有排便 1 天'))
})

test('a stale item selection does not turn reminders back on or replace a concurrent selection', async () => {
  const previousPlan = { homeReminderEnabled: true, homeItems: ['甲'] }
  const db = makeMemoryDb({ initial: { families: [{ _id: 'f', familyCode: 'A', dailyCarePlan: previousPlan }] } })
  const fn = loadCloudFunction('cloudfunctions/dailyCare/index.js', db)
  const save = (planField, value) => fn.main({ familyCode: 'A', action: 'setPlan', previousPlan, planField, data: { ...previousPlan, [planField]: value } })
  assert.ok((await save('homeReminderEnabled', false)).success)
  const items = await save('homeItems', ['甲', '乙'])
  assert.strictEqual(items.plan.homeReminderEnabled, false)
  assert.deepStrictEqual(Array.from(items.plan.homeItems), ['甲', '乙'])
  assert.strictEqual((await save('homeItems', ['丙'])).success, false)
  assert.strictEqual(db.collections.get('families')[0].dailyCarePlan.homeReminderEnabled, false)
})

test('moving a first check-in frees its former day or item for another concurrent first check-in', async () => {
  const data = { date: '2026-12-17', time: '08:00', itemName: '甲', dosage: '', note: '' }
  for (const change of [{ date: '2026-12-16' }, { itemName: '乙' }]) {
    const db = makeMemoryDb()
    const fn = loadCloudFunction('cloudfunctions/dailyCare/index.js', db)
    const first = requestId => fn.main({ action: 'add', familyCode: 'A', data, first: true, requestId })
    const previous = await first('initial-1')
    const move = await fn.main({ action: 'update', familyCode: 'A', _id: previous._id, data: { ...data, ...change } })
    assert.ok(move.success)
    const [a,b] = await Promise.all([first('another-1'), first('another-2')])
    assert.ok(a.success && b.success)
    assert.strictEqual(a._id, b._id)
    assert.notStrictEqual(a._id, previous._id)
    assert.strictEqual(db.collections.get('daily_care_records').length, 2)
  }
})

test('care check-ins preserve the first dose, distinguish explicit repeats and protect concurrent edits', async () => {
  const db = makeMemoryDb({ existingCollections: [] })
  const fn = loadCloudFunction('cloudfunctions/dailyCare/index.js', db)
  const data = { date: '2026-12-17', time: '08:30', itemName: '测试项', dosage: '2ml', note: '' }
  const add = (requestId, first, extra = {}) => fn.main({ action: 'add', familyCode: 'FAM-A', requestId, first, data: { ...data, ...extra } })
  const pair = await Promise.all([add('request-a', true), add('request-b', true)])
  assert.ok(pair.every(x => x.success))
  assert.strictEqual(pair[0]._id, pair[1]._id)
  const rows = db.collections.get('daily_care_records')
  assert.strictEqual(rows.length, 1)
  const repeated = await add('request-c', false)
  assert.notStrictEqual(repeated._id, pair[0]._id)
  assert.strictEqual((await add('request-c', false))._id, repeated._id)
  assert.strictEqual((await add('request-c', false, { dosage: '4ml' })).success, false)
  assert.strictEqual(rows.length, 2)
  const edit = changes => fn.main({ action: 'update', familyCode: 'FAM-A', _id: pair[0]._id, data: { ...data, ...changes }, changes, original: data })
  assert.ok((await edit({ dosage: '3ml' })).success)
  assert.ok((await edit({ note: '备注' })).success)
  assert.strictEqual(rows[0].dosage, '3ml')
  assert.strictEqual(rows[0].note, '备注')
  assert.strictEqual((await edit({ dosage: '4ml' })).success, false)
  assert.strictEqual(rows[0].dosage, '3ml')
})

test('dailyCare cloud function handles missing collections cleanly, creates lazily on write, and enforces family ownership', async () => {
  const db = makeMemoryDb({ existingCollections: [] })
  const fn = loadCloudFunction('cloudfunctions/dailyCare/index.js', db)

  // Missing collections on list must NOT call createCollection
  const emptyList = await fn.main({
    action: 'list',
    familyCode: 'FAM-1',
    stoolStartDate: '2026-12-01',
    stoolEndDateExclusive: '2026-12-21'
  })
  const plain = v => JSON.parse(JSON.stringify(v))
  assert.strictEqual(emptyList.success, true)
  assert.deepStrictEqual(plain(emptyList.data), [])
  assert.deepStrictEqual(plain(emptyList.stools), [])
  assert.deepStrictEqual(plain(emptyList.plan), { homeReminderEnabled: false, homeItems: ['乳果糖'] })
  assert.strictEqual(db.createdCollections.length, 0, 'list must not auto-create collections')

  // Validation rejects bad inputs
  assert.strictEqual((await fn.main({ action: 'add', familyCode: '', data: {} })).success, false)
  assert.strictEqual((await fn.main({ action: 'add', familyCode: 'FAM-1', data: { date: '2026-02-30', time: '08:00', itemName: '乳果糖' } })).success, false)
  assert.strictEqual((await fn.main({ action: 'add', familyCode: 'FAM-1', data: { date: '2026-12-20', time: '25:00', itemName: '乳果糖' } })).success, false)
  assert.strictEqual((await fn.main({ action: 'add', familyCode: 'FAM-1', data: { date: '2026-12-20', time: '08:00', itemName: '   ' } })).success, false)

  // Add lazily creates daily_care_records
  const added = await fn.main({
    action: 'add',
    familyCode: 'FAM-1',
    data: { date: '2026-12-20', time: '08:30', itemName: ' 乳果糖 ', dosage: ' 5ml ', note: ' 温水冲服 ' }
  })
  assert.strictEqual(added.success, true)
  assert.ok(db.createdCollections.includes('daily_care_records'))

  // Cross-family update/remove must be rejected
  const crossUpdate = await fn.main({
    action: 'update',
    familyCode: 'FAM-2',
    _id: added._id,
    data: { date: '2026-12-20', time: '09:00', itemName: '乳果糖', dosage: '2.5ml', note: '' }
  })
  assert.strictEqual(crossUpdate.success, false)
  const crossRemove = await fn.main({ action: 'remove', familyCode: 'FAM-2', _id: added._id })
  assert.strictEqual(crossRemove.success, false)

  // Own-family update succeeds
  const updated = await fn.main({
    action: 'update',
    familyCode: 'FAM-1',
    _id: added._id,
    data: { date: '2026-12-20', time: '08:45', itemName: '乳果糖', dosage: '2.5ml', note: '改量' }
  })
  assert.strictEqual(updated.success, true)

  // setPlan lazily creates families and persists normalized plan (max 5 unique items)
  const planRes = await fn.main({
    action: 'setPlan',
    familyCode: 'FAM-1',
    data: { homeReminderEnabled: true, homeItems: ['乳果糖', '益生菌', '乳果糖', '铁剂', '钙剂', '锌剂', 'DHA'] }
  })
  assert.strictEqual(planRes.success, true)
  assert.deepStrictEqual(plain(planRes.plan), {
    homeReminderEnabled: true,
    homeItems: ['乳果糖', '益生菌', '铁剂', '钙剂', '锌剂']
  })
  assert.ok(db.createdCollections.includes('families'))

  // Add stool data to feeding_records and verify list returns projected stools
  db.collections.set('feeding_records', [
    { _id: 'f1', familyCode: 'FAM-1', date: '2026-12-20', time: '10:00', stool: true, stoolDesc: '软便', formula: 150 },
    { _id: 'f2', familyCode: 'FAM-1', date: '2026-12-20', time: '12:00', stool: false, formula: 150 },
    { _id: 'f3', familyCode: 'FAM-2', date: '2026-12-20', time: '11:00', stool: true, stoolDesc: '其他家庭' }
  ])
  const listed = await fn.main({
    action: 'list',
    familyCode: 'FAM-1',
    stoolStartDate: '2026-12-01',
    stoolEndDateExclusive: '2026-12-21'
  })
  assert.strictEqual(listed.success, true)
  assert.strictEqual(listed.data.length, 1)
  assert.strictEqual(listed.data[0].dosage, '2.5ml')
  assert.strictEqual(listed.plan.homeReminderEnabled, true)
  assert.strictEqual(listed.stools.length, 1)
  assert.strictEqual(listed.stools[0].stoolDesc, '软便')
  assert.strictEqual(listed.stools[0].formula, undefined, 'stool query should project only stool fields')

  // Own-family remove succeeds
  const removed = await fn.main({ action: 'remove', familyCode: 'FAM-1', _id: added._id })
  assert.strictEqual(removed.success, true)
  assert.strictEqual(db.collections.get('daily_care_records').length, 0)
})

test('homeSummary skips daily_care_records when disabled and paginates bounded window when enabled', async () => {
  const dbOff = makeMemoryDb({
    initial: {
      feeding_records: [],
      families: [{ _id: 'fam1', familyCode: 'FAM-1', dailyCarePlan: { homeReminderEnabled: false, homeItems: ['乳果糖'] } }],
      daily_care_records: [{ _id: 'c1', familyCode: 'FAM-1', date: '2026-12-20', time: '08:00', itemName: '乳果糖', dosage: '5ml' }]
    }
  })
  const fnOff = loadCloudFunction('cloudfunctions/homeSummary/index.js', dbOff)
  const resOff = await fnOff.main({ familyCode: 'FAM-1', date: '2026-12-20', dailyCareDate: '2026-12-20' })
  assert.strictEqual(resOff.success, true)
  assert.strictEqual(resOff.dailyCare.plan.homeReminderEnabled, false)
  assert.strictEqual(dbOff.queryLog.some(q => q.collection === 'daily_care_records'), false, 'disabled reminder must skip daily_care_records read')

  const dbOn = makeMemoryDb({
    initial: {
      feeding_records: [],
      families: [{ _id: 'fam1', familyCode: 'FAM-1', dailyCarePlan: { homeReminderEnabled: true, homeItems: ['乳果糖', '益生菌'] } }],
      daily_care_records: [
        { _id: 'old', familyCode: 'FAM-1', date: '2026-11-01', time: '08:00', itemName: '乳果糖', dosage: '10ml' },
        { _id: 'prev', familyCode: 'FAM-1', date: '2026-12-19', time: '08:00', itemName: '乳果糖', dosage: '2.5ml' },
        { _id: 'today', familyCode: 'FAM-1', date: '2026-12-20', time: '08:30', itemName: '乳果糖', dosage: '2.5ml' },
        { _id: 'future', familyCode: 'FAM-1', date: '2026-12-25', time: '08:30', itemName: '乳果糖', dosage: '99ml' }
      ]
    }
  })
  const fnOn = loadCloudFunction('cloudfunctions/homeSummary/index.js', dbOn)
  const resOn = await fnOn.main({ familyCode: 'FAM-1', date: '2026-12-20', dailyCareDate: '2026-12-20' })
  assert.strictEqual(resOn.success, true)
  assert.strictEqual(resOn.dailyCare.todayRecords.length, 1)
  assert.strictEqual(resOn.dailyCare.recentRecords.length, 2, 'must bound to last 30 days through dailyCareDate')
  assert.strictEqual(resOn.dailyCare.recentRecords.some(r => r._id === 'future'), false)
})

test('home distinguishes absent dosage from old history outside the recent window', async () => {
  const plan = { homeReminderEnabled: true, homeItems: ['乳果糖', '益生菌'] }
  const db = makeMemoryDb({ initial: {
    families: [{ familyCode: 'FAM', dailyCarePlan: plan }],
    daily_care_records: [{ _id: 'old', familyCode: 'FAM', date: '2026-10-01', time: '08:00', itemName: '乳果糖', dosage: '2.5ml' }]
  } })
  const result = await loadCloudFunction('cloudfunctions/homeSummary/index.js', db).main({
    familyCode: 'FAM', date: '2026-12-20', dailyCareDate: '2026-12-20'
  })
  const card = dailyCare.buildHomeDailyCareCard({ ...result.dailyCare, today: '2026-12-20' })
  assert.strictEqual(card.items[0].suggestedDosage, '2.5ml')
  assert.strictEqual(card.items[1].suggestedDosage, '')
  assert.strictEqual(card.items[1].statusText, '今日未登记')
})

test('dailyCare page binds all WXML handlers, protects drafts, guards stale reads, and rolls back failed plan switches', async () => {
  const wxml = fs.readFileSync(path.join(__dirname, '..', 'pages/dailyCare/dailyCare.wxml'), 'utf8')
  const handlers = new Set()
  for (const match of wxml.matchAll(/(?:bind|catch)(?:tap|input|change|confirm)="([^"]+)"/g)) {
    handlers.add(match[1])
  }
  assert.ok(handlers.size >= 10)

  const calls = []
  const toasts = []
  const storage = new Map([['familyCode', 'FAM-A'], ['babyBirthDate', '2026-02-24']])
  function deferred() {
    let resolve, reject
    const promise = new Promise((y, n) => { resolve = y; reject = n })
    return { promise, resolve, reject }
  }
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    setStorage({ key, data, success }) { storage.set(key, data); if (success) success() },
    removeStorage({ key, success }) { storage.delete(key); if (success) success() },
    showToast: t => toasts.push(t),
    pageScrollTo() {},
    setClipboardData(opts) { if (opts.success) opts.success() },
    cloud: {
      callFunction(req) {
        const d = deferred()
        calls.push({ ...d, ...req })
        return d.promise
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/dailyCare/dailyCare.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/dailyCare/dailyCare.js')

  handlers.forEach(name => {
    assert.strictEqual(typeof def[name], 'function', `dailyCare.js missing WXML handler: ${name}`)
  })

  const page = {
    ...def,
    data: JSON.parse(JSON.stringify(def.data)),
    setData(patch, cb) { Object.assign(this.data, patch); if (cb) cb() }
  }

  // onShow triggers list; user starts editing form before response returns
  page.onShow()
  await flush()
  assert.strictEqual(calls.length, 1)
  page.bindDosageInput({ detail: { value: '3.5ml' } })
  page.bindNoteInput({ detail: { value: '医生新调剂量' } })

  calls[0].resolve({
    result: {
      success: true,
      data: [
        { _id: 'r1', date: page.data.today, time: '08:00', itemName: '乳果糖', dosage: '5ml', note: '' },
        { _id: 'r_custom', date: page.data.today, time: '09:00', itemName: '蒙脱石散', dosage: '1袋', note: '' }
      ],
      plan: { homeReminderEnabled: false, homeItems: ['乳果糖'] },
      stools: [{ _id: 's1', date: page.data.today, time: '11:00', stoolDesc: '黄软' }]
    }
  })
  await flush()
  assert.strictEqual(page.data.formDosage, '3.5ml', 'dirty draft dosage must not be overwritten by refresh')
  assert.strictEqual(page.data.formNote, '医生新调剂量')
  assert.strictEqual(page.data.timeline.length, 1)

  // Typing a custom item auto-fills its last dosage or clears unrelated default dosage (even after touching previous item's dosage)
  page.resetForm(page.data.today, page._rawRecords, '乳果糖')
  assert.strictEqual(page.data.formDosage, '5ml')
  page.selectDosageChip({ currentTarget: { dataset: { dosage: '2.5ml' } } })
  assert.strictEqual(page.data.formDosage, '2.5ml')
  page.bindItemInput({ detail: { value: '蒙脱石散' } })
  assert.strictEqual(page.data.formDosage, '1袋', 'custom item with history must auto-fill its last dosage')
  page.bindItemInput({ detail: { value: '全新自填药' } })
  assert.strictEqual(page.data.formDosage, '', 'brand-new custom item must clear previous medication dosage')
  page.bindDosageInput({ detail: { value: '0.5ml' } })
  page.bindItemInput({ detail: { value: '全新自填药滴剂' } })
  assert.strictEqual(page.data.formDosage, '0.5ml', 'refining the same custom item name must keep its typed dosage')

  // Save record while page hides and returns -> saving unlocks cleanly
  page.selectItemPreset({ currentTarget: { dataset: { name: '乳果糖' } } })
  const savePromise = page.saveRecord()
  assert.strictEqual(page.data.saving, true)
  page.onHide()
  calls[1].resolve({ result: { success: true, _id: 'r2' } })
  await savePromise
  page.onShow()
  assert.strictEqual(page.data.saving, false, 'saving must unlock after completing while hidden')
  assert.ok(page.data.loading)
  const beforeToggle = calls.length
  page.toggleHomeReminder({ detail: { value: true } })
  assert.strictEqual(calls.length, beforeToggle, 'do not overwrite the remote plan while it is loading')
  calls[beforeToggle - 1].resolve({ result: { success: true, data: [], stools: [], plan: { homeReminderEnabled: false, homeItems: ['乳果糖'] } } })
  await flush()

  // Plan switch failure rolls back plan object reference and shows error
  const reqIdx = calls.length
  const planPromise = page.toggleHomeReminder({ detail: { value: true } })
  assert.strictEqual(page.data.planSaving, true)
  const prevPlanRef = page.data.plan
  calls[reqIdx].reject(new Error('network down'))
  await planPromise
  assert.strictEqual(page.data.planSaving, false)
  assert.strictEqual(page.data.plan.homeReminderEnabled, false)
  assert.notStrictEqual(page.data.plan, prevPlanRef, 'rollback should pass fresh plan object so switch re-renders')
})

test('index page wires dailyCareCard, quickLogDailyCare reconciles immediately, and family/day change resets card', async () => {
  const indexWxml = fs.readFileSync(path.join(__dirname, '..', 'pages/index/index.wxml'), 'utf8')
  const today = dateUtil.todayStr()
  const calls = []
  const storage = new Map([['familyCode', 'HOME-A'], ['babyBirthDate', '2026-02-24']])
  const reminderCache = require('../utils/feedingReminderCache.js')
  storage.set(reminderCache.getKey('HOME-A', today), { daytime: { minutes: 240 }, nighttime: { minutes: 240 } })
  function deferred() {
    let resolve, reject
    const promise = new Promise((y, n) => { resolve = y; reject = n })
    return { promise, resolve, reject }
  }
  global.getApp = () => ({ globalData: { cryAlertTemplateId: '' } })
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    setStorage({ key, data, success }) { storage.set(key, data); if (success) success() },
    removeStorage({ key, success }) { storage.delete(key); if (success) success() },
    showToast() {}, showLoading() {}, hideLoading() {},
    navigateTo() {},
    cloud: {
      callFunction(req) {
        const d = deferred()
        calls.push({ ...d, ...req })
        return d.promise
      },
      database() {
        return { collection() { return { where() { return this }, orderBy() { return this }, watch() { return { close() {} } } } } }
      }
    }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/index/index.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/index/index.js')

  for (const match of indexWxml.matchAll(/(?:bind|catch)(?:tap|input|change|confirm)="([^"]+)"/g)) {
    assert.strictEqual(typeof def[match[1]], 'function', `index.js missing WXML handler: ${match[1]}`)
  }

  const page = {
    ...def,
    data: { ...JSON.parse(JSON.stringify(def.data)), familyCode: 'HOME-A', todayDate: today, currentDate: today },
    setData(patch, cb) { Object.assign(this.data, patch); if (cb) cb() }
  }
  page._homeActive = true

  const loadPromise = page.loadHomeSummary(today, today)
  await flush()
  assert.strictEqual(calls[0].name, 'homeSummary')
  assert.strictEqual(calls[0].data.dailyCareDate, today)
  calls[0].resolve({
    result: {
      success: true,
      records: [],
      prevFeeding: null,
      review: { confirmed: true },
      supplementTaken: false,
      dailyCare: {
        plan: { homeReminderEnabled: true, homeItems: ['乳果糖'] },
        todayRecords: [],
        recentRecords: [{ _id: 'prev', date: dateUtil.addDays(today, -1), time: '08:00', itemName: '乳果糖', dosage: '2.5ml' }]
      }
    }
  })
  await loadPromise
  assert.strictEqual(page.data.dailyCareCard.visible, true)
  assert.strictEqual(page.data.dailyCareCard.items[0].taken, false)
  assert.strictEqual(page.data.dailyCareCard.items[0].actionText, '已服 2.5ml')

  // 1-tap check-in while an older homeSummary refresh is in flight must survive the stale summary response
  const staleRefresh = page.loadHomeSummary(today, today)
  await flush()
  const staleSummaryCall = calls[calls.length - 1]
  assert.strictEqual(staleSummaryCall.name, 'homeSummary')

  const tapPromise = page.quickLogDailyCare({ currentTarget: { dataset: { name: '乳果糖', dosage: '2.5ml' } } })
  const addCall = calls.find(c => c.name === 'dailyCare' && c.data.action === 'add')
  assert.ok(addCall, 'quickLogDailyCare must call dailyCare add')
  assert.strictEqual(addCall.data.data.itemName, '乳果糖')
  assert.strictEqual(addCall.data.data.dosage, '2.5ml')
  addCall.resolve({ result: { success: true, _id: 'dc_new' } })
  await tapPromise
  assert.strictEqual(page.data.dailyCareSaving, false)
  assert.strictEqual(page.data.dailyCareCard.items[0].taken, true)
  assert.strictEqual(page.data.dailyCareCard.items[0].actionText, '+ 再记')

  // Now the older summary (read before dc_new was added) resolves with empty todayRecords
  staleSummaryCall.resolve({
    result: {
      success: true,
      records: [],
      prevFeeding: null,
      review: { confirmed: true },
      supplementTaken: false,
      dailyCare: {
        plan: { homeReminderEnabled: true, homeItems: ['乳果糖'] },
        todayRecords: [],
        recentRecords: [{ _id: 'prev', date: dateUtil.addDays(today, -1), time: '08:00', itemName: '乳果糖', dosage: '2.5ml' }]
      }
    }
  })
  await staleRefresh
  assert.strictEqual(page.data.dailyCareCard.items[0].taken, true, 'older homeSummary response must not erase a newer successful check-in')
  assert.strictEqual(page.data.dailyCareCard.items[0].takenCount, 1)

  // A subsequent summary started AFTER the check-in reflects deletions cleanly (does not resurrect dc_new)
  const freshAfterDelete = page.loadHomeSummary(today, today)
  await flush()
  calls[calls.length - 1].resolve({
    result: {
      success: true,
      records: [],
      prevFeeding: null,
      review: { confirmed: true },
      supplementTaken: false,
      dailyCare: {
        plan: { homeReminderEnabled: true, homeItems: ['乳果糖'] },
        todayRecords: [],
        recentRecords: []
      }
    }
  })
  await freshAfterDelete
  assert.strictEqual(page.data.dailyCareCard.items[0].taken, false, 'summary started after mutation must honor server deletion')

  // Switching family clears previous family's dailyCareCard immediately
  storage.set('familyCode', 'HOME-B')
  page.onShow()
  assert.strictEqual(page.data.dailyCareCard.visible, false)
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
