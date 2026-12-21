const assert = require('assert')
const dateUtil = require('../utils/date.js')

const flush = () => new Promise(resolve => setImmediate(resolve))
const input = value => ({ detail: { value } })
const tap = dataset => ({ currentTarget: { dataset } })
const first = { _id: 'a', date: dateUtil.todayStr(), time: '08:00', itemName: '乳果糖', dosage: '2.5ml', note: '' }
const other = { ...first, _id: 'b', itemName: '自定义乙', dosage: '1袋' }
const loaded = (data = [first, other]) => ({ result: { success: true, data, stools: [] } })

function setup() {
  const calls = [], toasts = []
  let definition
  global.Page = page => { definition = page }
  global.wx = {
    getStorageSync: key => key === 'familyCode' ? 'TEST' : '',
    showToast: ({ title }) => toasts.push(title),
    cloud: { callFunction: ({ data }) => new Promise((resolve, reject) => calls.push({ ...data, resolve, reject })) }
  }
  delete require.cache[require.resolve('../utils/pageSnapshot.js')]
  delete require.cache[require.resolve('../pages/dailyCare/dailyCare.js')]
  require('../pages/dailyCare/dailyCare.js')
  const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.assign(this.data, patch) } }
  page.onShow()
  return { page, calls, toasts }
}

async function ready() {
  const env = setup()
  env.calls[0].resolve(loaded())
  await flush()
  return env
}

async function main() {
  {
    const { page, calls } = setup()
    assert.strictEqual(page.data.formDosage, '')
    page.saveRecord()
    assert.deepStrictEqual(calls.map(c => c.action), ['list'])
    calls[0].resolve(loaded())
    await flush()
    assert.strictEqual(page.data.formDosage, first.dosage)
    console.log('ok - a slow initial care read cannot save a preset as a previous dose')
  }
  {
    const { page, calls } = await ready()
    page.startEdit(tap({ id: first._id }))
    page.selectItemPreset(tap({ name: '益生菌' }))
    assert.strictEqual(page.data.formDosage, '', 'no history for this preset')
    page.bindItemInput(input(''))
    page.bindItemInput(input(other.itemName))
    assert.strictEqual(page.data.formDosage, other.dosage)
    page.saveRecord()
    assert.deepStrictEqual(calls[1].changes, { itemName: other.itemName, dosage: other.dosage })
    console.log('ok - a renamed care item uses its own dosage and sends both fields')
  }
  {
    const { page, calls } = await ready()
    page.startEdit(tap({ id: first._id }))
    page.bindNoteInput(input('  只改备注  '))
    page.applyLoadedData({ records: [{ ...first, dosage: '3ml' }] })
    page.saveRecord()
    assert.deepStrictEqual(calls[1].changes, { note: '只改备注' })
    console.log('ok - editing a note does not submit the stale dosage as a change')
  }
  {
    const { page, calls, toasts } = await ready()
    page.bindNoteInput(input('已记录的备注'))
    const failed = page.saveRecord()
    const originalError = console.error
    try {
      console.error = () => {}
      calls[1].reject(new Error('response lost'))
      await failed
    } finally { console.error = originalError }
    const retry = page.saveRecord()
    assert.ok(calls[1].requestId)
    assert.strictEqual(calls[2].requestId, calls[1].requestId)
    page.onHide()
    const before = toasts.length
    calls[2].resolve({ result: { success: true, _id: 'new' } })
    await retry
    assert.strictEqual(toasts.length, before)
    page.onShow()
    assert.strictEqual(toasts.length, before + 1)
    calls[3].resolve(loaded([{ ...calls[2].data, _id: 'new' }]))
    await flush()
    assert.strictEqual(page.data.formNote, '')
    page.bindNoteInput(input('已记录的备注'))
    page.saveRecord()
    assert.ok(calls[4].requestId)
    assert.notStrictEqual(calls[4].requestId, calls[1].requestId)
    console.log('ok - retries retain the request id and a hidden success clears the saved draft on return')
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
