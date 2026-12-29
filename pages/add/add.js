const dateUtil = require('../../utils/date.js')
const feedingAudit = require('../../utils/feedingAudit.js')
const menuData = require('../../utils/menuData.js')
const solidFood = require('../../utils/solidFood.js')
const foodUnlock = require('../../utils/foodUnlock.js')
const feedingReminderCache = require('../../utils/feedingReminderCache.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')
const menuStorage = require('../../utils/menuStorage.js')
const { createRequestId } = require('../../utils/requestId.js')
const { mergePageModules } = require('../../utils/mergePageModules.js')
const { createSolidFoodPickerMethods } = require('./solidFoodPicker.js')
const { createTrialSyncMethods } = require('./trialSync.js')

const strainingLabel = '排便费力'
// 保留分隔符，避免取消标记时把自由备注里的“2-3颗”拆开。
const splitStoolDesc = desc => desc.split(/([,，\-、\s]+)/)

// 编辑按实际改动分组校验。旧记录缺少的可选字段按表单默认值比较。
function editRequest(payload, original) {
  const data = { ...payload, before: {} }
  const initial = {
    breastMilk: 0, formula: 0, waterMl: 0, stool: false, stoolDesc: '',
    solidFood: false, solidFoodDishId: '', solidFoodDishName: '', solidFoodGrams: 0, solidFoodFoods: [],
    note: '', images: [], ...original
  }
  for (const keys of [
    ['time'], ['breastMilk'], ['formula'], ['waterMl'], ['stool', 'stoolDesc'],
    // 试吃打卡的归属同时取决于日期和辅食内容。
    ['date', 'solidFood', 'solidFoodDishId', 'solidFoodDishName', 'solidFoodGrams', 'solidFoodFoods'],
    ['note'], ['images']
  ]) {
    if (keys.some(key => payload[key] !== undefined && JSON.stringify(payload[key]) !== JSON.stringify(initial[key]))) {
      keys.forEach(key => { data.before[key] = original[key] === undefined ? null : original[key] })
    }
  }
  if (!('images' in data.before)) delete data.images
  if (!('note' in data.before)) delete data.note
  return data
}

function updateStraining(desc, enabled) {
  const parts = splitStoolDesc(desc)
  if (parts.includes(strainingLabel) === enabled) return desc
  if (enabled) return [desc, strainingLabel].filter(Boolean).join('，')
  // 仅删标记和它前面的分隔符。标记在开头时删后面的分隔符。
  for (let i = parts.length - 1; i >= 0; i -= 2) {
    if (parts[i] === strainingLabel) parts.splice(Math.max(0, i - 1), 2)
  }
  return parts.join('')
}

const solidFoodPickerMethods = createSolidFoodPickerMethods({
  dateUtil, menuData, solidFood, foodUnlock, pageSnapshot, menuStorage
})
const trialSyncMethods = createTrialSyncMethods({
  dateUtil, menuData, solidFood, foodUnlock
})

