const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const checkupSummary = require('../utils/checkupSummary.js')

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

test('growthRecord cloud function validates and persists optional head circumference and removes cleared fields', async () => {
  const docs = new Map()
  let nextId = 1
  const REMOVE_SENTINEL = Symbol('remove')
  const db = {
    command: { remove: () => REMOVE_SENTINEL },
    serverDate: () => 'SERVER_DATE',
    collection() {
      return {
        async add({ data }) {
          const _id = `g_${nextId++}`
          docs.set(_id, { _id, ...data })
          return { _id }
        },
        doc(_id) {
          return {
            async get() {
              const target = docs.get(_id)
              if (!target) throw new Error('not found')
              return { data: { ...target } }
            },
            async update({ data }) {
              const target = docs.get(_id)
              Object.keys(data).forEach(k => {
                if (data[k] === REMOVE_SENTINEL) delete target[k]
                else target[k] = data[k]
              })
            },
            async remove() { docs.delete(_id) }
          }
        }
      }
    }
  }
  const fn = loadCloudFunction('cloudfunctions/growthRecord/index.js', db)

  // 仅填头围也允许保存
  const headOnly = await fn.main({
    action: 'add', familyCode: 'FAM',
    data: { date: '2026-12-15', head: 45.4, note: '儿保头围' }
  })
  assert.strictEqual(headOnly.success, true)
  assert.strictEqual(docs.get(headOnly._id).head, 45.4)

  // 非法头围和全空记录拒绝
  assert.strictEqual((await fn.main({ action: 'add', familyCode: 'FAM', data: { date: '2026-12-15', head: 150 } })).success, false)
  assert.strictEqual((await fn.main({ action: 'add', familyCode: 'FAM', data: { date: '2026-12-15' } })).success, false)
  assert.strictEqual((await fn.main({ action: 'add', familyCode: 'FAM', data: { date: '2026-02-30', weight: 9 } })).success, false)

  // 更新补充体重并清空头围
  const updated = await fn.main({
    action: 'update', familyCode: 'FAM', _id: headOnly._id,
    data: { date: '2026-12-15', weight: 9.2, head: null, note: '修正' }
  })
  assert.strictEqual(updated.success, true)
  assert.strictEqual(docs.get(headOnly._id).weight, 9.2)
  assert.strictEqual(docs.get(headOnly._id).head, undefined)

  // 更新把所有三项都清空时拒绝
  const clearAll = await fn.main({
    action: 'update', familyCode: 'FAM', _id: headOnly._id,
    data: { date: '2026-12-15', weight: null, height: null, head: null }
  })
  assert.strictEqual(clearAll.success, false)
})

