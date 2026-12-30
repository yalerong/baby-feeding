const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const dateUtil = require('../utils/date.js')
const sleepLog = require('../utils/sleepLog.js')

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

function createFakeSleepDb({ missingInitially = false, seed = [] } = {}) {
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
  const makeCollection = store => () => {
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
        const matched = store.filter(d => matchCond(d, whereCond))
          .sort((a, b) => (b.startDate || '').localeCompare(a.startDate || '') || (b.startTime || '').localeCompare(a.startTime || ''))
        return { data: matched.slice(skipN, skipN + limitN).map(d => ({ ...d })) }
      },
      async add({ data }) {
        if (!exists) {
          const err = new Error('collection not exist')
          err.errCode = -502005
          throw err
        }
        const _id = data._id || `s_${nextId++}`
        if (store.some(d => d._id === _id)) {
          const err = new Error(`duplicate _id: ${_id}`)
          err.errCode = -502001
          throw err
        }
        store.push({ ...data, _id })
        return { _id }
      },
      doc(_id) {
        return {
          async get() {
            const target = store.find(d => d._id === _id)
            if (!target) {
              const err = new Error('document does not exist')
              err.errCode = -502002
              throw err
            }
            return { data: { ...target } }
          },
          async set({ data }) {
            if (!exists) {
              const err = new Error('collection not exist')
              err.errCode = -502005
              throw err
            }
            const idx = store.findIndex(d => d._id === _id)
            if (idx >= 0) store[idx] = { ...data, _id }
            else store.push({ ...data, _id })
          },
          async update({ data }) {
            const target = store.find(d => d._id === _id)
            if (!target) throw new Error('not found')
            Object.assign(target, data)
          },
          async remove() {
            const idx = store.findIndex(d => d._id === _id)
            if (idx >= 0) store.splice(idx, 1)
          }
        }
      }
    }
  }
  const db = {
    command,
    serverDate: () => 'SERVER_DATE',
    async createCollection(name) {
      createdCollections.push(name)
      exists = true
    },
    collection: makeCollection(docs),
    async runTransaction(fn) {
      const tx = { collection: makeCollection(docs) }
      return await fn(tx)
    }
  }
  return { db, docs, createdCollections }
}

