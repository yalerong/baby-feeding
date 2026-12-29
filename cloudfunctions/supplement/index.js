const cloud = require('wx-server-sdk')
const crypto = require('crypto')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function isCollectionMissing(err) {
  const code = err && (err.errCode || err.code)
  const text = String((err && (err.errMsg || err.message)) || '')
  return code === -502005 || code === 'DATABASE_COLLECTION_NOT_EXIST' || /collection.*not exist/i.test(text)
}

function getSupplementDocId(familyCode, date, name) {
  return `supplement_${crypto.createHash('sha256').update(JSON.stringify([familyCode, date, name])).digest('hex')}`
}

exports.main = async (event) => {
  const { action, familyCode, date, name, taken } = event || {}
  const { OPENID } = cloud.getWXContext()
  const cleanFamily = typeof familyCode === 'string' ? familyCode.trim() : ''
  const cleanDate = typeof date === 'string' ? date.trim() : ''
  const cleanName = typeof name === 'string' ? name.trim() : ''

  if (!cleanFamily || !cleanDate || !cleanName) {
    return { success: false, error: 'familyCode/date/name required' }
  }

  try {
    if (action === 'get') {
      try {
        const res = await db.collection('supplement_records')
          .where({ familyCode: cleanFamily, date: cleanDate, name: cleanName })
          .count()
        return { success: true, taken: res.total > 0 }
      } catch (err) {
        if (isCollectionMissing(err)) return { success: true, taken: false }
        throw err
      }
    }

    if (action === 'set') {
      await db.createCollection('supplement_records').catch(() => {})
      const existing = await db.collection('supplement_records')
        .where({ familyCode: cleanFamily, date: cleanDate, name: cleanName })
        .limit(100)
        .get()
      const list = existing.data || []
      if (taken) {
        if (list.length === 0) {
          const docId = getSupplementDocId(cleanFamily, cleanDate, cleanName)
          try {
            await db.collection('supplement_records').add({
              data: {
                _id: docId,
                familyCode: cleanFamily,
                date: cleanDate,
                name: cleanName,
                createBy: OPENID || '',
                createTime: db.serverDate()
              }
            })
          } catch (err) {
            const raced = await db.collection('supplement_records')
              .where({ _id: docId, familyCode: cleanFamily, date: cleanDate, name: cleanName })
              .limit(1)
              .get()
            if (!raced.data || !raced.data[0]) throw err
          }
        }
        return { success: true, taken: true }
      }
      await Promise.all(
        list.map(r => db.collection('supplement_records').doc(r._id).remove())
      )
      return { success: true, taken: false }
    }

    return { success: false, error: 'unknown action' }
  } catch (err) {
    console.error(err)
    return { success: false, error: err.message }
  }
}