test('growth page plots head circumference curve and computes weight overflow against dynamic yMax', () => {
  const drawing = { strokes: [], fills: [], labels: [] }
  let points = []
  const ctx = {
    scale() {}, closePath() {}, clearRect() {}, arc() {}, setLineDash() {},
    beginPath() { points = [] },
    moveTo(x, y) { points.push({ x, y }) },
    lineTo(x, y) { points.push({ x, y }) },
    stroke() { drawing.strokes.push({ color: this.strokeStyle, points: points.slice() }) },
    fill() { drawing.fills.push({ color: this.fillStyle, points: points.slice() }) },
    fillText(text, x, y) { drawing.labels.push({ text, x, y }) }
  }
  global.wx = {
    getStorageSync: k => k === 'babyBirthDate' ? '2021-12-15' : 'FAM',
    createSelectorQuery() {
      return {
        select() { return this }, fields() { return this },
        exec(cb) { cb([{ node: { getContext: () => ctx }, width: 320, height: 300 }]) }
      }
    }
  }
  delete require.cache[require.resolve('../pages/growth/growth.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/growth/growth.js')
  const page = {
    ...def,
    data: { ...JSON.parse(JSON.stringify(def.data)), babyBirthDate: '2021-12-15' },
    setData(p, cb) { Object.assign(this.data, p); if (cb) cb() }
  }
  page._growthVisible = true

  // 5 岁男宝 WHO P97 体重约 23.6 kg -> 动态纵轴上限扩展到 25 kg，因此 21 kg 不应误报超限
  const records = [
    { _id: '1', date: '2026-12-15', weight: 21, height: 110, head: 50.6 },
    { _id: '2', date: '2026-06-15', weight: 19.5, height: 106, head: 50.2 }
  ]
  page.renderRecords(records)
  assert.strictEqual(page.data.weightOverflowCeiling, 25)
  assert.strictEqual(page.data.weightOverflowCount, 0, '21kg inside 25kg dynamic ceiling must not report overflow')
  assert.strictEqual(page.data.latest.head, 50.6)
  assert.strictEqual(page.data.latest.headDiff, '0.4')
  assert.notStrictEqual(page.data.headPercentile, '-')

  // 切换到头围曲线，绘制橙色实线与 WHO 参考带
  page.switchMode({ currentTarget: { dataset: { mode: 'head' } } })
  assert.ok(drawing.strokes.some(s => s.color === '#C96E24' && s.points.length === 2), 'head curve must be rendered')
  assert.ok(drawing.labels.some(l => l.text === '头围（cm）'))
})

test('buildPediatricCheckupSummary integrates growth, 7d feeding, trials, vaccines, milestones, and health', () => {
  const text = checkupSummary.buildPediatricCheckupSummary({
    babyBirthDate: '2026-02-24',
    today: '2026-12-15',
    growthRecords: [
      { _id: 'g2', date: '2026-12-10', weight: 9.2, height: 73.5, head: 45.4 },
      { _id: 'g1', date: '2026-11-10', weight: 8.8, height: 72.0, head: 44.9 }
    ],
    stats7d: {
      dailyStats: [
        { date: '2026-12-14', total: 650, breast: 0, formula: 650, waterMl: 80, solidGrams: 120, stool: 1 },
        { date: '2026-12-13', total: 700, breast: 0, formula: 700, waterMl: 60, solidGrams: 100, stool: 2 }
      ]
    },
    foodTrials: [
      { foodName: '米粉', status: 'unlocked' },
      { foodName: '南瓜', status: 'unlocked' },
      { foodName: '鸡蛋', status: 'allergic', allergyDate: '2026-10-01', allergyNote: '下巴泛红' },
      { foodName: '鳕鱼', status: 'tracking', trialCount: 2 }
    ],
    vaccines: [
      { vaccineName: '乙肝疫苗', dose: 3, status: 'completed', actualDate: '2026-08-25', plannedDate: '2026-08-24' },
      { vaccineName: '流感疫苗', dose: 2, status: 'planned', plannedDate: '2026-12-20' }
    ],
    milestoneRecords: [
      { milestoneId: '9-social-3', status: 'yes', observedDate: '2026-12-01' },
      { milestoneId: '9-motor-4', status: 'notYet', observedDate: '2026-12-10', note: '还需要扶一下' }
    ],
    healthRecords: [
      { date: '2026-12-14', time: '20:00', temperature: 38.4, medicineName: '布洛芬', dosage: '2.5ml', symptoms: ['流涕'] }
    ],
    sleepRecords: [
      { recordType: 'night_rating', startDate: '2026-12-15', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '睡到 6 点半', ongoing: false },
      { recordType: 'night_rating', startDate: '2026-12-14', wakeCount: 5, firstHalfWakeCount: 2, secondHalfWakeCount: 3, rating: 'poor', note: '夜醒多次', ongoing: false },
      { startDate: '2026-12-15', startTime: '10:00', endDate: '2026-12-15', endTime: '11:30', durationMinutes: 90, ongoing: false }
    ],
    dailyCareRecords: [
      { date: '2026-12-10', time: '08:30', itemName: '乳果糖', dosage: '5ml' },
      { date: '2026-12-14', time: '08:30', itemName: '乳果糖', dosage: '2.5ml' }
    ]
  })
  assert.ok(text.includes('体重：9.2 kg'))
  assert.ok(text.includes('头围：45.4 cm'))
  assert.ok(text.includes('奶量：日均 675ml'))
  assert.ok(text.includes('近 7 天窗口内有记录 2 天，共 3 次（记录日均 1.5 次）'), 'sparse 7d window must distinguish recorded days from 7-day period')
  assert.ok(text.includes('疑似过敏（1 种）：鸡蛋[2026-10-01]：下巴泛红'))
  assert.ok(text.includes('待接种（已逾期或 30 天内）：流感疫苗第2剂(2026-12-20)'))
  assert.ok(text.includes('当前参考（9 个月清单）'))
  assert.ok(text.includes('无需支撑也能坐着（还需要扶一下）'))
  assert.ok(text.includes('最高体温：38.4℃'))
  assert.ok(text.includes('【七、近 7 天睡眠】'))
  assert.ok(text.includes('优 1 / 良 0 / 差 1'))
  assert.ok(text.includes('平均夜醒 3 次/晚（前半夜均 1 次 / 后半夜均 2 次）'))
  assert.ok(text.includes('12-13晚：夜醒多次'))
  assert.ok(text.includes('白天小睡：近 7 天窗口有记录 1 天'))
  assert.ok(text.includes('【八、近 14 天日常调理用药】'))
  assert.ok(text.includes('乳果糖：服用 2 天 / 共 2 次（剂量：5ml → 2.5ml）'))
})

test('growth page copyCheckupSummary degrades cleanly when optional cloud functions fail', async () => {
  const clipboards = []
  const toasts = []
  global.wx = {
    getStorageSync: k => k === 'babyBirthDate' ? '2026-02-24' : 'FAM',
    showLoading() {}, hideLoading() {},
    showToast: v => toasts.push(v),
    setClipboardData: opts => { clipboards.push(opts.data); if (opts.success) opts.success() },
    cloud: {
      callFunction(req) {
        if (req.name === 'healthRecord') return Promise.reject(new Error('not deployed'))
        if (req.name === 'getStats') return Promise.resolve({ result: { success: true, dailyStats: [] } })
        return Promise.resolve({ result: { success: true, data: [] } })
      }
    }
  }
  delete require.cache[require.resolve('../pages/growth/growth.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/growth/growth.js')
  const page = {
    ...def,
    data: { ...JSON.parse(JSON.stringify(def.data)), babyBirthDate: '2026-02-24' },
    setData(p, cb) { Object.assign(this.data, p); if (cb) cb() }
  }
  page._growthVisible = true
  page._growthRecords = [{ _id: 'g1', date: '2026-12-10', weight: 9.2, head: 45.4 }]
  page._growthContext = { familyCode: 'FAM', birthDate: '2026-02-24', key: 'k', synced: true }

  await page.copyCheckupSummary()
  await flush()
  assert.strictEqual(page.data.exportingSummary, false)
  assert.strictEqual(clipboards.length, 1)
  assert.ok(clipboards[0].includes('头围：45.4 cm'))
  assert.ok(clipboards[0].includes('发热用药'))
  assert.ok(toasts.some(t => t.title === '已复制儿保综合摘要'))
})

test('copyCheckupSummary fetches growth records when current context has not yet synced', async () => {
  const clipboards = []
  let dbFetched = 0
  global.wx = {
    getStorageSync: k => k === 'babyBirthDate' ? '2026-02-24' : 'FAM-NEW',
    showLoading() {}, hideLoading() {}, showToast() {},
    setClipboardData: opts => { clipboards.push(opts.data); if (opts.success) opts.success() },
    cloud: {
      database() {
        return {
          collection() {
            return {
              where() { return this }, orderBy() { return this }, skip() { return this }, limit() { return this },
              get() {
                dbFetched += 1
                return Promise.resolve({ data: [{ _id: 'new1', date: '2026-12-12', weight: 9.5, height: 74, head: 45.8 }] })
              }
            }
          }
        }
      },
      callFunction(req) {
        if (req.name === 'getStats') return Promise.resolve({ result: { success: true, dailyStats: [] } })
        return Promise.resolve({ result: { success: true, data: [] } })
      }
    }
  }
  delete require.cache[require.resolve('../pages/growth/growth.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/growth/growth.js')
  const page = {
    ...def,
    data: { ...JSON.parse(JSON.stringify(def.data)), babyBirthDate: '2026-02-24' },
    setData(p, cb) { Object.assign(this.data, p); if (cb) cb() }
  }
  page._growthVisible = true
  // 切换家庭后 renderRecords([]) 留下了空占位数组，但 synced 仍为 false
  page._growthRecords = []
  page._growthContext = { familyCode: 'FAM-NEW', birthDate: '2026-02-24', key: 'k2', synced: false }

  await page.copyCheckupSummary()
  await flush()
  assert.strictEqual(dbFetched, 1, 'unsynced placeholder must fetch real current-family growth records')
  assert.ok(clipboards[0].includes('体重：9.5 kg') && clipboards[0].includes('头围：45.8 cm'))
})

;(async () => {
  let failed = 0
  for (const entry of tests) {
    try { await entry.fn(); console.log('ok - ' + entry.name) }
    catch (err) { failed += 1; console.error('not ok - ' + entry.name); console.error(err.stack) }
  }
  process.exitCode = failed ? 1 : 0
})()