test('sleepLog calculates overnight durations, daytime/nighttime classification, and daily summary', () => {
  assert.strictEqual(sleepLog.calcDurationMinutes('2026-12-15', '13:15', '2026-12-15', '14:45'), 90)
  assert.strictEqual(sleepLog.calcDurationMinutes('2026-12-14', '21:30', '2026-12-15', '06:45'), 555)
  assert.strictEqual(sleepLog.classifySleep('09:30'), 'daytime')
  assert.strictEqual(sleepLog.classifySleep('18:59'), 'daytime')
  assert.strictEqual(sleepLog.classifySleep('19:00'), 'nighttime')
  assert.strictEqual(sleepLog.classifySleep('06:30'), 'nighttime')

  const records = [
    { _id: 'n1', startDate: '2026-12-15', startTime: '09:30', endDate: '2026-12-15', endTime: '10:45', durationMinutes: 75, ongoing: false },
    { _id: 'n2', startDate: '2026-12-15', startTime: '14:00', endDate: '2026-12-15', endTime: '15:30', durationMinutes: 90, ongoing: false },
    { _id: 'n3', startDate: '2026-12-15', startTime: '21:00', endDate: '2026-12-16', endTime: '06:30', durationMinutes: 570, ongoing: false },
    { _id: 'active', startDate: '2026-12-15', startTime: '16:00', ongoing: true }
  ]
  const summary = sleepLog.summarizeSleepForDate(records, '2026-12-15')
  assert.strictEqual(summary.daytimeCount, 2)
  assert.strictEqual(summary.daytimeMinutes, 165)
  assert.strictEqual(summary.nighttimeCount, 1)
  assert.strictEqual(summary.nighttimeMinutes, 570)
  assert.strictEqual(summary.totalMinutes, 735)
  assert.strictEqual(summary.items.find(i => i._id === 'n3').crossesMidnight, true)
  // 无评级时昨晚评级位必须显示“未评”，不得把当晚入睡的旧夜间时长误当成前一晚
  assert.strictEqual(summary.nightDisplayText, '未评')

  const ongoing = sleepLog.getOngoingSleep(records, dateUtil.toBeijingTimestamp('2026-12-15', '16:45'))
  assert.strictEqual(ongoing._id, 'active')
  assert.strictEqual(ongoing.elapsedMinutes, 45)
  assert.strictEqual(ongoing.elapsedText, '45 分钟')

  // 夜间评级独立于计时列表，并支持近 7 天统计
  const withRating = [
    ...records,
    { _id: 'nr1', recordType: 'night_rating', startDate: '2026-12-15', rating: 'good', note: '一觉到 6 点', ongoing: false },
    { _id: 'nr2', recordType: 'night_rating', startDate: '2026-12-14', rating: 'poor', note: '夜醒三次', ongoing: false }
  ]
  const ratedDay = sleepLog.summarizeSleepForDate(withRating, '2026-12-15')
  assert.strictEqual(ratedDay.items.length, 3, 'night rating must not appear as a timed item')
  assert.strictEqual(ratedDay.nightRating.rating, 'good')
  assert.strictEqual(ratedDay.nightRating.ratingLabel, '优')
  assert.strictEqual(ratedDay.nightDisplayText, '🟢 优')

  // 夜醒次数自动映射规则：总 0-1 优、总 2-3 且各半夜 <=2 良、总 >=4 或单半夜 >=3 差
  assert.strictEqual(sleepLog.ratingFromWakeCount(0), 'good')
  assert.strictEqual(sleepLog.ratingFromWakeCount(1), 'good')
  assert.strictEqual(sleepLog.ratingFromWakeCount(2), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(3), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(4), 'poor')
  assert.strictEqual(sleepLog.ratingFromWakeCount(8), 'poor')
  assert.strictEqual(sleepLog.ratingFromWakeCount(0, 0, 0), 'good')
  assert.strictEqual(sleepLog.ratingFromWakeCount(1, 0, 1), 'good')
  assert.strictEqual(sleepLog.ratingFromWakeCount(1, 1, 0), 'good')
  assert.strictEqual(sleepLog.ratingFromWakeCount(2, 1, 1), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(2, 0, 2), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(2, 2, 0), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(3, 2, 1), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(3, 1, 2), 'fair')
  assert.strictEqual(sleepLog.ratingFromWakeCount(3, 3, 0), 'poor')
  assert.strictEqual(sleepLog.ratingFromWakeCount(3, 0, 3), 'poor')
  assert.strictEqual(sleepLog.ratingFromWakeCount(4, 2, 2), 'poor')
  assert.strictEqual(sleepLog.ratingFromWakeCount(-1), '')
  assert.strictEqual(sleepLog.ratingFromWakeCount(1.5), '')
  assert.strictEqual(sleepLog.ratingFromWakeCount(31), '')
  assert.strictEqual(sleepLog.toggleNoteTag('', '抱睡'), '抱睡')
  assert.strictEqual(sleepLog.toggleNoteTag('抱睡', '喝夜奶'), '抱睡、喝夜奶')
  assert.strictEqual(sleepLog.toggleNoteTag('抱睡、喝夜奶', '抱睡'), '喝夜奶')

  const wakeDay = sleepLog.summarizeSleepForDate([
    { _id: 'w1', recordType: 'night_rating', startDate: '2026-12-16', wakeCount: 1, rating: 'good', note: '自主接觉', ongoing: false }
  ], '2026-12-16')
  assert.strictEqual(wakeDay.nightRating.wakeCount, 1)
  assert.strictEqual(wakeDay.nightDisplayText, '🟢 优 · 1次')
  assert.strictEqual(wakeDay.nightBreakdownText, '')

  // 前半夜/后半夜拆分校验（01:00 分界，0+0 整觉、不合法拆分忽略）
  assert.deepStrictEqual(sleepLog.normalizeHalfWakeCounts(0, 0), { valid: true, hasBreakdown: true, first: 0, second: 0, total: 0 })
  assert.deepStrictEqual(sleepLog.normalizeHalfWakeCounts(1, 2), { valid: true, hasBreakdown: true, first: 1, second: 2, total: 3 })
  assert.strictEqual(sleepLog.normalizeHalfWakeCounts(1, null).valid, false)
  assert.strictEqual(sleepLog.normalizeHalfWakeCounts(16, 15).valid, false)
  assert.strictEqual(sleepLog.formatHalfWakeCompact(1, 2), '前1+后2')
  assert.strictEqual(sleepLog.formatHalfWakeDetail(1, 2), '前半夜(入睡–01:00) 1 次 · 后半夜(01:00–起床) 2 次')
  assert.strictEqual(sleepLog.formatCalendarWakeShort(3, 1, 2, '差'), '1+2')
  assert.strictEqual(sleepLog.formatCalendarWakeShort(3, null, null, '差'), '3次')
  assert.strictEqual(sleepLog.formatCalendarWakeShort(null, null, null, '差'), '差')

  const halfFairDay = sleepLog.summarizeSleepForDate([
    { _id: 'w_half_fair', recordType: 'night_rating', startDate: '2026-12-18', wakeCount: 2, firstHalfWakeCount: 1, secondHalfWakeCount: 1, rating: 'fair', note: '喝夜奶', ongoing: false }
  ], '2026-12-18')
  assert.strictEqual(halfFairDay.nightRating.hasHalfBreakdown, true)
  assert.strictEqual(halfFairDay.nightRating.firstHalfWakeCount, 1)
  assert.strictEqual(halfFairDay.nightRating.secondHalfWakeCount, 1)
  assert.strictEqual(halfFairDay.nightRating.rating, 'fair')
  assert.strictEqual(halfFairDay.nightBreakdownText, '前1+后1')
  assert.strictEqual(halfFairDay.nightDisplayText, '🟡 良 · 2次')

  // 2+1 总 3 次且各 <=2 应自动判为良；0+3 单半夜 >=3 应自动判为差
  const halfTwoOneDay = sleepLog.summarizeSleepForDate([
    { _id: 'w_half_21', recordType: 'night_rating', startDate: '2026-12-20', wakeCount: 3, firstHalfWakeCount: 2, secondHalfWakeCount: 1, rating: 'poor', ongoing: false }
  ], '2026-12-20')
  assert.strictEqual(halfTwoOneDay.nightRating.rating, 'fair')
  assert.strictEqual(halfTwoOneDay.nightDisplayText, '🟡 良 · 3次')

  const halfPoorDay = sleepLog.summarizeSleepForDate([
    { _id: 'w_half_poor', recordType: 'night_rating', startDate: '2026-12-21', wakeCount: 3, firstHalfWakeCount: 0, secondHalfWakeCount: 3, rating: 'fair', ongoing: false }
  ], '2026-12-21')
  assert.strictEqual(halfPoorDay.nightRating.rating, 'poor')
  assert.strictEqual(halfPoorDay.nightDisplayText, '🔴 差 · 3次')

  // 异常旧文档若前后半夜之和与 wakeCount 冲突，则退化为仅信任总次数
  const mismatchDay = sleepLog.getNightRatingForDate([
    { _id: 'w_bad', recordType: 'night_rating', startDate: '2026-12-19', wakeCount: 2, firstHalfWakeCount: 2, secondHalfWakeCount: 2, rating: 'fair', ongoing: false }
  ], '2026-12-19')
  assert.strictEqual(mismatchDay.wakeCount, 2)
  assert.strictEqual(mismatchDay.hasHalfBreakdown, false)
  assert.strictEqual(mismatchDay.firstHalfWakeCount, null)
  assert.strictEqual(mismatchDay.rating, 'fair')

  const manualOverrideDay = sleepLog.getNightRatingForDate([
    { _id: 'w2', recordType: 'night_rating', startDate: '2026-12-17', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'poor', ratingManual: true, note: '4点开始抱睡', ongoing: false }
  ], '2026-12-17')
  assert.strictEqual(manualOverrideDay.rating, 'poor')
  assert.strictEqual(manualOverrideDay.ratingManual, true)
  assert.strictEqual(manualOverrideDay.wakeCount, 1)
  assert.strictEqual(manualOverrideDay.firstHalfWakeCount, 0)
  assert.strictEqual(manualOverrideDay.secondHalfWakeCount, 1)

  const recent = sleepLog.summarizeRecentSleep(withRating, { days: 7, today: '2026-12-15' })
  assert.strictEqual(recent.ratings.total, 2)
  assert.strictEqual(recent.ratings.good, 1)
  assert.strictEqual(recent.ratings.poor, 1)
  assert.deepStrictEqual(recent.ratings.poorNotes, ['12-13晚：夜醒三次'])
  assert.strictEqual(recent.napDays, 1)
  assert.strictEqual(recent.avgNapCount, 2)
  assert.strictEqual(recent.avgNapMinutes, 165)

  // 月历构建：2027-01 含前后补齐共 42 格（2026-12-27 ~ 2027-02-06），按入睡当晚（startDate - 1 天）归属到当晚日期
  const janCal = sleepLog.buildSleepCalendarMonth([
    { _id: 'c0', recordType: 'night_rating', startDate: '2027-01-01', wakeCount: 5, rating: 'poor', ongoing: false }, // 实际为 2026-12-31 晚，不入 2027-01
    { _id: 'c1', recordType: 'night_rating', startDate: '2027-01-02', wakeCount: 0, firstHalfWakeCount: 0, secondHalfWakeCount: 0, rating: 'good', note: '整觉', ongoing: false }, // 2027-01-01 晚
    { _id: 'c2', recordType: 'night_rating', startDate: '2027-01-09', wakeCount: 3, firstHalfWakeCount: 2, secondHalfWakeCount: 1, rating: 'fair', note: '前2后1', ongoing: false }, // 2027-01-08 晚
    { _id: 'c2b', recordType: 'night_rating', startDate: '2027-01-10', wakeCount: 3, firstHalfWakeCount: 0, secondHalfWakeCount: 3, rating: 'poor', note: '后半夜醒3次', ongoing: false }, // 2027-01-09 晚
    { _id: 'c3', recordType: 'night_rating', startDate: '2027-01-11', rating: 'poor', note: '旧评级', ongoing: false }, // 2027-01-10 晚
    { _id: 'c_end', recordType: 'night_rating', startDate: '2027-02-01', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '月末晚', ongoing: false }, // 2027-01-31 晚
    { _id: 'nap1', startDate: '2027-01-08', startTime: '13:00', endDate: '2027-01-08', endTime: '14:30', durationMinutes: 90, ongoing: false }
  ], '2027-01', '2027-01-15')
  assert.strictEqual(janCal.monthLabel, '2027年01月')
  assert.strictEqual(janCal.cells.length, 42)
  assert.strictEqual(janCal.cells[0].date, '2026-12-27')
  assert.strictEqual(janCal.cells[0].inMonth, false)
  assert.strictEqual(janCal.cells[41].date, '2027-02-06')
  assert.strictEqual(janCal.cells[41].inMonth, false)
  const day1 = janCal.cells.find(c => c.date === '2027-01-01')
  const day8 = janCal.cells.find(c => c.date === '2027-01-08')
  const day9 = janCal.cells.find(c => c.date === '2027-01-09')
  const day10 = janCal.cells.find(c => c.date === '2027-01-10')
  const day14 = janCal.cells.find(c => c.date === '2027-01-14')
  const day15 = janCal.cells.find(c => c.date === '2027-01-15')
  const day20 = janCal.cells.find(c => c.date === '2027-01-20')
  const day31 = janCal.cells.find(c => c.date === '2027-01-31')
  assert.strictEqual(day1.rating, 'good')
  assert.strictEqual(day1.wakeDate, '2027-01-02')
  assert.strictEqual(day1.wakeShortText, '0+0')
  assert.strictEqual(day8.rating, 'fair')
  assert.strictEqual(day8.wakeShortText, '2+1')
  assert.strictEqual(day8.halfWakeCompactText, '前2+后1')
  assert.strictEqual(day8.napMinutes, 90)
  assert.strictEqual(day9.rating, 'poor')
  assert.strictEqual(day9.wakeShortText, '0+3')
  assert.strictEqual(day10.rating, 'poor')
  assert.strictEqual(day10.wakeShortText, '差')
  assert.strictEqual(day14.isLastNight, true)
  assert.strictEqual(day14.canEditNight, true)
  assert.strictEqual(day15.isToday, true)
  assert.strictEqual(day15.canEditNight, false)
  assert.strictEqual(day20.isFuture, true)
  assert.strictEqual(day31.rating, 'good')
  assert.strictEqual(day31.wakeDate, '2027-02-01')
  assert.strictEqual(janCal.summary.recordedNights, 5)
  assert.strictEqual(janCal.summary.goodCount, 2)
  assert.strictEqual(janCal.summary.fairCount, 1)
  assert.strictEqual(janCal.summary.poorCount, 2)
  assert.strictEqual(janCal.summary.avgWakeCount, 1.8)
  assert.strictEqual(janCal.summary.halfWakeNights, 4)
  assert.strictEqual(janCal.summary.avgFirstHalfWake, 0.5)
  assert.strictEqual(janCal.summary.avgSecondHalfWake, 1.3)
  assert.strictEqual(janCal.summary.firstHalfPct, 29)
  assert.strictEqual(janCal.summary.secondHalfPct, 71)
  assert.strictEqual(janCal.summary.napDays, 1)
  assert.strictEqual(janCal.nightItems.map(i => i.date).join(','), '2027-01-31,2027-01-10,2027-01-09,2027-01-08,2027-01-01')

  // 近 7 晚 vs 前 7 晚趋势对比（含前后半夜均醒汇总）
  const trend = sleepLog.summarizeSleepTrend([
    { recordType: 'night_rating', startDate: '2026-12-25', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', ongoing: false },
    { recordType: 'night_rating', startDate: '2026-12-24', wakeCount: 2, firstHalfWakeCount: 1, secondHalfWakeCount: 1, rating: 'fair', ongoing: false },
    { recordType: 'night_rating', startDate: '2026-12-17', wakeCount: 4, rating: 'poor', ongoing: false },
    { recordType: 'night_rating', startDate: '2026-12-16', wakeCount: 3, rating: 'fair', ongoing: false }
  ], '2026-12-25')
  assert.strictEqual(trend.visible, true)
  assert.strictEqual(trend.recent7.avgWake, 1.5)
  assert.strictEqual(trend.recent7.avgFirstHalf, 0.5)
  assert.strictEqual(trend.recent7.avgSecondHalf, 1)
  assert.ok(trend.halfSummary.includes('前半夜均 0.5 次') && trend.halfSummary.includes('后半夜均 1 次'))
  assert.strictEqual(trend.prev7.avgWake, 3.5)
  assert.strictEqual(trend.deltaWake, -2)
  assert.strictEqual(trend.tone, 'better')
  assert.ok(trend.title.includes('有改善'))
})

test('sleepRecord cloud function supports start/stop, overnight ongoing list, validation, and ownership', async () => {
  const { db, docs, createdCollections } = createFakeSleepDb({ missingInitially: true })
  const fn = loadCloudFunction('cloudfunctions/sleepRecord/index.js', db)

  const empty = await fn.main({ action: 'list', familyCode: 'FAM-A', startDate: '2026-12-15', endDateExclusive: '2026-12-16' })
  assert.strictEqual(empty.success, true)
  assert.strictEqual(empty.data.length, 0)
  assert.strictEqual(createdCollections.length, 0)

  // 并发两次 start 只能成功一次（原子固定 _id 防并发重复）
  const [sA, sB] = await Promise.all([
    fn.main({ action: 'start', familyCode: 'FAM-A', data: { startDate: '2026-12-14', startTime: '21:30', note: '自主入睡' } }),
    fn.main({ action: 'start', familyCode: 'FAM-A', data: { startDate: '2026-12-14', startTime: '21:31', note: '重复点击' } })
  ])
  const started = sA.success ? sA : sB
  const rejected = sA.success ? sB : sA
  assert.strictEqual(started.success, true)
  assert.strictEqual(rejected.success, false)
  assert.strictEqual(docs.filter(d => d.ongoing).length, 1, 'concurrent starts must create only one ongoing record')
  assert.ok(createdCollections.includes('sleep_records'))

  // 第二天查今天窗口时仍应带出昨晚未结束的 ongoing 睡眠
  const nextDayList = await fn.main({
    action: 'list', familyCode: 'FAM-A',
    startDate: '2026-12-15', endDateExclusive: '2026-12-16'
  })
  assert.strictEqual(nextDayList.success, true)
  assert.strictEqual(nextDayList.data.length, 1)
  assert.strictEqual(nextDayList.data[0].ongoing, true)

  // 跨家庭 stop 拒绝
  const foreignStop = await fn.main({
    action: 'stop', familyCode: 'FAM-B', _id: started._id, instanceId: started.instanceId,
    data: { endDate: '2026-12-15', endTime: '06:30' }
  })
  assert.strictEqual(foreignStop.success, false)

  // 正常跨夜结束（原子转为独立已完成文档并释放进行中锁，之后可再次 start）
  const stopped = await fn.main({
    action: 'stop', familyCode: 'FAM-A', _id: started._id, instanceId: started.instanceId,
    data: { endDate: '2026-12-15', endTime: '06:30' }
  })
  assert.strictEqual(stopped.success, true)
  assert.strictEqual(stopped.durationMinutes, 540)
  assert.notStrictEqual(stopped._id, started._id)
  assert.strictEqual(docs.filter(d => d.ongoing).length, 0)
  assert.strictEqual(docs.length, 1)
  assert.strictEqual(docs[0].ongoing, false)

  // 再次 stop 原 ongoing id 拒绝
  const secondStop = await fn.main({
    action: 'stop', familyCode: 'FAM-A', _id: started._id, instanceId: started.instanceId,
    data: { endDate: '2026-12-15', endTime: '07:00' }
  })
  assert.strictEqual(secondStop.success, false)

  // 忘记停表超过 24 小时后，可通过 update 补填历史醒来时间完成并释放锁；且旧手机的过期 instanceId 不能操作新计时
  const forgotten = await fn.main({
    action: 'start', familyCode: 'FAM-A',
    data: { startDate: '2026-12-13', startTime: '13:00', note: '午睡忘停表' }
  })
  assert.strictEqual(forgotten.success, true)
  assert.notStrictEqual(forgotten.instanceId, started.instanceId)

  const staleStop = await fn.main({
    action: 'stop', familyCode: 'FAM-A', _id: started._id, instanceId: started.instanceId,
    data: { endDate: '2026-12-13', endTime: '13:15' }
  })
  assert.strictEqual(staleStop.success, false, 'stale instanceId must not stop a newer ongoing sleep')
  const staleRemove = await fn.main({
    action: 'remove', familyCode: 'FAM-A', _id: started._id, instanceId: started.instanceId
  })
  assert.strictEqual(staleRemove.success, false, 'stale instanceId must not delete a newer ongoing sleep')
  assert.strictEqual(docs.filter(d => d.ongoing).length, 1)

  const repaired = await fn.main({
    action: 'update', familyCode: 'FAM-A', _id: forgotten._id, instanceId: forgotten.instanceId,
    data: { startDate: '2026-12-13', startTime: '13:00', endDate: '2026-12-13', endTime: '14:30', note: '已补填醒来时间' }
  })
  assert.strictEqual(repaired.success, true)
  assert.strictEqual(repaired.durationMinutes, 90)
  assert.strictEqual(docs.filter(d => d.ongoing).length, 0)
  assert.strictEqual(docs.length, 2)

  // 手动补录校验
  const badAdd = await fn.main({
    action: 'add', familyCode: 'FAM-A',
    data: { startDate: '2026-12-15', startTime: '14:00', endDate: '2026-12-15', endTime: '14:00' }
  })
  assert.strictEqual(badAdd.success, false)

  const over24h = await fn.main({
    action: 'add', familyCode: 'FAM-A',
    data: { startDate: '2026-12-14', startTime: '10:00', endDate: '2026-12-15', endTime: '11:00' }
  })
  assert.strictEqual(over24h.success, false)

  const manual = await fn.main({
    action: 'add', familyCode: 'FAM-A',
    data: { startDate: '2026-12-15', startTime: '13:00', endDate: '2026-12-15', endTime: '14:20', note: '午睡' }
  })
  assert.strictEqual(manual.success, true)
  assert.strictEqual(manual.durationMinutes, 80)

  const removed = await fn.main({ action: 'remove', familyCode: 'FAM-A', _id: manual._id })
  assert.strictEqual(removed.success, true)
  assert.strictEqual(docs.length, 2)
})

test('concurrent daily reviews keep the first night rating and its note, while the sleep page can still edit', async () => {
  const { db, docs } = createFakeSleepDb({ missingInitially: true })
  const fn = loadCloudFunction('cloudfunctions/sleepRecord/index.js', db)
  const date = '2026-12-17'
  const submit = (familyCode, rating, note) => fn.main({
    action: 'createNightRating', familyCode, data: { date, rating, note }
  })
  const results = await Promise.all([submit('FAM-A', 'fair', '夜醒一次'), submit('FAM-A', 'poor', '')])
  assert.strictEqual(results.filter(result => result.success).length, 1)
  assert.strictEqual(docs.length, 1)
  const winner = results.find(result => result.success).data
  const conflict = results.find(result => !result.success).existing
  assert.strictEqual(conflict._id, winner._id)
  assert.strictEqual(conflict.rating, winner.rating)
  assert.strictEqual(conflict.note, winner.note)
  assert.strictEqual(docs[0].note, winner.note)
  assert.ok((await submit('FAM-B', 'good', '')).success)
  assert.strictEqual(docs.length, 2)
  const edit = await fn.main({ action: 'setNightRating', familyCode: 'FAM-A', data: { date, rating: 'good', note: '更正' } })
  assert.strictEqual(edit._id, winner._id)
  assert.strictEqual(docs.length, 2)
  assert.strictEqual(docs[0].note, '更正')
})

test('sleepRecord cloud function supports idempotent night sleep ratings with family isolation', async () => {
  const { db, docs, createdCollections } = createFakeSleepDb({ missingInitially: true })
  const fn = loadCloudFunction('cloudfunctions/sleepRecord/index.js', db)

  const badRating = await fn.main({
    action: 'setNightRating', familyCode: 'FAM-A',
    data: { date: '2026-12-15', rating: 'excellent' }
  })
  assert.strictEqual(badRating.success, false)

  const first = await fn.main({
    action: 'setNightRating', familyCode: 'FAM-A',
    data: { date: '2026-12-15', rating: 'fair', note: '  夜醒 1 次  ' }
  })
  assert.strictEqual(first.success, true)
  assert.ok(createdCollections.includes('sleep_records'))
  assert.strictEqual(docs.length, 1)
  assert.strictEqual(docs[0].recordType, 'night_rating')
  assert.strictEqual(docs[0].note, '夜醒 1 次')

  // 同一天再次评级幂等覆盖，不产生重复文档
  const second = await fn.main({
    action: 'setNightRating', familyCode: 'FAM-A',
    data: { date: '2026-12-15', rating: 'good', note: '睡得很稳' }
  })
  assert.strictEqual(second.success, true)
  assert.strictEqual(second._id, first._id)
  assert.strictEqual(docs.length, 1)
  assert.strictEqual(docs[0].rating, 'good')

  // 禁止通过计时 update 修改 night_rating 文档
  const badUpdate = await fn.main({
    action: 'update', familyCode: 'FAM-A', _id: first._id,
    data: { startDate: '2026-12-15', startTime: '21:00', endDate: '2026-12-16', endTime: '06:00' }
  })
  assert.strictEqual(badUpdate.success, false)

  // 不同家庭互相隔离
  const otherFam = await fn.main({
    action: 'setNightRating', familyCode: 'FAM-B',
    data: { date: '2026-12-15', rating: 'poor', note: '哭闹' }
  })
  assert.strictEqual(otherFam.success, true)
  assert.notStrictEqual(otherFam._id, first._id)
  assert.strictEqual(docs.length, 2)

  // 清除 FAM-A 不影响 FAM-B，重复清除保持幂等成功
  const cleared = await fn.main({ action: 'clearNightRating', familyCode: 'FAM-A', data: { date: '2026-12-15' } })
  assert.strictEqual(cleared.success, true)
  assert.strictEqual(docs.length, 1)
  assert.strictEqual(docs[0].familyCode, 'FAM-B')
  const clearedAgain = await fn.main({ action: 'clearNightRating', familyCode: 'FAM-A', data: { date: '2026-12-15' } })
  assert.strictEqual(clearedAgain.success, true)
})

test('a rating-only change keeps a fresh note and explicitly clearing a note keeps a fresh rating', async () => {
  const { db, docs } = createFakeSleepDb({ missingInitially: true })
  const fn = loadCloudFunction('cloudfunctions/sleepRecord/index.js', db)
  const save = data => fn.main({ action: 'setNightRating', familyCode: 'FAM-A', data: { date: '2026-12-17', ...data } })
  const created = await save({ rating: 'fair' })
  assert.ok(created.success)
  assert.strictEqual(docs[0].note, '')
  await save({ rating: 'fair', note: '家人已补记' })
  const changed = await save({ rating: 'good' })
  assert.strictEqual(docs[0].note, '家人已补记')
  assert.strictEqual(changed.data.note, '家人已补记')
  assert.strictEqual(changed.data.rating, 'good')
  assert.strictEqual((await save({ rating: 'good', noteOnly: true })).success, false)
  assert.strictEqual(docs[0].note, '家人已补记')
  const cleared = await save({ rating: 'fair', note: '', noteOnly: true })
  assert.strictEqual(cleared.data.rating, 'good')
  assert.strictEqual(docs[0].rating, 'good')
  assert.strictEqual(docs[0].note, '')
  assert.strictEqual(docs.length, 1)

  // 夜醒次数自动映射与手动覆写、非法次数拦截及 noteOnly 保留 wakeCount
  assert.strictEqual((await save({ wakeCount: -1 })).success, false)
  assert.strictEqual((await save({ wakeCount: 1.5 })).success, false)
  assert.strictEqual((await save({ wakeCount: 31 })).success, false)
  const autoGood = await save({ wakeCount: 1, note: '喝了一次奶' })
  assert.strictEqual(autoGood.success, true)
  assert.strictEqual(autoGood.data.wakeCount, 1)
  assert.strictEqual(autoGood.data.rating, 'good')
  assert.strictEqual(autoGood.data.ratingManual, false)

  const autoFair = await save({ wakeCount: 2 })
  assert.strictEqual(autoFair.data.rating, 'fair')
  assert.strictEqual(autoFair.data.note, '喝了一次奶', 'omitting note must keep previous note')

  const autoFairLegacy3 = await save({ wakeCount: 3 })
  assert.strictEqual(autoFairLegacy3.data.rating, 'fair')

  const autoPoorLegacy4 = await save({ wakeCount: 4 })
  assert.strictEqual(autoPoorLegacy4.data.rating, 'poor')

  const manualPoor = await save({ wakeCount: 1, rating: 'poor', ratingManual: true })
  assert.strictEqual(manualPoor.data.wakeCount, 1)
  assert.strictEqual(manualPoor.data.rating, 'poor')
  assert.strictEqual(manualPoor.data.ratingManual, true)

  const noteOnlyKeep = await save({ note: '4点开始抱睡', noteOnly: true })
  assert.strictEqual(noteOnlyKeep.success, true)
  assert.strictEqual(noteOnlyKeep.data.wakeCount, 1)
  assert.strictEqual(noteOnlyKeep.data.rating, 'poor')
  assert.strictEqual(noteOnlyKeep.data.ratingManual, true)
  assert.strictEqual(noteOnlyKeep.data.note, '4点开始抱睡')

  // 前半夜 + 后半夜自动评级（2+1 / 1+2 / 0+2 良；0+3 / 2+2 差）、校验拦截、保留备注与 noteOnly 保护
  assert.strictEqual((await save({ firstHalfWakeCount: 1 })).success, false, 'single half without the other must fail')
  assert.strictEqual((await save({ firstHalfWakeCount: 16, secondHalfWakeCount: 15 })).success, false, 'sum > 30 must fail')
  assert.strictEqual((await save({ firstHalfWakeCount: 1, secondHalfWakeCount: 2, wakeCount: 4 })).success, false, 'mismatched wakeCount must fail')
  const halfFairSaved = await save({ firstHalfWakeCount: 2, secondHalfWakeCount: 1 })
  assert.strictEqual(halfFairSaved.success, true)
  assert.strictEqual(halfFairSaved.data.wakeCount, 3)
  assert.strictEqual(halfFairSaved.data.rating, 'fair')
  assert.strictEqual(halfFairSaved.data.note, '4点开始抱睡', 'omitting note must preserve existing note')

  const halfPoorThreeSaved = await save({ firstHalfWakeCount: 0, secondHalfWakeCount: 3 })
  assert.strictEqual(halfPoorThreeSaved.success, true)
  assert.strictEqual(halfPoorThreeSaved.data.wakeCount, 3)
  assert.strictEqual(halfPoorThreeSaved.data.rating, 'poor')

  const halfPoorFourSaved = await save({ firstHalfWakeCount: 2, secondHalfWakeCount: 2 })
  assert.strictEqual(halfPoorFourSaved.success, true)
  assert.strictEqual(halfPoorFourSaved.data.wakeCount, 4)
  assert.strictEqual(halfPoorFourSaved.data.rating, 'poor')

  const halfSaved = await save({ firstHalfWakeCount: 1, secondHalfWakeCount: 2 })
  assert.strictEqual(halfSaved.success, true)
  assert.strictEqual(halfSaved.data.wakeCount, 3)
  assert.strictEqual(halfSaved.data.firstHalfWakeCount, 1)
  assert.strictEqual(halfSaved.data.secondHalfWakeCount, 2)
  assert.strictEqual(halfSaved.data.rating, 'fair')
  assert.strictEqual(halfSaved.data.note, '4点开始抱睡', 'omitting note must preserve existing note')

  // noteOnly 即使误带额外字段也不应覆盖已存的前/后半夜次数
  const noteOnlyKeepHalves = await save({ firstHalfWakeCount: 0, secondHalfWakeCount: 0, note: '半夜喝奶', noteOnly: true })
  assert.strictEqual(noteOnlyKeepHalves.success, true)
  assert.strictEqual(noteOnlyKeepHalves.data.wakeCount, 3)
  assert.strictEqual(noteOnlyKeepHalves.data.firstHalfWakeCount, 1)
  assert.strictEqual(noteOnlyKeepHalves.data.secondHalfWakeCount, 2)
  assert.strictEqual(noteOnlyKeepHalves.data.note, '半夜喝奶')

  // 旧客户端只写总次数时清除陈旧的前/后半夜拆分，避免前后矛盾
  const totalOnlyClearHalves = await save({ wakeCount: 5 })
  assert.strictEqual(totalOnlyClearHalves.success, true)
  assert.strictEqual(totalOnlyClearHalves.data.wakeCount, 5)
  assert.strictEqual(totalOnlyClearHalves.data.firstHalfWakeCount, null)
  assert.strictEqual(totalOnlyClearHalves.data.secondHalfWakeCount, null)
  assert.strictEqual(totalOnlyClearHalves.data.rating, 'poor')
})

test('rating actions wait for a successful read and an untouched note is omitted', async () => {
  const calls = []
  global.wx = {
    getStorageSync: () => '', showToast() {},
    cloud: { callFunction(req) { return new Promise(resolve => calls.push({ ...req, resolve })) } }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/sleep/sleep.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/sleep/sleep.js')
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p) } }
  const pickAndSave = () => {
    page.selectHalfWakeCount({ currentTarget: { dataset: { half: 'second', count: 1 } } })
    page.saveNightRecord()
  }
  page.onShow()
  try {
    const current = { _id: 'nr', startDate: page.data.today, recordType: 'night_rating', wakeCount: 2, firstHalfWakeCount: 0, secondHalfWakeCount: 2, rating: 'fair', note: '读到的备注' }
    page.applyRecords([current], page.data.today, false)
    pickAndSave()
    page.clearNightRating()
    assert.strictEqual(calls.length, 1, 'a cached record must not enable writes during the first load')
    const log = console.error
    try {
      console.error = () => {}
      calls[0].resolve({ result: { success: false } })
      await flush()
    } finally { console.error = log }
    pickAndSave()
    page.clearNightRating()
    assert.strictEqual(calls.length, 1, 'failed reads must not enable changes')
    page.retryLoad()
    calls[1].resolve({ result: { success: true, data: [current] } })
    await flush()
    pickAndSave()
    assert.strictEqual(calls[2].data.action, 'setNightRating')
    assert.strictEqual(calls[2].data.data.firstHalfWakeCount, 0)
    assert.strictEqual(calls[2].data.data.secondHalfWakeCount, 1)
    assert.strictEqual(calls[2].data.data.wakeCount, 1)
    assert.strictEqual(calls[2].data.data.rating, 'good')
    assert.ok(!('note' in calls[2].data.data))
    const actual = { ...current, wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '另一设备刚补的备注' }
    calls[2].resolve({ result: { success: true, _id: current._id, data: actual } })
    await flush()
    assert.strictEqual(page.data.nightNote, actual.note)
    assert.strictEqual(page.data.summary.nightRating.note, actual.note)
    assert.strictEqual(page.data.summary.nightRating.wakeCount, 1)
    calls[3].resolve({ result: { success: true, data: [actual] } })
    await flush()
    page.bindNightNoteInput({ detail: { value: '' } })
    page.saveNightRecord()
    assert.strictEqual(calls[4].data.data.note, '')
    assert.strictEqual(calls[4].data.data.noteOnly, true)
  } finally { page.onHide() }
})

