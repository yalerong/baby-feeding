const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const { normalizeFoodName, getTrialDocumentId } = require('./trialId.js')
const { getUndoTrialState, withLogSource, nextLogDates } = require('./trialState.js')

const TRIAL_MODES = ['strict', 'relaxed']

// 集合还没建（全新部署）不算错误，按没设置处理；其它数据库错误照常抛出
function isCollectionMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || code === 'DATABASE_COLLECTION_NOT_EXIST' || /collection.*not exist/i.test(text)
}

// 试吃模式存在 families 文档上，两台手机共用；查到没设置或集合不存在才算严格模式，其它查询失败直接抛错
async function getTrialMode(familyCode) {
  let res
  try {
    res = await db.collection('families').where({ familyCode }).limit(1).get()
  } catch (err) {
    if (isCollectionMissing(err)) return 'strict'
    throw err
  }
  const doc = res.data && res.data[0]
  return doc && TRIAL_MODES.includes(doc.trialMode) ? doc.trialMode : 'strict'
}

// 切回严格模式前：宽松模式下可能有好几种食材同时进行中，严格模式只允许一种，多于一种就拒绝切换
function findCompetingTrials(trials, today) {
  const yesterday = previousDay(today)
  return (trials || []).filter(item =>
    item.status === 'tracking' && item.trialCount > 0 && item.trialCount < 3 &&
    (item.lastTriedDate === today || item.lastTriedDate === yesterday)
  )
}

async function setTrialMode(familyCode, mode, today) {
  if (mode === 'strict') {
    const activeRes = await db.collection('food_trials').where({ familyCode, status: 'tracking' }).limit(1000).get()
    const competing = findCompetingTrials(activeRes.data, today)
    if (competing.length > 1) {
      return { success: false, error: `有 ${competing.map(item => item.foodName).join('、')} 同时在试吃中，严格模式只能保留一种；先在列表里撤销或等它们解锁后再切换` }
    }
  }
  let doc = null
  try {
    const res = await db.collection('families').where({ familyCode }).limit(1).get()
    doc = res.data && res.data[0]
  } catch (err) {
    if (!isCollectionMissing(err)) throw err
    await db.createCollection('families').catch(() => {})
  }
  if (doc) {
    await db.collection('families').doc(doc._id).update({ data: { trialMode: mode, updateTime: db.serverDate() } })
    return { success: true, settings: { trialMode: mode } }
  }
  // 没有家庭文档时用固定 _id 创建：两位家长同时切换只会有一个建成，另一个撞主键后改走更新
  const documentId = `family_${crypto.createHash('sha256').update(String(familyCode)).digest('hex')}`
  const familyDoc = { _id: documentId, familyCode, members: [], trialMode: mode, createTime: db.serverDate() }
  try {
    try {
      await db.collection('families').add({ data: familyDoc })
    } catch (addErr) {
      if (!isCollectionMissing(addErr)) throw addErr
      await db.createCollection('families').catch(() => {})
      await db.collection('families').add({ data: familyDoc })
    }
  } catch (err) {
    const raced = await db.collection('families').where({ _id: documentId, familyCode }).limit(1).get()
    if (!raced.data || !raced.data[0]) throw err
    await db.collection('families').doc(documentId).update({ data: { trialMode: mode, updateTime: db.serverDate() } })
  }
  return { success: true, settings: { trialMode: mode } }
}

function nextDay(date) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + 1)
  return value.toISOString().slice(0, 10)
}

function previousDay(date) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() - 1)
  return value.toISOString().slice(0, 10)
}

function isValidDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false
  const value = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(value.getTime()) && value.toISOString().slice(0, 10) === date
}

