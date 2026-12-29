const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

function world(name, options = {}) {
  const docs = [], queries = [], deletedFiles = [], removedIds = []
  let writeCount = 0, transactions = 0, collections = 0, commitReplyLost = false
  const existing = options.existing || { _id: 'existing', familyCode: 'FAMILY', date: '2026-11-03', images: ['cloud://keep'] }
  function collection(buffer = docs) {
    collections += 1
    return {
      where(query) {
        queries.push(query)
        return { count: async () => { throw new Error('database unavailable') }, limit() { return this }, get: async () => ({ data: [existing] }) }
      },
      async add({ data }) {
        writeCount += 1
        if (options.failWrite === writeCount) throw new Error('write failed')
        const _id = data._id || 'record-' + (docs.length + buffer.length + 1)
        if (docs.some(doc => doc._id === _id) || buffer !== docs && buffer.some(doc => doc._id === _id)) throw new Error('duplicate id')
        buffer.push({ _id, ...data })
        return { _id }
      },
      doc(id) {
        return {
          get: async () => ({ data: docs.find(doc => doc._id === id) || (id === existing._id ? existing : null) }),
          update: async ({ data }) => { docs.push({ _id: id, ...data }); return { stats: { updated: 1 } } },
          remove: async () => { removedIds.push(id); return { stats: { removed: 1 } } }
        }
      }
    }
  }
  const db = {
    command: { neq: value => ({ neq: value }) },
    RegExp: value => value,
    serverDate: () => 'SERVER_DATE',
    createCollection: async () => {},
    collection: () => collection(),
    async runTransaction(callback) {
      transactions += 1
      const pending = []
      await callback({ collection: () => collection(pending) })
      docs.push(...pending)
      if (options.loseCommitReply && !commitReplyLost) {
        commitReplyLost = true
        throw new Error('response lost after commit')
      }
      return { result: undefined }
    }
  }
  const cloud = {
    init() {}, database: () => db, getWXContext: () => ({ OPENID: 'parent' }),
    async deleteFile({ fileList }) {
      deletedFiles.push(...fileList)
      if (options.failDeleteFile) throw new Error('storage down')
      return { fileList: fileList.map(fileID => ({ fileID, status: options.deleteFileStatus || 0 })) }
    }
  }
  const filename = path.resolve(__dirname, '../cloudfunctions', name, 'index.js')
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, exports: module.exports, console: { error() {} },
    require(id) { return id === 'wx-server-sdk' ? cloud : id.startsWith('.') ? require(path.resolve(path.dirname(filename), id)) : require(id) }
  }, { filename })
  return { main: module.exports.main, docs, queries, deletedFiles, removedIds, transactions: () => transactions, collections: () => collections }
}

const base = { familyCode: 'FAMILY', date: '2026-11-03', time: '09:00' }
const rows = [1, 2, 3].map(index => ({ date: base.date, time: '0' + index + ':00', breastMilk: '30', formula: '60', total: 999 }))
const tests = []
function test(name, fn) { tests.push({ name, fn }) }

test('one quick entry creates one record even if a successful reply is lost', async () => {
  const api = world('addRecord')
  const request = { ...base, requestId: 'one-entry', formula: 120, waterMl: 25 }
  const first = await api.main(request)
  assert.ok(first.success)
  assert.strictEqual((await api.main(request))._id, first._id)
  assert.strictEqual((await api.main({ ...request, waterMl: 35 })).success, false)
  assert.strictEqual(api.docs.length, 1)
  assert.strictEqual((await api.main({ ...request, requestId: 'second-entry' })).success, true)
  assert.strictEqual(api.docs.length, 2)
})

test('a failed batch rolls back earlier rows and a retry saves exactly one complete batch', async () => {
  const failed = world('batchFeeding', { failWrite: 2 })
  const result = await failed.main({ familyCode: 'FAMILY', records: rows })
  assert.strictEqual(result.success, false)
  assert.strictEqual(failed.docs.length, 0, 'a rejected batch must leave no partial records')
  assert.strictEqual(failed.transactions(), 1)
  const retry = await failed.main({ familyCode: 'FAMILY', records: rows })
  assert.strictEqual(retry.success, true)
  assert.strictEqual(failed.docs.length, 3)
  assert.strictEqual(retry.count, 3)
  assert.strictEqual(retry.ids.length, 3)
})