Page(mergePageModules('add', solidFoodPickerMethods, trialSyncMethods, {
  data: {
    isEdit: false,
    _id: '',
    today: '',
    date: '',
    time: '',
    breastMilk: '',
    showBreastMilk: false,
    formula: '',
    waterMl: '',
    stool: false,
    stoolDesc: '',
    total: 0,
    stoolTextures: ['稀', '稠', '成型', '硬颗粒'],
    stoolColors: ['黄', '非黄色'],
    stoolAmounts: ['极少', '少', '中', '多'],
    stoolStraining: false,
    stoolTextureIndex: -1,
    stoolColorIndex: -1,
    stoolAmountIndex: -1,
    saving: false,
    latestFeeding: null,
    solidFood: false,
    solidFoodDishId: '',
    solidFoodName: '',
    solidFoodCustomName: '',
    solidFoodGrams: '',
    solidFoodFoods: [],
    solidFoodQuickTags: [],
    solidFoodPlannedDishes: [],
    solidFoodFrequentDishes: [],
    solidFoodReused: false,
    solidFoodGramPresets: [5, 10, 20, 30, 50],
    note: '',
    images: []
  },

  onLoad(options = {}) {
    this._addActive = true
    this._addGeneration = (this._addGeneration || 0) + 1
    this._addFamilyCode = wx.getStorageSync('familyCode') || ''
    const today = dateUtil.todayStr()
    if (options.id) {
      const id = decodeURIComponent(options.id)
      wx.setNavigationBarTitle({ title: '编辑记录' })
      this.setData({ isEdit: true, _id: id, today })
      this.loadRecord(id)
    } else {
      wx.setNavigationBarTitle({ title: '添加记录' })
      this.setData({
        today,
        date: today,
        time: dateUtil.nowTimeStr()
      })
      this.loadLatestFeeding(today)
    }
  },

  onShow() {
    const returning = this._addActive === false
    this._addActive = true
    const familyCode = wx.getStorageSync('familyCode') || ''
    const today = dateUtil.todayStr()
    if (today !== this.data.today) this.setData({ today })
    if (familyCode !== this._addFamilyCode) {
      this._addGeneration = (this._addGeneration || 0) + 1
      this._addFamilyCode = familyCode
      this._recentSolidFoodRecords = []
      this._customDishes = []
      this._libraryDishes = []
      this._plannedMenuPlan = null
      this._plannedMenuByWeek = {}
      this._saveRequest = null
      this._foodTrials = []
      this._solidFoodCandidatesKey = ''
      this._solidFoodTrialsFamily = ''
      this._dayFeedings = []
      this.setData({ latestFeeding: null, solidFoodPlannedDishes: [], solidFoodFrequentDishes: [], solidFoodQuickTags: [] })
    }
    if (returning) {
      if (this.data.isEdit && !this._originalRecord) this.loadRecord(this.data._id)
      else if (!this.data.isEdit) this.loadLatestFeeding(this.data.date)
    }
    if (this.data.solidFood) this.loadSolidFoodOptions(returning)
    if (this._pendingMutationFinish) {
      const finish = this._pendingMutationFinish
      this._pendingMutationFinish = null
      finish()
    }
  },

  onHide() {
    this._addActive = false
    this._addGeneration = (this._addGeneration || 0) + 1
    if (this._recordLoading) {
      this._recordLoading = false
      wx.hideLoading()
    }
    if (this._saveLoading) {
      this._saveLoading = false
      wx.hideLoading()
    }
  },

  onUnload() {
    this._addUnloaded = true
    this._pendingMutationFinish = null
    this.onHide()
  },

  finishMutation(familyCode, complete) {
    if (this._addUnloaded || familyCode !== (wx.getStorageSync('familyCode') || '')) return
    if (this._addActive === false) {
      this._pendingMutationFinish = () => this.finishMutation(familyCode, complete)
      return
    }
    complete()
  },

  addReadContext() {
    return { familyCode: wx.getStorageSync('familyCode') || '', generation: this._addGeneration || 0 }
  },

  isCurrentAddRead(context) {
    return this._addActive !== false && context.generation === (this._addGeneration || 0) &&
      context.familyCode === (wx.getStorageSync('familyCode') || '')
  },

  loadLatestFeeding(date) {
    const context = this.addReadContext()
    const familyCode = context.familyCode
    if (!familyCode || !date) return
    // 连同前一天一起拉：凌晨补录要和昨晚的记录比对
    const key = pageSnapshot.key({ operation: 'nearbyFeedings', familyCode, date })
    return pageSnapshot.fetch('add', key, () => wx.cloud.callFunction({
      name: 'getRecords',
      data: { familyCode, startDate: dateUtil.addDays(date, -1), endDateExclusive: dateUtil.addDays(date, 1) }
    })).then(res => {
      if (!this.isCurrentAddRead(context) || this.data.date !== date) return
      const feedings = feedingAudit.feedingRecords((res.result && res.result.data) || [])
      const sameDay = feedings.filter(record => record.date === date)
      this._dayFeedings = feedings
      this.setData({ latestFeeding: sameDay.length ? sameDay[sameDay.length - 1] : null })
    }).catch(err => { if (this.isCurrentAddRead(context)) console.error(err) })
  },

  loadRecord(_id) {
    const context = this.addReadContext()
    const familyCode = context.familyCode
    this._recordLoading = true
    wx.showLoading({ title: '加载中...' })
    const key = pageSnapshot.key({ operation: 'record', familyCode, _id })
    return pageSnapshot.fetch('add', key, () => wx.cloud.callFunction({
      name: 'getRecords',
      data: { familyCode, _id }
    })).then(res => {
      if (!this.isCurrentAddRead(context) || this.data._id !== _id) return
      this._recordLoading = false
      wx.hideLoading()
      if (!res.result || res.result.success === false) {
        throw new Error((res.result && res.result.error) || 'load failed')
      }
      const list = res.result.data || []
      if (list.length === 0) {
        wx.showToast({ title: '记录不存在或已被删除', icon: 'none' })
        if (typeof wx.navigateBack === 'function') wx.navigateBack()
        return
      }
      if (list.length > 0) {
        const r = list[0]
        this._originalRecord = r
        this._stoolDescChanged = false
        const stoolDesc = r.stoolDesc || ''
        const parts = splitStoolDesc(stoolDesc)
        this.setData({
          date: r.date,
          time: r.time,
          breastMilk: r.breastMilk > 0 ? String(r.breastMilk) : '',
          showBreastMilk: r.breastMilk > 0,
          formula: r.formula > 0 ? String(r.formula) : '',
          waterMl: r.waterMl > 0 ? String(r.waterMl) : '',
          stool: r.stool,
          stoolDesc,
          stoolTextureIndex: this.data.stoolTextures.findIndex(value => parts.includes(value)),
          stoolColorIndex: this.data.stoolColors.findIndex(value => parts.includes(value)),
          stoolAmountIndex: this.data.stoolAmounts.findIndex(value => parts.includes(value)),
          stoolStraining: parts.includes(strainingLabel),
          total: r.total || 0,
          solidFood: !!r.solidFood,
          solidFoodDishId: r.solidFoodDishId || '',
          solidFoodName: r.solidFoodDishName || '',
          solidFoodCustomName: r.solidFoodDishId ? '' : (r.solidFoodDishName || ''),
          solidFoodGrams: r.solidFoodGrams > 0 ? String(r.solidFoodGrams) : '',
          solidFoodFoods: Array.isArray(r.solidFoodFoods) ? r.solidFoodFoods : [],
          note: r.note || '',
          images: Array.isArray(r.images) ? r.images : []
        })
        if (r.solidFood) this.loadSolidFoodOptions()
      }
    }).catch(err => {
      if (!this.isCurrentAddRead(context)) return
      this._recordLoading = false
      wx.hideLoading()
      wx.showToast({ title: '加载失败', icon: 'none' })
    })
  },

  bindDateChange(e) {
    const date = e.detail.value
    this._dayFeedings = []
    this.setData({
      date,
      latestFeeding: null,
      ...(this.data.solidFood ? {
        solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(date),
        solidFoodFrequentDishes: this.getFrequentSolidFoodDishes(date),
        solidFoodQuickTags: this.getSolidFoodQuickTags(date, this.data.solidFoodFoods)
      } : {})
    })
    if (!this.data.isEdit) this.loadLatestFeeding(date)
    if (this.data.solidFood) this.loadPlannedMenuForDate(date)
  },

  bindTimeChange(e) {
    this.setData({ time: e.detail.value })
  },

  bindBreastInput(e) {
    const val = parseFloat(e.detail.value) || 0
    this.setData({
      breastMilk: e.detail.value,
      total: val + (parseFloat(this.data.formula) || 0)
    })
  },

  bindFormulaInput(e) {
    const val = parseFloat(e.detail.value) || 0
    this.setData({
      formula: e.detail.value,
      total: (parseFloat(this.data.breastMilk) || 0) + val
    })
  },

  bindWaterInput(e) {
    this.setData({ waterMl: e.detail.value })
  },

  bindStoolChange(e) {
    this.setData({ stool: e.detail.value })
  },

  bindNoteInput(e) {
    this.setData({ note: e.detail.value })
  },

  onImagesChange(e) {
    this.setData({ images: (e.detail && e.detail.images) || [] })
  },

  // 编辑时去掉的、或整条删除的照片，顺手清掉云存储（另一位家长传的可能没权限删，失败忽略）
  cleanupImages(fileList) {
    const list = (fileList || []).filter(Boolean)
    if (!list.length || !wx.cloud || !wx.cloud.deleteFile) return
    wx.cloud.deleteFile({ fileList: list }).catch(err => console.error(err))
  },

  bindStoolTextureChange(e) {
    this._stoolDescChanged = true
    this.setData({ stoolTextureIndex: parseInt(e.detail.value) })
  },

  bindStoolColorChange(e) {
    this._stoolDescChanged = true
    this.setData({ stoolColorIndex: parseInt(e.detail.value) })
  },

  bindStoolAmountChange(e) {
    this._stoolDescChanged = true
    this.setData({ stoolAmountIndex: parseInt(e.detail.value) })
  },

  bindStoolStrainingChange(e) {
    this.setData({ stoolStraining: e.detail.value })
  },

  buildStoolDesc() {
    const { stoolDesc, stoolStraining } = this.data
    if (this.data.isEdit && this._originalRecord && !this._stoolDescChanged) {
      return updateStraining(stoolDesc, stoolStraining)
    }
    const texture = this.data.stoolTextures[this.data.stoolTextureIndex]
    const color = this.data.stoolColors[this.data.stoolColorIndex]
    const amount = this.data.stoolAmounts[this.data.stoolAmountIndex]
    const parts = [texture, color, amount].filter(Boolean)
    if (stoolStraining) parts.push(strainingLabel)
    return parts.join('，')
  },

  submit() {
    if (this.data.saving) return
    if (this.data.isEdit && !this._originalRecord) {
      wx.showToast({ title: '记录还没加载完成，稍后再试', icon: 'none' })
      return
    }
    const familyCode = wx.getStorageSync('familyCode')
    if (!familyCode) {
      wx.showToast({ title: '缺少家庭码', icon: 'none' })
      return
    }

    const parseMilk = value => (value === '' || value === null || value === undefined) ? 0 : Number(value)
    const breast = parseMilk(this.data.breastMilk)
    const formula = parseMilk(this.data.formula)
    if (!Number.isFinite(breast) || breast < 0 || !Number.isFinite(formula) || formula < 0 || !Number.isFinite(breast + formula)) {
      wx.showToast({ title: '奶量需为大于等于0的数字', icon: 'none' })
      return
    }
    const waterMl = feedingAudit.parseWaterMl(this.data.waterMl)
    if (waterMl === null) {
      wx.showToast({ title: '饮水量请填非负整数', icon: 'none' })
      return
    }
    const solidFoodPayload = solidFood.normalize({
      enabled: this.data.solidFood,
      dishId: this.data.solidFoodDishId,
      customName: this.data.solidFoodCustomName,
      grams: this.data.solidFoodGrams
    })

    if (this.data.solidFood && !solidFoodPayload) {
      wx.showToast({ title: '请选择辅食种类并填写克数', icon: 'none' })
      return
    }

    const note = String(this.data.note || '').trim().slice(0, 200)
    if (breast === 0 && formula === 0 && waterMl === 0 && !this.data.stool && !solidFoodPayload.solidFood && this.data.images.length === 0 && !note) {
      wx.showToast({ title: '请至少填写一项记录', icon: 'none' })
      return
    }

    const payload = {
      familyCode,
      date: this.data.date,
      time: this.data.time,
      breastMilk: breast,
      formula: formula,
      total: breast + formula,
      stool: this.data.stool,
      stoolDesc: this.data.stool ? this.buildStoolDesc() : '',
      ...solidFoodPayload,
      solidFoodFoods: solidFoodPayload.solidFood ? solidFood.normalizeFoods(this.data.solidFoodFoods) : [],
      note,
      images: this.data.images.slice(0, 3)
    }
    // 没改水量时省略该字段，避免覆盖家人在另一台设备上补录的水量。
    if (!this.data.isEdit || waterMl !== (this._originalRecord.waterMl || 0)) {
      payload.waterMl = waterMl
    }

    const nearest = payload.total > 0 && feedingAudit.nearestFeeding(this._dayFeedings, payload)
    if (!this.data.isEdit && nearest && feedingAudit.isPossibleDuplicate(nearest.minutes)) {
      wx.showModal({
        title: '可能重复记录',
        content: `距 ${nearest.record.time} 那条记录 ${nearest.minutes} 分钟。请确认这不是同一次喂养的重复录入。`,
        confirmText: '继续保存',
        cancelText: '返回检查',
        success: result => {
          if (result.confirm) this.saveRecord(payload)
        }
      })
      return
    }
    this.saveRecord(payload)
  },

  saveRecord(payload) {
    if (this.data.saving) return
    payload.familyCode = payload.familyCode || wx.getStorageSync('familyCode')
    this.setData({ saving: true })
    this._saveLoading = true
    wx.showLoading({ title: '保存中...', mask: true })
    const hideSaveLoading = () => {
      if (!this._saveLoading) return
      this._saveLoading = false
      if (!this._addUnloaded) wx.hideLoading()
    }
    const isEdit = this.data.isEdit
    if (isEdit) payload._id = this.data._id
    let request
    if (isEdit) {
      request = editRequest(payload, this._originalRecord)
    } else {
      const saveKey = JSON.stringify([payload.familyCode, payload])
      if (!this._saveRequest || this._saveRequest.key !== saveKey) {
        this._saveRequest = { key: saveKey, requestId: createRequestId() }
      }
      request = { ...payload, requestId: this._saveRequest.requestId }
    }
    wx.cloud.callFunction({
      name: isEdit ? 'updateRecord' : 'addRecord',
      data: request
    }).then(res => {
      if (res.result && res.result.success) {
        if (!isEdit) this._saveRequest = null
        feedingReminderCache.clearForToday(payload.familyCode, dateUtil.todayStr())
        const syncFood = !isEdit || 'solidFood' in request.before
        if (payload.solidFood && syncFood) {
          wx.setStorageSync('lastSolidFoodSelection', {
            dishId: payload.solidFoodDishId,
            name: payload.solidFoodDishName,
            grams: payload.solidFoodGrams,
            solidFoodFoods: payload.solidFoodFoods
          })
        }
        const saved = isEdit ? '修改成功' : '保存成功'
        const recordId = isEdit ? this.data._id : (res.result._id || '')
        const syncTrial = () => !syncFood ? Promise.resolve() : this.syncSolidFoodTrial({
          before: isEdit ? this._originalRecord : null,
          after: payload,
          recordId,
          silent: true
        })
        const finish = syncResult => this.finishMutation(payload.familyCode, () => {
          if (syncResult && syncResult.status === 'failed' && syncResult.message) {
            wx.showModal({
              title: saved,
              content: `记录已保存，试吃未同步：${syncResult.message}`,
              confirmText: '重试同步',
              cancelText: '稍后',
              success: modalRes => {
                if (modalRes.confirm) {
                  this._saveLoading = true
                  wx.showLoading({ title: '同步中...', mask: true })
                  syncTrial().then(retryResult => {
                    hideSaveLoading()
                    finish(retryResult)
                  })
                  return
                }
                this.finishMutation(payload.familyCode, () => wx.navigateBack())
              },
              fail: () => this.finishMutation(payload.familyCode, () => wx.navigateBack())
            })
            return
          }
          if (syncResult && syncResult.status === 'skipped' && syncResult.message) {
            wx.showModal({
              title: saved,
              content: syncResult.message,
              showCancel: false,
              success: () => this.finishMutation(payload.familyCode, () => wx.navigateBack()),
              fail: () => this.finishMutation(payload.familyCode, () => wx.navigateBack())
            })
            return
          }
          const hasSyncMsg = Boolean(syncResult && syncResult.message)
          wx.showToast({
            title: hasSyncMsg ? `${saved}，${syncResult.message}`.slice(0, 40) : saved,
            icon: hasSyncMsg ? 'none' : 'success',
            duration: hasSyncMsg ? 2500 : 1500
          })
          setTimeout(() => this.finishMutation(payload.familyCode, () => wx.navigateBack()), 800)
        })
        return syncTrial().then(syncResult => {
          hideSaveLoading()
          if (isEdit && request.images && !res.result.photosCleaned && Array.isArray(this._originalRecord.images)) {
            this.cleanupImages(this._originalRecord.images.filter(url => !payload.images.includes(url)))
          }
          finish(syncResult)
        })
      }
      hideSaveLoading()
      if (this._addUnloaded) return
      this.setData({ saving: false })
      if (this._addActive === false) return
      const conflict = res.result && res.result.error === 'record changed'
      wx.showToast({ title: conflict ? '记录已更新，请返回重新打开' : (isEdit ? '修改失败' : '保存失败'), icon: 'none' })
    }).catch(err => {
      hideSaveLoading()
      console.error(err)
      if (this._addUnloaded) return
      this.setData({ saving: false })
      if (this._addActive !== false) wx.showToast({ title: isEdit ? '修改失败' : '保存失败', icon: 'none' })
    })
  },

  deleteRecord() {
    if (this.data.saving || this._deleteModalOpen) return
    if (!this.data.isEdit || !this.data._id) return
    if (!this._originalRecord) {
      wx.showToast({ title: '记录还没加载完成，稍后再试', icon: 'none' })
      return
    }

    const familyCode = wx.getStorageSync('familyCode')
    const recordId = this.data._id
    const originalRecord = this._originalRecord
    this._deleteModalOpen = true
    wx.showModal({
      title: '确认删除',
      content: '删除后无法恢复，确定吗？',
      confirmColor: '#ff4d4f',
      success: (res) => {
        this._deleteModalOpen = false
        if (!res.confirm || this.data.saving || this._addUnloaded) return
        this.setData({ saving: true })
        wx.showLoading({ title: '删除中...', mask: true })
        let deleted = false
        wx.cloud.callFunction({
          name: 'deleteRecord',
          data: { _id: recordId, familyCode }
        }).then(res => {
          if (!res.result || !res.result.success) {
            if (!this._addUnloaded) {
              wx.hideLoading()
              this.setData({ saving: false })
            }
            if (!this._addUnloaded && this._addActive !== false) wx.showToast({ title: '删除失败', icon: 'none' })
            return
          }
          deleted = true
          feedingReminderCache.clearForToday(familyCode, dateUtil.todayStr())
          if (!res.result.photosCleaned) this.cleanupImages(originalRecord.images)
          const syncTrial = () => this.syncSolidFoodTrial({
            before: originalRecord,
            after: null,
            recordId,
            silent: true
          })
          const finish = syncResult => this.finishMutation(familyCode, () => {
            if (syncResult && syncResult.status === 'failed' && syncResult.message) {
              wx.showModal({
                title: '已删除',
                content: `记录已删除，试吃未回退：${syncResult.message}`,
                confirmText: '重试同步',
                cancelText: '稍后',
                success: modalRes => {
                  if (modalRes.confirm) {
                    wx.showLoading({ title: '同步中...', mask: true })
                    syncTrial().then(retryResult => {
                      if (!this._addUnloaded) wx.hideLoading()
                      finish(retryResult)
                    })
                    return
                  }
                  this.finishMutation(familyCode, () => wx.navigateBack())
                },
                fail: () => this.finishMutation(familyCode, () => wx.navigateBack())
              })
              return
            }
            const hasSyncMsg = Boolean(syncResult && syncResult.message)
            const title = hasSyncMsg ? `已删除，${syncResult.message}`.slice(0, 40) : '已删除'
            wx.showToast({ title, icon: hasSyncMsg ? 'none' : 'success', duration: hasSyncMsg ? 2500 : 1500 })
            setTimeout(() => this.finishMutation(familyCode, () => wx.navigateBack()), 800)
          })
          return syncTrial().then(syncResult => {
            if (!this._addUnloaded) wx.hideLoading()
            finish(syncResult)
          })
        }).catch(err => {
          if (!this._addUnloaded) wx.hideLoading()
          console.error(err)
          if (deleted) return
          if (!this._addUnloaded) this.setData({ saving: false })
          if (!this._addUnloaded && this._addActive !== false) wx.showToast({ title: '删除失败', icon: 'none' })
        })
      },
      fail: () => {
        this._deleteModalOpen = false
      }
    })
  },

  goBack() {
    wx.navigateBack()
  }
}))
