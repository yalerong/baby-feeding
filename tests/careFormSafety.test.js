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
  {
    const { page, calls } = setup()
    let copied = 0
    wx.setClipboardData = () => { copied++ }
    const blocked = () => {
      page.toggleHomeReminder(input(true))
      page.toggleHomeItem(tap({ name: '测试项' }))
      page.copyFollowupSummary()
      assert.strictEqual(calls.length, 1)
      assert.strictEqual(copied, 0)
    }
    blocked()
    const originalError = console.error
    try {
      console.error = () => {}
      calls[0].reject(new Error('no data'))
      await flush()
    } finally { console.error = originalError }
    blocked()
    const reload = page.retryLoad()
    const plan = { homeReminderEnabled: false, homeItems: ['甲', '乙'] }
    calls[1].resolve({ result: { ...loaded().result, plan } })
    await reload
    page.copyFollowupSummary()
    assert.strictEqual(copied, 1)
    const toggle = page.toggleHomeReminder(input(true))
    assert.strictEqual(calls[2].planField, 'homeReminderEnabled')
    assert.deepStrictEqual(calls[2].previousPlan, plan)
    const merged = { homeReminderEnabled: true, homeItems: ['丙'] }
    calls[2].resolve({ result: { success: true, plan: merged } })
    await toggle
    assert.deepStrictEqual(page.data.plan, merged)
    const edit = page.toggleHomeItem(tap({ name: '丁' }))
    assert.strictEqual(calls[3].planField, 'homeItems')
    assert.deepStrictEqual(calls[3].previousPlan, merged)
    const disabled = { homeReminderEnabled: false, homeItems: ['丙', '丁'] }
    calls[3].resolve({ result: { success: true, plan: disabled } })
    await edit
    assert.deepStrictEqual(page.data.plan, disabled)
    console.log('ok - plan and summary wait for successful reads and plan updates honor merged fields')
  }
  for (const remove of [false, true]) {
    const { page, calls } = await ready()
    page.startEdit(tap({ id: first._id }))
    page.bindNoteInput(input('未保存'))
    wx.showModal = ({ success }) => success({ confirm: true })
    if (remove) page.deleteRecord()
    else page.saveRecord()
    assert.strictEqual(calls[1].action, remove ? 'remove' : 'update')
    page.startEdit(tap({ id: other._id }))
    page.cancelEdit()
    page.bindNoteInput(input('下一条'))
    page.bindDosageInput(input('新剂量'))
    page.selectItemPreset(tap({ name: other.itemName }))
    assert.strictEqual(page.data.editingId, first._id)
    assert.strictEqual(page.data.formItem, first.itemName)
    assert.strictEqual(page.data.formDosage, first.dosage)
    assert.strictEqual(page.data.formNote, '未保存')
    console.log('ok - in-flight care ' + calls[1].action + ' locks the form')
  }
  const actualToday = dateUtil.todayStr
  const actualTime = dateUtil.nowTimeStr
  try {
    let day = '2026-12-20', time = '23:59'
    dateUtil.todayStr = () => day
    dateUtil.nowTimeStr = () => time
    const { page, calls } = await ready()
    page.bindNoteInput(input('跨日记录'))
    day = '2026-12-21'
    time = '00:01'
    const pending = page.saveRecord()
    assert.strictEqual(calls[1].data.date, day)
    assert.strictEqual(calls[1].data.time, time)
    const originalError = console.error
    try {
      console.error = () => {}
      calls[1].reject(new Error('no response'))
      await pending
    } finally { console.error = originalError }
    time = '00:10'
    page.saveRecord()
    assert.strictEqual(calls[2].requestId, calls[1].requestId)
    assert.deepStrictEqual(calls[2].data, calls[1].data)
    const history = await ready()
    history.page.bindDateChange(input('2026-12-13'))
    history.page.bindTimeChange(input('18:35'))
    day = '2026-12-22'
    history.page.saveRecord()
    assert.strictEqual(history.calls[1].data.date, '2026-12-13')
    assert.strictEqual(history.calls[1].data.time, '18:35')
    console.log('ok - a new care entry uses the current clock while retries and backfills retain their timestamp')
  } finally {
    dateUtil.todayStr = actualToday
    dateUtil.nowTimeStr = actualTime
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