test('batch limit matches the one-hundred-operation transaction limit', async () => {
  const api = world('batchFeeding')
  const rejected = await api.main({ familyCode: 'FAMILY', records: Array.from({ length: 101 }, () => rows[0]) })
  assert.strictEqual(rejected.success, false)
  assert.strictEqual(api.docs.length, 0)
  assert.strictEqual(api.transactions(), 0)
  const accepted = await api.main({ familyCode: 'FAMILY', records: Array.from({ length: 100 }, () => rows[0]) })
  assert.strictEqual(accepted.success, true)
  assert.strictEqual(api.docs.length, 100)
})

test('retrying a committed batch with the same request id never creates a second copy', async () => {
  const api = world('batchFeeding', { loseCommitReply: true })
  const request = { familyCode: 'FAMILY', requestId: 'request-safe-retry-1', records: rows }
  const first = await api.main(request)
  const retry = await api.main(request)
  assert.strictEqual(first.success, true, 'lost commit acknowledgement can be checked against the committed records')
  assert.strictEqual(retry.success, true)
  assert.strictEqual(api.docs.length, 3)
  assert.deepStrictEqual(Array.from(first.ids), Array.from(retry.ids))
})

test('a request id cannot hide a changed payload, and another family has separate ids', async () => {
  const api = world('batchFeeding')
  const request = { familyCode: 'FAMILY', requestId: 'request-safe-retry-1', records: rows }
  assert.strictEqual((await api.main(request)).success, true)
  const changed = { ...request, records: rows.map((row, index) => index ? row : { ...row, formula: 100 }) }
  assert.strictEqual((await api.main(changed)).success, false)
  assert.strictEqual(api.docs.length, 3)
  assert.strictEqual((await api.main({ ...request, familyCode: 'ANOTHER-FAMILY' })).success, true)
  assert.strictEqual(api.docs.length, 6)
  assert.strictEqual(new Set(api.docs.map(doc => doc._id)).size, 6)
})

test('a batch retry compares water amounts and treats missing legacy water as zero', async () => {
  const api = world('batchFeeding')
  const request = { familyCode: 'FAMILY', requestId: 'water-safe-retry', records: [rows[0], { ...rows[1], waterMl: 25 }] }
  assert.strictEqual((await api.main(request)).success, true)
  delete api.docs[0].waterMl
  assert.strictEqual((await api.main(request)).success, true)
  const changed = { ...request, records: [rows[0], { ...rows[1], waterMl: 35 }] }
  assert.strictEqual((await api.main(changed)).success, false)
  assert.strictEqual(api.docs.length, 2)
})

test('older edits preserve saved water and an explicit zero clears it', async () => {
  for (const fields of [{}, { waterMl: 0 }]) {
    const api = world('updateRecord')
    const saved = { ...base, _id: 'saved', waterMl: 25 }
    api.docs.push(saved)
    assert.strictEqual((await api.main({ ...base, _id: saved._id, formula: 90, ...fields })).success, true)
    assert.strictEqual(api.docs.length, 2)
    assert.strictEqual({ ...saved, ...api.docs[1] }.waterMl, 'waterMl' in fields ? 0 : 25)
  }
})

test('malformed supplied request ids fail before any transaction or record lookup', async () => {
  for (const requestId of ['', 'tiny', null, {}, 'with spaces', 'a'.repeat(81)]) {
    const api = world('batchFeeding')
    const result = await api.main({ familyCode: 'FAMILY', requestId, records: rows })
    assert.strictEqual(result.success, false)
    assert.strictEqual(api.docs.length, 0)
    assert.strictEqual(api.transactions(), 0)
    assert.strictEqual(api.collections(), 0)
  }
})