test('sleep page handlers match WXML and timer/date controls work cleanly across hide/show', async () => {
  const storage = new Map([['familyCode', 'FAM-A']])
  const calls = []
  global.wx = {
    getStorageSync: k => storage.get(k) || '',
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    showToast() {}, showModal() {}, pageScrollTo() {},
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
  delete require.cache[require.resolve('../pages/sleep/sleep.js')]
  let def
  global.Page = v => { def = v }
  require('../pages/sleep/sleep.js')

  const wxml = fs.readFileSync(path.join(__dirname, '../pages/sleep/sleep.wxml'), 'utf8')
  const handlers = [...wxml.matchAll(/(?:bind|catch)(?:tap|input|change|confirm)="([^"]+)"/g)].map(m => m[1])
  assert.ok(handlers.length > 0)
  handlers.forEach(name => {
    assert.strictEqual(typeof def[name], 'function', `sleep.wxml handler ${name} must exist on Page`)
  })

  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p, cb) { Object.assign(this.data, p); if (cb) cb() } }
  page.onShow()
  const today = page.data.today
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()

  // 一键开始睡眠 + 切后台再返回
  page.startSleep()
  const startCall = calls.shift()
  assert.strictEqual(startCall.data.action, 'start')
  page.onHide()
  page.onShow()
  calls.shift().resolve({ result: { success: true, data: [] } })
  startCall.resolve({ result: { success: true, _id: 's1' } })
  await flush()
  assert.strictEqual(page.data.saving, false, 'resumed startSleep must clear saving')
  const refresh = calls.shift()
  refresh.resolve({
    result: {
      success: true,
      data: [
        { _id: 's1', instanceId: 'inst-1', startDate: dateUtil.addDays(today, -2), startTime: '13:00', ongoing: true },
        { _id: 'n1', startDate: today, startTime: '09:00', endDate: today, endTime: '10:00', durationMinutes: 60, ongoing: false }
      ]
    }
  })
  await flush()
  assert.ok(page.data.ongoingSleep && page.data.ongoingSleep._id === 's1')
  assert.strictEqual(page.data.summary.totalMinutes, 60)

  // 忘记停表的进行中计时支持补填醒来时间并提交 endDate/endTime 与 instanceId
  page.editOngoingFinish()
  assert.strictEqual(page.data.showForm, true)
  assert.strictEqual(page.data.editingOngoing, true)
  assert.strictEqual(page.data.finishOngoing, true)
  assert.strictEqual(page.data.previewDurationError, '')
  page.saveManualRecord()
  const finishCall = calls.shift()
  assert.strictEqual(finishCall.data.action, 'update')
  assert.strictEqual(finishCall.data.instanceId, 'inst-1')
  assert.ok(finishCall.data.data.endDate && finishCall.data.data.endTime, 'finishOngoing must send wake date/time')
  finishCall.resolve({ result: { success: true, durationMinutes: 60 } })
  await flush()
  calls.shift().resolve({
    result: {
      success: true,
      data: [{ _id: 'n1', startDate: today, startTime: '09:00', endDate: today, endTime: '10:00', durationMinutes: 60, ongoing: false }]
    }
  })
  await flush()

  // 切换到无缓存的历史日期时，不得继续显示今天的小睡汇总
  page.prevDay()
  assert.strictEqual(page.data.selectedDate, dateUtil.addDays(today, -1))
  assert.strictEqual(page.data.summary.totalMinutes, 0, 'snapshot miss must clear/recompute summary instead of showing previous date')
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()
  page.goToday()
  assert.strictEqual(page.data.selectedDate, today)
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()

  // 打开手动补录表单时应有有效预计时长
  page.openManualForm()
  assert.strictEqual(page.data.showForm, true)
  assert.strictEqual(page.data.previewDurationError, '')

  // 昨晚前半夜/后半夜夜醒详情登记、整觉快捷、快捷标签、备注草稿保护、手动微调与清除
  page.toggleNightNoteTag({ currentTarget: { dataset: { tag: '喝夜奶' } } })
  assert.strictEqual(page.data.nightNote, '喝夜奶')
  assert.strictEqual(page.data.nightNoteDirty, true)
  // 后台刷新返回时不得覆盖未提交备注草稿
  page.applyRecords([{ _id: 'nr1', recordType: 'night_rating', startDate: today, wakeCount: 3, firstHalfWakeCount: 1, secondHalfWakeCount: 2, rating: 'fair', note: '旧备注', ongoing: false }], today, false)
  assert.strictEqual(page.data.nightNote, '喝夜奶', 'unsaved nightNote draft must survive refresh')

  page.selectHalfWakeCount({ currentTarget: { dataset: { half: 'first', count: 0 } } })
  page.selectHalfWakeCount({ currentTarget: { dataset: { half: 'second', count: 1 } } })
  assert.strictEqual(page.data.nightDraft.wakeCount, 1)
  assert.strictEqual(page.data.nightDraft.halfWakeCompactText, '前0+后1')
  assert.strictEqual(page.data.nightDraft.rating, 'good')
  assert.strictEqual(page.data.hasNightChanges, true)

  page.saveNightRecord()
  const rateCall = calls.shift()
  assert.strictEqual(rateCall.data.action, 'setNightRating')
  assert.strictEqual(rateCall.data.data.firstHalfWakeCount, 0)
  assert.strictEqual(rateCall.data.data.secondHalfWakeCount, 1)
  assert.strictEqual(rateCall.data.data.wakeCount, 1)
  assert.strictEqual(rateCall.data.data.rating, 'good')
  assert.strictEqual(rateCall.data.data.note, '喝夜奶')
  rateCall.resolve({ result: { success: true, _id: 'nr1', data: { wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '喝夜奶' } } })
  await flush()
  assert.strictEqual(page.data.nightNoteDirty, false)
  assert.strictEqual(page.data.hasNightChanges, false)
  // 在列表刷新完成前，本地 summary.nightRating 必须已同步为最新次数与评级，立即保存备注不会把旧值写回
  assert.strictEqual(page.data.summary.nightRating.rating, 'good')
  assert.strictEqual(page.data.summary.nightRating.wakeCount, 1)
  assert.strictEqual(page.data.summary.nightBreakdownText, '前0+后1')
  const pendingListAfterRate = calls.shift()
  page.bindNightNoteInput({ detail: { value: '补一句备注' } })
  page.saveNightRecord()
  const noteCall = calls.shift()
  assert.strictEqual(noteCall.data.action, 'setNightRating')
  assert.strictEqual(noteCall.data.data.noteOnly, true)
  assert.strictEqual(noteCall.data.data.rating, 'good', 'saving note before refresh completes must keep new rating')
  assert.strictEqual(noteCall.data.data.note, '补一句备注')
  noteCall.resolve({ result: { success: true, _id: 'nr1', data: { wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '补一句备注' } } })
  pendingListAfterRate.resolve({
    result: {
      success: true,
      data: [{ _id: 'nr1', recordType: 'night_rating', startDate: today, wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '喝夜奶', ongoing: false }]
    }
  })
  await flush()
  calls.shift().resolve({
    result: {
      success: true,
      data: [{ _id: 'nr1', recordType: 'night_rating', startDate: today, wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '补一句备注', ongoing: false }]
    }
  })
  await flush()
  assert.strictEqual(page.data.summary.nightRating.rating, 'good')
  assert.strictEqual(page.data.summary.nightRating.note, '补一句备注')

  // 前后半夜步进（例如前半夜 2 次 + 后半夜 5 次 = 7 次）与点评级徽章手动微调
  page.selectHalfWakeCount({ currentTarget: { dataset: { half: 'first', count: 2 } } })
  page.selectHalfWakeCount({ currentTarget: { dataset: { half: 'second', count: 4 } } })
  page.stepHalfWakeCount({ currentTarget: { dataset: { half: 'second', delta: 1 } } })
  assert.strictEqual(page.data.nightDraft.firstHalfWakeCount, 2)
  assert.strictEqual(page.data.nightDraft.secondHalfWakeCount, 5)
  assert.strictEqual(page.data.nightDraft.wakeCount, 7)
  assert.strictEqual(page.data.nightDraft.rating, 'poor')
  page.saveNightRecord()
  const sevenCall = calls.shift()
  assert.strictEqual(sevenCall.data.data.firstHalfWakeCount, 2)
  assert.strictEqual(sevenCall.data.data.secondHalfWakeCount, 5)
  assert.strictEqual(sevenCall.data.data.wakeCount, 7)
  assert.strictEqual(sevenCall.data.data.rating, 'poor')
  sevenCall.resolve({ result: { success: true, _id: 'nr1', data: { wakeCount: 7, firstHalfWakeCount: 2, secondHalfWakeCount: 5, rating: 'poor', note: '补一句备注' } } })
  await flush()
  calls.shift().resolve({
    result: {
      success: true,
      data: [{ _id: 'nr1', recordType: 'night_rating', startDate: today, wakeCount: 7, firstHalfWakeCount: 2, secondHalfWakeCount: 5, rating: 'poor', note: '补一句备注', ongoing: false }]
    }
  })
  await flush()
  assert.strictEqual(page.data.summary.nightRating.wakeCount, 7)
  assert.strictEqual(page.data.nightDraft.firstHalfWakeCount, 2)
  assert.strictEqual(page.data.nightDraft.secondHalfWakeCount, 5)

  // 一键整觉（0+0）与保存进行中修改备注草稿不丢失
  page.selectWholeNightSleep()
  assert.strictEqual(page.data.nightDraft.firstHalfWakeCount, 0)
  assert.strictEqual(page.data.nightDraft.secondHalfWakeCount, 0)
  assert.strictEqual(page.data.nightDraft.wakeCount, 0)
  assert.strictEqual(page.data.nightDraft.rating, 'good')
  page.saveNightRecord()
  const wholeCall = calls.shift()
  assert.strictEqual(wholeCall.data.data.firstHalfWakeCount, 0)
  assert.strictEqual(wholeCall.data.data.secondHalfWakeCount, 0)
  assert.strictEqual(wholeCall.data.data.wakeCount, 0)
  page.bindNightNoteInput({ detail: { value: '整觉但早醒' } })
  wholeCall.resolve({ result: { success: true, _id: 'nr1', data: { wakeCount: 0, firstHalfWakeCount: 0, secondHalfWakeCount: 0, rating: 'good', note: '补一句备注' } } })
  await flush()
  assert.strictEqual(page.data.nightNote, '整觉但早醒', 'note edited mid-save must survive save completion')
  assert.strictEqual(page.data.nightNoteDirty, true)
  calls.shift().resolve({
    result: {
      success: true,
      data: [{ _id: 'nr1', recordType: 'night_rating', startDate: today, wakeCount: 0, firstHalfWakeCount: 0, secondHalfWakeCount: 0, rating: 'good', note: '补一句备注', ongoing: false }]
    }
  })
  await flush()
  assert.strictEqual(page.data.nightNote, '整觉但早醒')

  // 手动微调评级同时保留前后半夜次数
  page.cycleNightRating()
  assert.strictEqual(page.data.nightDraft.rating, 'fair')
  assert.strictEqual(page.data.nightDraft.ratingManual, true)
  page.saveNightRecord()
  const manualCall = calls.shift()
  assert.strictEqual(manualCall.data.data.firstHalfWakeCount, 0)
  assert.strictEqual(manualCall.data.data.secondHalfWakeCount, 0)
  assert.strictEqual(manualCall.data.data.wakeCount, 0)
  assert.strictEqual(manualCall.data.data.rating, 'fair')
  assert.strictEqual(manualCall.data.data.ratingManual, true)
  assert.strictEqual(manualCall.data.data.note, '整觉但早醒')
  manualCall.resolve({ result: { success: true, _id: 'nr1', data: { wakeCount: 0, firstHalfWakeCount: 0, secondHalfWakeCount: 0, rating: 'fair', ratingManual: true, note: '整觉但早醒' } } })
  await flush()
  calls.shift().resolve({
    result: {
      success: true,
      data: [{ _id: 'nr1', recordType: 'night_rating', startDate: today, wakeCount: 0, firstHalfWakeCount: 0, secondHalfWakeCount: 0, rating: 'fair', ratingManual: true, note: '整觉但早醒', ongoing: false }]
    }
  })
  await flush()
  assert.strictEqual(page.data.summary.nightRating.ratingManual, true)

  page.clearNightRating()
  const clearCall = calls.shift()
  assert.strictEqual(clearCall.data.action, 'clearNightRating')
  clearCall.resolve({ result: { success: true } })
  await flush()
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()
  assert.strictEqual(page.data.summary.nightRating, null)
  assert.strictEqual(page.data.nightNote, '')
  assert.strictEqual(page.data.nightDraft.firstHalfWakeCount, null)
  assert.strictEqual(page.data.nightDraft.secondHalfWakeCount, null)
  assert.strictEqual(page.data.hasNightChanges, false)
  // 未选任何次数时误点减号不得写入 0+0 草稿
  page.stepHalfWakeCount({ currentTarget: { dataset: { half: 'first', delta: -1 } } })
  assert.strictEqual(page.data.nightDraft.firstHalfWakeCount, null)
  assert.strictEqual(page.data.hasNightChanges, false)

  // 后台保存/删除手动小睡后回到前台，必须关闭表单、清空 editingId 并提示，避免重复提交
  page.openManualForm()
  assert.strictEqual(page.data.showForm, true)
  const hiddenSave = page.saveManualRecord()
  const hiddenAddCall = calls.shift()
  assert.strictEqual(hiddenAddCall.data.action, 'add')
  page.onHide()
  hiddenAddCall.resolve({ result: { success: true, _id: 'manual-hidden' } })
  await hiddenSave
  assert.strictEqual(page.data.showForm, true, 'hidden settlement must defer UI update until onShow')
  page.onShow()
  assert.strictEqual(page.data.showForm, false, 'returning after hidden manual save must close form')
  assert.strictEqual(page.data.editingId, '')
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()

  // 切换家庭后，旧家庭的挂起手动提交不得影响新家庭页面
  page.openManualForm()
  const famASave = page.saveManualRecord()
  const famACall = calls.shift()
  page.onHide()
  famACall.resolve({ result: { success: true, _id: 'fam-a-hidden' } })
  await famASave
  storage.set('familyCode', 'FAM-B')
  page.onShow()
  assert.strictEqual(page.data.showForm, false)
  assert.strictEqual(page._pendingManualMutation, null)
  calls.shift().resolve({ result: { success: true, data: [] } })
  await flush()
  page.onHide()
})