// 用固定 _id 做原子创建：并发时第二个请求会因主键冲突失败，然后读回已有文档，不会互相覆盖
async function createOrGet(documentId, data, familyCode) {
  try {
    await db.collection('food_trials').add({ data: { _id: documentId, ...data } })
    return { created: true, data: { _id: documentId, ...data } }
  } catch (err) {
    const res = await db.collection('food_trials').doc(documentId).get().catch(() => null)
    if (res && res.data && res.data.familyCode === familyCode) return { created: false, data: res.data }
    throw err
  }
}

// 打卡前对已有文档的全部守卫；并发冲突后读回的文档也要过同一遍
function validateLogTarget(existing, date) {
  if (!existing) return ''
  if (existing.status === 'allergic') return '该食材已标记疑似过敏'
  if (existing.status === 'unlocked') return '该食材已解锁，无需再记录'
  if (existing.lastTriedDate === date) return '今天已记录过这项食物'
  if (existing.lastTriedDate && existing.lastTriedDate > date) return `${existing.lastTriedDate} 已记录过，不能补录更早的日期`
  return ''
}

// 同一天另一条记录仍吃到该食材时，把这一天的打卡来源移交给它，避免来源指向已删除的记录
async function transferLogSource(existing, date, recordId) {
  if (!existing || !(existing.logSources || {})[date] && existing.lastTriedDate !== date) return { success: false, error: '这一天没有打卡记录' }
  const sources = withLogSource(existing.logSources, date, recordId)
  const updated = await updateTrialIfUnchanged(existing, existing.familyCode, {
    logSources: sources, lastLogRecordId: sources[existing.lastTriedDate] || '', updateTime: db.serverDate()
  })
  if (!updated) return { success: false, error: '食材记录已变化，请刷新后重试' }
  return { success: true }
}

// 状态相同也可能已经多记了一天或移交了来源；必须核对读到的整份试吃状态。
async function updateTrialIfUnchanged(trial, familyCode, data) {
  const conditions = { _id: trial._id, familyCode }
  const command = db.command
  for (const field of ['status', 'trialCount', 'lastTriedDate', 'logDates', 'logSources', 'lastLogRecordId', 'manuallyUnlocked']) {
    conditions[field] = Object.prototype.hasOwnProperty.call(trial, field)
      ? command.eq(trial[field])
      : command.exists(false)
  }
  const payload = { ...data }
  // update 的普通对象会合并子字段；撤销和重开连续试吃必须真正移除旧日期。
  if (Object.prototype.hasOwnProperty.call(payload, 'logSources')) payload.logSources = command.set(payload.logSources)
  const res = await db.collection('food_trials').where(conditions).update({ data: payload })
  return !!(res && res.stats && res.stats.updated)
}

async function updateStatusIfUnchanged(trial, familyCode, data) {
  const res = await db.collection('food_trials')
    .where({ _id: trial._id, familyCode, status: trial.status })
    .update({ data })
  return !!(res && res.stats && res.stats.updated)
}

// 严格模式：连续则在原 streak 上加一天并沿用各天来源，断了就重开；宽松模式：不要求连续，累计计数
function buildLogPayload(existing, familyCode, foodName, date, recordId, mode) {
  const relaxed = mode === 'relaxed'
  const consecutive = !!(existing && existing.lastTriedDate && (relaxed || nextDay(existing.lastTriedDate) === date))
  const trialCount = consecutive ? Number(existing.trialCount || 0) + 1 : 1
  const logSources = withLogSource(consecutive ? existing.logSources : {}, date, recordId)
  return {
    familyCode,
    foodName,
    trialCount,
    status: trialCount >= 3 ? 'unlocked' : 'tracking',
    lastTriedDate: date,
    logSources,
    logDates: nextLogDates(existing, date, consecutive),
    lastLogRecordId: String(recordId || ''),
    updateTime: db.serverDate()
  }
}