for (const name of ['addRecord', 'updateRecord', 'batchFeeding']) {
  const request = milk => name === 'batchFeeding'
    ? { familyCode: 'FAMILY', records: [{ ...rows[0], ...milk }] }
    : { ...base, _id: 'existing', ...milk }
  test(name + ' records water separately from milk for water-only and mixed entries', async () => {
    for (const [waterMl, formula] of [['25', 0], [30, 90]]) {
      const api = world(name)
      const result = await api.main(request({ breastMilk: 0, formula, waterMl }))
      assert.strictEqual(result.success, true)
      assert.strictEqual(api.docs[0].waterMl, Number(waterMl))
      assert.strictEqual(api.docs[0].total, formula)
    }
  })
  test(name + ' rejects malformed or unsafe water amounts before writing', async () => {
    for (const waterMl of [-1, '1.5', 1.5, '1e2', 'abc', null, false, [], {}, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      const api = world(name)
      assert.strictEqual((await api.main(request({ waterMl }))).success, false, String(waterMl))
      assert.strictEqual(api.docs.length, 0)
      assert.strictEqual(api.transactions(), 0)
    }
  })
  test(name + ' derives milk total from validated quantities and preserves empty fields', async () => {
    for (const [milk, expected] of [
      [{ breastMilk: '30.5', formula: '60', total: 999 }, [30.5, 60, 90.5]],
      [{ breastMilk: '', formula: '90', total: -50 }, [0, 90, 90]],
      [{ breastMilk: null, formula: undefined }, [0, 0, 0]]
    ]) {
      const api = world(name)
      const result = await api.main(request(milk))
      assert.strictEqual(result.success, true)
      const saved = api.docs[0]
      assert.deepStrictEqual([saved.breastMilk, saved.formula, saved.total], expected)
      if (name === 'updateRecord') assert.deepStrictEqual(saved.images, ['cloud://keep'])
    }
  })
  test(name + ' rejects invalid milk quantities before writing any record', async () => {
    for (const value of [-1, '-20', Infinity, 'Infinity', NaN, 'not-a-number', {}, []]) {
      for (const field of ['breastMilk', 'formula']) {
        const api = world(name)
        const result = await api.main(request({ [field]: value }))
        assert.strictEqual(result.success, false, field + ': ' + String(value))
        assert.strictEqual(api.docs.length, 0)
      }
    }
    const api = world(name)
    assert.strictEqual((await api.main(request({ breastMilk: Number.MAX_VALUE, formula: Number.MAX_VALUE }))).success, false)
    assert.strictEqual(api.docs.length, 0)
  })
}

test('invalid rows reject the entire batch before starting a transaction', async () => {
  for (const records of [[rows[0], { ...rows[1], formula: -1 }], [rows[0], null], [rows[0], { ...rows[1], time: '' }], [rows[0], { ...rows[1], date: '' }]]) {
    const api = world('batchFeeding')
    const result = await api.main({ familyCode: 'FAMILY', records })
    assert.strictEqual(result.success, false)
    assert.strictEqual(api.docs.length, 0)
    assert.strictEqual(api.transactions(), 0)
  }
})

test('deleteRecord removes only own feeding-photos from cloud storage and tolerates storage errors', async () => {
  const own = 'cloud://family/feeding-photos/1793700000000-abc123.jpg'
  const foreign = 'cloud://family/avatars/1793700000000-abc123.jpg'
  const api = world('deleteRecord', { existing: { _id: 'rec-1', familyCode: 'FAMILY', images: [own, foreign, own] } })
  const mismatch = await api.main({ _id: 'rec-1', familyCode: 'OTHER' })
  assert.strictEqual(mismatch.success, false)
  assert.deepStrictEqual(api.removedIds, [])
  assert.deepStrictEqual(api.deletedFiles, [])

  const ok = await api.main({ _id: 'rec-1', familyCode: 'FAMILY' })
  assert.strictEqual(ok.success, true)
  assert.strictEqual(ok.photosCleaned, true)
  assert.deepStrictEqual(api.removedIds, ['rec-1'])
  assert.deepStrictEqual(api.deletedFiles, [own])

  const storageDown = world('deleteRecord', { existing: { _id: 'rec-2', familyCode: 'FAMILY', images: [own] }, failDeleteFile: true })
  const res = await storageDown.main({ _id: 'rec-2', familyCode: 'FAMILY' })
  assert.strictEqual(res.success, true, 'storage cleanup failure must not fail record deletion')
  assert.strictEqual(res.photosCleaned, false)
})

test('updateRecord cleans up only removed own feeding-photos and rejects missing date or time', async () => {
  const keep = 'cloud://family/feeding-photos/1793700000000-aaa111.jpg'
  const drop = 'cloud://family/feeding-photos/1793700000001-bbb222.jpg'
  const foreign = 'cloud://family/other/1793700000002-ccc333.jpg'
  const existing = { _id: 'rec-1', familyCode: 'FAMILY', date: '2026-11-03', time: '09:00', images: [keep, drop, foreign] }

  const badDate = world('updateRecord', { existing })
  assert.strictEqual((await badDate.main({ _id: 'rec-1', familyCode: 'FAMILY', date: '', time: '09:00', formula: 60 })).success, false)
  assert.strictEqual(badDate.docs.length, 0)

  // 未传 images（旧客户端）保留原有图片且不清理存储
  const legacy = world('updateRecord', { existing })
  const legacyRes = await legacy.main({ ...base, _id: 'rec-1', formula: 60 })
  assert.strictEqual(legacyRes.success, true)
  assert.deepStrictEqual(legacy.deletedFiles, [])

  // 传了新的 images：只删掉被移走的合法 feeding-photos 文件
  const api = world('updateRecord', { existing })
  const res = await api.main({ ...base, _id: 'rec-1', formula: 60, images: [keep] })
  assert.strictEqual(res.success, true)
  assert.strictEqual(res.photosCleaned, true)
  assert.deepStrictEqual(api.deletedFiles, [drop])
})

test('supplement lookup failure stays a failure instead of clearing the taken state', async () => {
  const api = world('supplement')
  const result = await api.main({ action: 'get', familyCode: 'FAMILY', date: base.date, name: 'VD' })
  assert.strictEqual(result.success, false)
  assert.strictEqual(result.error, 'database unavailable')
  assert.strictEqual(result.taken, undefined)
})

test('supplement handles missing collection on get and deduplicates concurrent set(taken: true)', async () => {
  const docs = []
  let colMissing = true
  const db = {
    serverDate: () => 'SERVER_DATE',
    async createCollection() { colMissing = false },
    collection() {
      let query = {}
      return {
        where(c) { query = c; return this },
        limit() { return this },
        async count() {
          if (colMissing) throw Object.assign(new Error('collection not exist'), { errCode: -502005 })
          return { total: docs.filter(d => Object.keys(query).every(k => d[k] === query[k])).length }
        },
        async get() {
          return { data: docs.filter(d => Object.keys(query).every(k => d[k] === query[k])).map(d => ({ ...d })) }
        },
        async add({ data }) {
          if (docs.some(d => d._id === data._id)) throw new Error('duplicate key')
          docs.push({ ...data })
          return { _id: data._id }
        },
        doc(id) {
          return {
            async remove() {
              const idx = docs.findIndex(d => d._id === id)
              if (idx >= 0) docs.splice(idx, 1)
              return { stats: { removed: idx >= 0 ? 1 : 0 } }
            }
          }
        }
      }
    }
  }
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'parent' }) }
  const filename = path.resolve(__dirname, '../cloudfunctions/supplement/index.js')
  const mod = { exports: {} }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: mod, exports: mod.exports, console: { error() {} },
    require(id) { return id === 'wx-server-sdk' ? cloud : require(id) }
  }, { filename })

  assert.strictEqual((await mod.exports.main({ action: 'get', familyCode: '   ', date: base.date, name: 'VD' })).success, false)
  const missingGet = await mod.exports.main({ action: 'get', familyCode: 'FAMILY', date: base.date, name: 'VD' })
  assert.strictEqual(missingGet.success, true)
  assert.strictEqual(missingGet.taken, false)

  const [r1, r2] = await Promise.all([
    mod.exports.main({ action: 'set', familyCode: 'FAMILY', date: base.date, name: 'VD', taken: true }),
    mod.exports.main({ action: 'set', familyCode: 'FAMILY', date: base.date, name: 'VD', taken: true })
  ])
  assert.strictEqual(r1.success, true)
  assert.strictEqual(r2.success, true)
  assert.strictEqual(docs.length, 1, 'concurrent taken=true must create only one deterministic supplement record')

  const unset = await mod.exports.main({ action: 'set', familyCode: 'FAMILY', date: base.date, name: 'VD', taken: false })
  assert.strictEqual(unset.success, true)
  assert.strictEqual(docs.length, 0)
})

for (const name of ['fixFamilyCode', 'fixDates', 'initFamily']) {
  test(name + ' cannot rewrite any records through its retired cloud entrypoint', async () => {
    const api = world(name)
    const result = await api.main({ fromYear: '2025', toYear: '2026', familyCode: 'FAMILY' })
    assert.strictEqual(result.success, false)
    assert.strictEqual(result.error, 'MAINTENANCE_DISABLED')
    assert.strictEqual(api.collections(), 0)
    assert.strictEqual(api.docs.length, 0)
  })
}

;(async () => {
  let failed = 0
  for (const entry of tests) {
    try { await entry.fn(); console.log('ok - ' + entry.name) }
    catch (error) { failed += 1; console.error('not ok - ' + entry.name); console.error(error) }
  }
  process.exitCode = failed ? 1 : 0
})()
