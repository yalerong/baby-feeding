const assert = require('assert')
const Module = require('module')

const rows = Array.from({ length: 2001 }, (_, i) => ({
  _id: 'r' + i, familyCode: 'stats-family', date: '2026-10-24', time: '12:00',
  breastMilk: 30, formula: 20, stool: i === 0, solidFood: i === 0, solidFoodGrams: i === 0 ? 10 : 0,
  note: 'not needed for statistics', images: ['not-needed']
}))
rows[0].waterMl = 15
rows.push(
  { _id: 'stool-only', familyCode: 'stats-family', date: '2026-10-24', time: '11:00', stool: true },
  { _id: 'solid-only', familyCode: 'stats-family', date: '2026-10-24', time: '10:00', solidFood: true, solidFoodGrams: 15 },
  { _id: 'water', familyCode: 'stats-family', date: '2026-10-24', time: '09:00', waterMl: 25 },
  { _id: 'water-only-day', familyCode: 'stats-family', date: '2026-10-23', time: '09:00', waterMl: 35 }
)
const queries = []
let afterFirstPage
function matches(row, query) {
  if (query.$and) return query.$and.every(q => matches(row, q))
  if (query.$or) return query.$or.some(q => matches(row, q))
  return Object.entries(query).every(([key, value]) =>
    typeof value === 'function' ? value(row[key]) : row[key] === value)
}
const db = {
  command: {
    and: parts => ({ $and: parts }),
    or: parts => ({ $or: parts }),
    lt: v => value => value < v,
    gte: v => ({ and: test => value => value >= v && test(value) })
  },
  collection(name) {
    assert.strictEqual(name, 'feeding_records')
    const query = { orders: [], fields: null, offset: 0,
      where(conditions) {
        assert.strictEqual((conditions.$and ? conditions.$and[0] : conditions).familyCode, 'stats-family')
        this.conditions = conditions
        return this
      },
      orderBy(key, direction) { this.orders.push([key, direction]); return this },
      field(fields) { this.fields = fields; return this },
      skip(offset) { this.offset = offset; return this },
      limit(size) { this.size = size; return this },
      async get() {
        queries.push(this)
        const selected = rows.filter(row => matches(row, this.conditions)).sort((a, b) => {
          for (const [key] of this.orders) {
            if (a[key] !== b[key]) return a[key] < b[key] ? 1 : -1
          }
          return 0
        }).slice(this.offset, this.offset + this.size)
        this.ids = selected.map(row => row._id)
        if (queries.length === 1 && afterFirstPage) afterFirstPage(selected)
        return { data: selected.map(row => this.fields
          ? Object.fromEntries(Object.keys(this.fields).filter(key => this.fields[key]).map(key => [key, row[key]])) : row) }
      }
    }
    return query
  }
}
const originalLoad = Module._load
let main
try {
  Module._load = function(request, parent, isMain) {
    if (request === 'wx-server-sdk') return { init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db }
    return originalLoad.call(this, request, parent, isMain)
  }
  main = require('../cloudfunctions/getStats/index.js').main
} finally { Module._load = originalLoad }

async function run() {
  const result = await main({ familyCode: 'stats-family', range: 'all' })
  assert.strictEqual(result.success, true)
  assert.strictEqual(queries.length, 3)
  const required = ['date', 'time', '_id', 'breastMilk', 'formula', 'waterMl', 'stool', 'solidFood', 'solidFoodGrams'].sort()
  queries.forEach(query => {
    assert.strictEqual(query.size, 1000, 'statistics query should use the server-side 1000-row page limit')
    assert.ok(query.fields, 'statistics query should project only aggregation and stable-sort fields')
    assert.deepStrictEqual(Object.keys(query.fields).filter(key => query.fields[key]).sort(), required)
    assert.deepStrictEqual(query.orders, [['date', 'desc'], ['time', 'desc'], ['_id', 'desc']])
  })
  assert.strictEqual(result.stats.totalCount, 2001)
  assert.strictEqual(result.stats.totalMilk, 2001 * 50)
  assert.strictEqual(result.stats.totalStool, 2)
  assert.strictEqual(result.stats.totalSolid, 2)
  assert.strictEqual(result.stats.totalSolidGrams, 25)
  assert.strictEqual(result.stats.totalWaterMl, 75)
  assert.strictEqual(result.dailyStats.length, 2)
  assert.deepStrictEqual(result.dailyStats.map(d => [d.date, d.waterMl, d.feedingCount, d.total]), [
    ['2026-10-24', 40, 2001, 2001 * 50], ['2026-10-23', 35, 0, 0]
  ])
  assert.strictEqual(result.dailyStats[0].stoolCount, 2)
  console.log('ok - statistics project required fields while preserving all pages, stable sort and totals')

  const day = n => new Date(Date.now() + (8 - 24 * n) * 3600000).toISOString().slice(0, 10)
  const common = { familyCode: 'stats-family', date: day(2), time: '12:00', formula: 120 }
  const seed = Array.from({ length: 1001 }, (_, i) => ({ ...common, _id: 'same-' + i }))
  seed.push({ ...common, _id: 'earlier-time', time: '11:59' }, { ...common, _id: 'earlier-date', date: day(3) })
  for (const change of ['insert', 'delete']) {
    queries.length = 0
    rows.length = 0
    rows.push(...seed, { ...common, _id: 'other', familyCode: 'other-family' },
      { ...common, _id: 'old', date: day(10) }, { ...common, _id: 'future', date: day(-2) })
    afterFirstPage = page => {
      if (change === 'insert') rows.push({ ...common, _id: 'new', time: '13:00', formula: 90 })
      else rows.splice(rows.indexOf(page[page.length - 1]), 1)
    }
    const during = await main({ familyCode: 'stats-family', range: '7' })
    assert.strictEqual(during.success, true)
    assert.strictEqual(queries.length, 2)
    assert.strictEqual(during.stats.totalMilk, seed.length * common.formula, change)
    assert.deepStrictEqual(queries.flatMap(query => query.ids).sort(), seed.map(row => row._id).sort(), change)
    console.log('ok - ' + change + ' between pages preserves same-minute boundaries, family and date constraints')
  }
}
run().catch(err => { console.error(err); process.exitCode = 1 })