exports.main = async event => {
  const { action, familyCode, date, status, recordId } = event || {}
  const cleanFamily = typeof familyCode === 'string' ? familyCode.trim() : ''
  const note = String((event && event.note) || '').trim().slice(0, 100)
  const foodName = normalizeFoodName(event && event.foodName)
  if (!cleanFamily) return { success: false, error: 'familyCode required' }

  try {
    if (action === 'list') {
      const [res, trialMode] = await Promise.all([
        db.collection('food_trials').where({ familyCode: cleanFamily }).limit(1000).get(),
        getTrialMode(cleanFamily)
      ])
      return { success: true, data: res.data || [], settings: { trialMode } }
    }

    if (action === 'setTrialMode') {
      if (!TRIAL_MODES.includes(event.mode)) return { success: false, error: 'invalid mode' }
      if (!isValidDate(date)) return { success: false, error: 'date required' }
      return setTrialMode(cleanFamily, event.mode, date)
    }

    if (!foodName) return { success: false, error: 'foodName required' }
    const existingRes = await db.collection('food_trials').where({ familyCode: cleanFamily, foodName }).limit(1).get()
    const existing = existingRes.data && existingRes.data[0]
    const documentId = existing ? existing._id : getTrialDocumentId(cleanFamily, foodName)

    // 家长自定义食材：只建档不打卡，trialCount 0 不会占用"当前连续试吃"
    if (action === 'add') {
      if (existing) return { success: true, data: existing, existed: true }
      const payload = { familyCode: cleanFamily, foodName, trialCount: 0, status: 'tracking', lastTriedDate: '', logSources: {}, lastLogRecordId: '', isCustom: true, updateTime: db.serverDate(), createTime: db.serverDate() }
      const result = await createOrGet(documentId, payload, cleanFamily)
      return { success: true, data: result.data, existed: !result.created }
    }

    if (action === 'log') {
      if (!isValidDate(date)) return { success: false, error: 'date required' }
      const guard = validateLogTarget(existing, date)
      if (guard) return { success: false, error: guard }
      const mode = await getTrialMode(cleanFamily)
      if (mode !== 'relaxed') {
        const activeRes = await db.collection('food_trials').where({ familyCode: cleanFamily, status: 'tracking' }).limit(1000).get()
        const previousDate = previousDay(date)
        const ongoing = (activeRes.data || []).filter(item => item.foodName !== foodName && item.trialCount > 0 && item.trialCount < 3)
        const active = ongoing.find(item => item.lastTriedDate === date || item.lastTriedDate === previousDate)
        if (active) return { success: false, error: `请先完成 ${active.foodName} 的连续试吃` }
        // 补录：别的食材在这天之后还有进行中的试吃，也不能往这天塞第二种
        const later = ongoing.find(item => item.lastTriedDate && item.lastTriedDate > date)
        if (later) return { success: false, error: `${later.foodName} 的连续试吃晚于这一天，不能补录` }
      }
      if (existing) {
        const payload = buildLogPayload(existing, cleanFamily, foodName, date, recordId, mode)
        const updated = await updateTrialIfUnchanged(existing, cleanFamily, payload)
        if (!updated) return { success: false, error: '食材记录已变化，请刷新后重试' }
        return { success: true, data: { ...existing, ...payload } }
      }
      const payload = buildLogPayload(null, cleanFamily, foodName, date, recordId, mode)
      const result = await createOrGet(documentId, { ...payload, createTime: db.serverDate() }, cleanFamily)
      if (result.created) return { success: true, data: result.data }
      // 并发下别人刚建了档（比如同时点了"添加"）：在它之上按正常规则更新
      const raced = result.data
      const racedGuard = validateLogTarget(raced, date)
      if (racedGuard) return { success: false, error: racedGuard }
      const nextPayload = buildLogPayload(raced, cleanFamily, foodName, date, recordId, mode)
      const updated = await updateTrialIfUnchanged(raced, cleanFamily, nextPayload)
      if (!updated) return { success: false, error: '食材记录已变化，请刷新后重试' }
      return { success: true, data: { ...raced, ...nextPayload } }
    }

    if (action === 'transferLogSource') {
      if (!isValidDate(date)) return { success: false, error: 'date required' }
      return transferLogSource(existing, date, recordId)
    }

    if (action === 'undoLog') {
      if (!isValidDate(date)) return { success: false, error: 'date required' }
      if (existing && existing.status === 'allergic') return { success: false, error: '该食材已标记疑似过敏，不能撤销试吃' }
      const nextState = getUndoTrialState(existing, date)
      if (!nextState) return { success: false, error: '只能撤销今天的试吃记录' }
      const { action: _ignored, ...data } = nextState
      const updated = await updateTrialIfUnchanged(existing, cleanFamily, { ...data, updateTime: db.serverDate() })
      if (!updated) return { success: false, error: '食材记录已变化，请刷新后重试' }
      return { success: true }
    }

    if (action === 'remove') {
      if (!existing) return { success: true }
      await db.collection('food_trials').doc(existing._id).remove()
      return { success: true }
    }

    if (action === 'setStatus') {
      if (!['allergic', 'tracking', 'unlocked'].includes(status)) return { success: false, error: 'invalid status' }
      if (status === 'unlocked') {
        if (!isValidDate(date)) return { success: false, error: 'date required' }
        if (existing && existing.status === 'allergic') return { success: false, error: '疑似过敏食材请先恢复推荐，再补登记已解锁' }
        if (existing && existing.status === 'unlocked') return { success: true }
        const manualPayload = {
          familyCode: cleanFamily,
          foodName,
          trialCount: Math.max(3, Number(existing && existing.trialCount) || 0),
          status: 'unlocked',
          manuallyUnlocked: true,
          unlockedDate: date,
          updateTime: db.serverDate()
        }
        if (existing) {
          const updated = await updateStatusIfUnchanged(existing, cleanFamily, manualPayload)
          if (!updated) return { success: false, error: '食材状态已变化，请刷新后重试' }
          return { success: true }
        }
        const result = await createOrGet(documentId, {
          ...manualPayload,
          lastTriedDate: '',
          logDates: [],
          logSources: {},
          lastLogRecordId: '',
          createTime: db.serverDate()
        }, cleanFamily)
        if (!result.created) {
          const raced = result.data
          if (raced.status === 'allergic') return { success: false, error: '疑似过敏食材请先恢复推荐，再补登记已解锁' }
          if (raced.status === 'unlocked') return { success: true }
          const updated = await updateStatusIfUnchanged(raced, cleanFamily, manualPayload)
          if (!updated) return { success: false, error: '食材状态已变化，请刷新后重试' }
        }
        return { success: true }
      }
      if (!existing && status === 'allergic') {
        const allergyDate = date ? (isValidDate(date) ? date : null) : ''
        if (allergyDate === null) return { success: false, error: 'date required' }
        const result = await createOrGet(documentId, {
          familyCode: cleanFamily,
          foodName,
          trialCount: 0,
          status: 'allergic',
          allergyNote: note,
          allergyDate,
          updateTime: db.serverDate(),
          createTime: db.serverDate()
        }, cleanFamily)
        if (!result.created) {
          await db.collection('food_trials').doc(result.data._id).update({
            data: { status: 'allergic', allergyNote: note, allergyDate, updateTime: db.serverDate() }
          })
        }
        return { success: true }
      }
      if (!existing) return { success: false, error: 'food trial required' }
      const nextStatus = status === 'tracking' && Number(existing.trialCount) >= 3 ? 'unlocked' : status
      // 标记过敏时记下症状备注和日期；恢复推荐时保留备注供以后参考
      let extra = {}
      if (status === 'allergic') {
        const allergyDate = date ? (isValidDate(date) ? date : null) : ''
        if (allergyDate === null) return { success: false, error: 'date required' }
        extra = { allergyNote: note, allergyDate }
      }
      await db.collection('food_trials').doc(existing._id).update({ data: { status: nextStatus, ...extra, updateTime: db.serverDate() } })
      return { success: true }
    }

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
