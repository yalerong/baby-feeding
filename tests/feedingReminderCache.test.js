const assert = require('assert')
const cache = require('../utils/feedingReminderCache.js')

function test(name, fn) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (err) {
    console.error(`not ok - ${name}`)
    throw err
  }
}

test('uses the family and cutoff date as the reminder cache identity', () => {
  assert.strictEqual(
    cache.getKey('FAMILY-A', '2026-08-02'),
    'feedingReminderRecommendation:v4:FAMILY-A:2026-08-02'
  )
})

test('clearForToday invalidates home, stats, recommendation, and dailyCare snapshots', () => {
  const removed = []
  global.wx = {
    removeStorageSync: k => removed.push(k),
    removeStorage: ({ key, success }) => { removed.push(key); if (success) success() },
    setStorage: ({ success }) => { if (success) success() }
  }
  const pageSnapshot = require('../utils/pageSnapshot.js')
  pageSnapshot.write('home', 'k', { a: 1 })
  pageSnapshot.write('stats', 'k', { a: 1 })
  pageSnapshot.write('recommendation', 'k', { a: 1 })
  pageSnapshot.write('dailyCare', 'k', { a: 1 })

  cache.clearForToday('FAMILY-A', '2026-08-02')
  assert.strictEqual(pageSnapshot.read('home', 'k'), null)
  assert.strictEqual(pageSnapshot.read('stats', 'k'), null)
  assert.strictEqual(pageSnapshot.read('recommendation', 'k'), null)
  assert.strictEqual(pageSnapshot.read('dailyCare', 'k'), null)
  assert.ok(removed.includes(cache.getKey('FAMILY-A', '2026-08-02')))
})
