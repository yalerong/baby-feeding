const assert = require('assert')
const Module = require('module')
const tick = () => new Promise(resolve => setImmediate(resolve))
const image = 'cloud://fixture/feeding-photos/1793700000000-abc123.jpg'
const seed = { _id: 'row', familyCode: 'FAMILY', date: '2026-11-03', time: '08:00', formula: 120 }

function world(extra = {}) {
  const row = { ...seed, ...extra }
  const removed = [], requests = [], messages = []
  let failCommit = false
  const db = {
    serverDate: () => 'server-time',
    collection: () => ({ doc: () => ({
      get: async () => ({ data: structuredClone(row) }),
      update: async ({ data }) => { Object.assign(row, data); return { stats: { updated: 1 } } }
    }) }),
    async runTransaction(fn) {
      const before = structuredClone(row)
      await fn(db)
      if (failCommit) {
        for (const key of Object.keys(row)) delete row[key]
        Object.assign(row, before)
        throw new Error('transaction failed')
      }
    }
  }
  const cloud = {
    init() {}, database: () => db, getWXContext: () => ({ OPENID: 'tester' }),
    async deleteFile({ fileList }) { removed.push(...fileList); return { fileList: [] } }
  }
  const file = require.resolve('../cloudfunctions/updateRecord/index.js')
  const original = Module._load
  let update
  try {
    Module._load = function (id, ...args) { return id === 'wx-server-sdk' ? cloud : original.call(this, id, ...args) }
    delete require.cache[file]
    update = require(file).main
  } finally { Module._load = original }
  global.wx = {
    getStorageSync: () => 'FAMILY', removeStorageSync() {}, showLoading() {}, hideLoading() {},
    showToast: msg => messages.push(msg.title),
    cloud: { async callFunction({ name, data }) {
      if (name === 'getRecords') return { result: { data: [structuredClone(row)] } }
      assert.strictEqual(name, 'updateRecord')
      requests.push(structuredClone(data))
      return { result: await update(data) }
    } }
  }
  let definition
  global.Page = value => { definition = value }
  delete require.cache[require.resolve('../pages/add/add.js')]
  require('../pages/add/add.js')
  async function editor() {
    const page = { ...definition, data: { ...structuredClone(definition.data), isEdit: true, _id: row._id },
      setData(patch) { Object.assign(this.data, patch) }, finishMutation() {} }
    await page.loadRecord(row._id)
    return page
  }
  return { row, editor, removed, requests, messages, fail: v => { failCommit = v } }
}

async function main() {
  let env = world()
  let [a, b] = await Promise.all([env.editor(), env.editor()])
  a.bindNoteInput({ detail: { value: 'new note' } })
  a.onImagesChange({ detail: { images: [image] } })
  a.submit()
  await tick()
  assert.deepStrictEqual(env.row.images, [image])
  b.bindFormulaInput({ detail: { value: '150' } })
  b.submit()
  await tick()
  assert.strictEqual(env.row.total, 150)
  assert.strictEqual(env.row.note, 'new note')
  assert.deepStrictEqual(env.row.images, [image])
  assert.deepStrictEqual(env.removed, [])
  assert.ok(!('images' in env.requests[1]) && !('note' in env.requests[1]))
  console.log('ok - editing milk on a second device preserves a new photo and note on a legacy row')

  env = world({ images: [image] })
  ;[a, b] = await Promise.all([env.editor(), env.editor()])
  a.bindFormulaInput({ detail: { value: '180' } })
  a.submit()
  await tick()
  b.bindFormulaInput({ detail: { value: '210' } })
  b.onImagesChange({ detail: { images: [] } })
  b.submit()
  await tick()
  assert.strictEqual(env.row.formula, 180)
  assert.deepStrictEqual(env.row.images, [image])
  assert.deepStrictEqual(env.removed, [])
  assert.strictEqual(b.data.formula, '210')
  assert.strictEqual(b.data.saving, false)
  assert.ok(env.messages.some(m => m.includes('更新')))
  console.log('ok - conflicting milk edits preserve the draft and do not delete photos')

  env = world({ images: [image] })
  ;[a, b] = await Promise.all([env.editor(), env.editor()])
  const uploaded = image.replace('abc123', 'xyz123')
  a.onImagesChange({ detail: { images: [image, uploaded] } })
  a.submit()
  await tick()
  b.onImagesChange({ detail: { images: [] } })
  b.submit()
  await tick()
  assert.deepStrictEqual(env.row.images, [image, uploaded])
  assert.deepStrictEqual(env.removed, [])
  assert.ok(env.messages.some(m => m.includes('更新')))
  console.log('ok - an old photo selection cannot remove a more recent upload')

  env = world({ breastMilk: 30 })
  ;[a, b] = await Promise.all([env.editor(), env.editor()])
  a.bindBreastInput({ detail: { value: '60' } })
  a.submit()
  await tick()
  b.bindFormulaInput({ detail: { value: '90' } })
  b.submit()
  await tick()
  assert.deepStrictEqual([env.row.breastMilk, env.row.formula, env.row.total], [60, 90, 150])
  console.log('ok - the total combines independent milk edits using the current stored amounts')

  env = world({ images: [image] })
  const p = await env.editor()
  p.onImagesChange({ detail: { images: [] } })
  env.fail(true)
  p.submit()
  await tick()
  assert.deepStrictEqual(env.removed, [])
  assert.deepStrictEqual(env.row.images, [image])
  assert.strictEqual(p.data.saving, false)
  env.fail(false)
  p.submit()
  await tick()
  assert.deepStrictEqual(env.row.images, [])
  assert.deepStrictEqual(env.removed, [image])
  console.log('ok - only a committed explicit photo removal triggers cleanup')
}
main().catch(err => { console.error(err); process.exitCode = 1 })