test('setNightRating without note falls back to patch update on concurrent initial creation race', async () => {
  const { db, docs } = createFakeSleepDb({ missingInitially: false })
  const origCollection = db.collection
  let injected = false
  db.collection = name => {
    const col = origCollection(name)
    const origAdd = col.add
    col.add = async ({ data }) => {
      if (!injected && data.recordType === 'night_rating') {
        injected = true
        // 模拟另一位家人恰好先创建了同一天的夜间评级并带有备注
        docs.push({
          ...data,
          rating: 'fair',
          wakeCount: 2,
          firstHalfWakeCount: 1,
          secondHalfWakeCount: 1,
          note: '另一位家人刚写的备注'
        })
      }
      return origAdd.call(col, { data })
    }
    return col
  }
  const fn = loadCloudFunction('cloudfunctions/sleepRecord/index.js', db)
  const res = await fn.main({
    action: 'setNightRating',
    familyCode: 'FAM-A',
    data: { date: '2026-12-20', firstHalfWakeCount: 0, secondHalfWakeCount: 1 }
  })
  assert.strictEqual(res.success, true)
  assert.strictEqual(docs.length, 1)
  assert.strictEqual(docs[0].rating, 'good')
  assert.strictEqual(docs[0].wakeCount, 1)
  assert.strictEqual(docs[0].note, '另一位家人刚写的备注', 'concurrent patch fallback must preserve raced note')
})

;(async () => {
  let failed = 0
  for (const entry of tests) {
    try { await entry.fn(); console.log('ok - ' + entry.name) }
    catch (err) { failed += 1; console.error('not ok - ' + entry.name); console.error(err.stack) }
  }
  process.exitCode = failed ? 1 : 0
})()
