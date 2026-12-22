const dateUtil = require('../../utils/date.js')
const dailyCare = require('../../utils/dailyCare.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')
const { createRequestId } = require('../../utils/requestId.js')

const STOOL_FETCH_DAYS = 30

function buildHomeItemOptions(records, plan) {
  const normalized = dailyCare.normalizePlan(plan)
  const selected = new Set(normalized.homeItems)
  return dailyCare.collectKnownItems(records, normalized).map(name => ({
    name,
    selected: selected.has(name)
  }))
}

Page({
  data: {
    familyCode: '',
    today: '',
    loading: false,
    loadFailed: false,
    saving: false,
    planSaving: false,
    plan: dailyCare.normalizePlan(null),
    homeItemOptions: buildHomeItemOptions([], null),
    carePresets: dailyCare.CARE_PRESETS,
    editingId: '',
    formDate: '',
    formTime: '',
    formItem: '乳果糖',
    formDosage: '',
    dosageChips: dailyCare.getDosageChips('乳果糖', []),
    formNote: '',
    timelineDays: 14,
    timeline: [],
    olderRecords: [],
    totalRecordCount: 0
  },

  onShow() {
    this._active = true
    this._unloaded = false
    this._generation = (this._generation || 0) + 1
    const familyCode = wx.getStorageSync('familyCode') || 'FAMILY'
    const today = dateUtil.todayStr()
    const familyChanged = Boolean(this.data.familyCode && this.data.familyCode !== familyCode)

    if (familyChanged) {
      this._rawRecords = []
      this._rawStools = []
      this._savingOp = null
      this._addRequest = null
      this._pendingSave = null
      this._planSavingOp = null
      this._planRevision = 0
      this._formDirty = false
      this._dosageTouched = false
      this._dosageTouchedForItem = ''
      this.resetForm(today, [])
      this.setData({
        plan: dailyCare.normalizePlan(null),
        homeItemOptions: buildHomeItemOptions([], null),
        timeline: [],
        olderRecords: [],
        totalRecordCount: 0
      })
    } else if (this._pendingSave) {
      const { itemName, title } = this._pendingSave
      this._pendingSave = null
      this.resetForm(today, [], itemName)
      wx.showToast({ title, icon: 'success' })
    } else if (this.data.today && this.data.today !== today) {
      this._addRequest = null
      if (!this.data.editingId && !this._manualDateTime) {
        this.setData({
          formDate: today,
          formTime: dateUtil.nowTimeStr()
        })
      }
    } else if (!this.data.editingId && !this._manualDateTime && !this._addRequest) {
      this.setData({
        formDate: today,
        formTime: dateUtil.nowTimeStr()
      })
    }

    this.setData({
      familyCode,
      today,
      saving: !!this._savingOp,
      planSaving: !!this._planSavingOp
    })
    this.showSnapshot(familyCode, today)
    this.fetchData(familyCode, today)
  },

  onHide() {
    this._active = false
    this._generation = (this._generation || 0) + 1
  },

  onUnload() {
    this._unloaded = true
    this.onHide()
  },

  canRenderMutation(familyCode) {
    return !this._unloaded && this._active !== false && this.data.familyCode === familyCode
  },

  snapshotKey(familyCode) {
    return pageSnapshot.key({ familyCode })
  },

  showSnapshot(familyCode, today) {
    const cached = pageSnapshot.read('dailyCare', this.snapshotKey(familyCode))
    if (cached && typeof cached === 'object') {
      this.applyLoadedData(cached, today, false)
    }
  },

  applyLoadedData(payload, today = this.data.today || dateUtil.todayStr(), save = true) {
    const records = Array.isArray(payload.records) ? dailyCare.sortCareDesc(payload.records) : []
    const stools = Array.isArray(payload.stools) ? payload.stools : []
    const plan = dailyCare.normalizePlan(payload.plan)
    this._rawRecords = records
    this._rawStools = stools
    if (save && this.data.familyCode) {
      pageSnapshot.write('dailyCare', this.snapshotKey(this.data.familyCode), { records, stools, plan })
    }
    const patch = {
      plan,
      homeItemOptions: buildHomeItemOptions(records, plan),
      totalRecordCount: records.length
    }
    if (!this.data.editingId && !this._dosageTouched && !this._addRequest) {
      const item = this.data.formItem || (this._formDirty ? '' : '乳果糖')
      patch.formDosage = dailyCare.suggestDosage(item, records)
      patch.dosageChips = dailyCare.getDosageChips(item, records)
    } else {
      patch.dosageChips = dailyCare.getDosageChips(this.data.formItem, records)
    }
    this.setData(patch)
    this.rebuildTimeline(this.data.timelineDays, today)
  },

  rebuildTimeline(days = this.data.timelineDays, today = this.data.today || dateUtil.todayStr()) {
    const safeDays = Number(days) === 30 ? 30 : 14
    const records = this._rawRecords || []
    const stools = this._rawStools || []
    const timeline = dailyCare.buildCareStoolTimeline({
      careRecords: records,
      stoolRecords: stools,
      days: safeDays,
      today
    })
    const cutoff = dateUtil.addDays(today, -(safeDays - 1))
    const olderRecords = records
      .filter(r => r && r.date && r.date < cutoff)
      .map(r => ({ ...r, shortDate: r.date.slice(5) }))
    this.setData({ timelineDays: safeDays, timeline, olderRecords })
  },

  fetchData(familyCode = this.data.familyCode, today = this.data.today || dateUtil.todayStr()) {
    const seq = this._readSeq = (this._readSeq || 0) + 1
    const generation = this._generation
    const planRevision = this._planRevision || 0
    const isCurrent = () => !this._unloaded && this._active !== false && this._generation === generation &&
      this._readSeq === seq && this.data.familyCode === familyCode
    const stoolStartDate = dateUtil.addDays(today, -(STOOL_FETCH_DAYS - 1))
    const stoolEndDateExclusive = dateUtil.addDays(today, 1)
    this.setData({ loading: true, loadFailed: false })
    return wx.cloud.callFunction({
      name: 'dailyCare',
      data: {
        action: 'list',
        familyCode,
        stoolStartDate,
        stoolEndDateExclusive
      }
    }).then(res => {
      if (!isCurrent()) return
      if (!res.result || !res.result.success || !Array.isArray(res.result.data)) {
        throw new Error((res.result && res.result.error) || '加载失败')
      }
      this.setData({ loading: false })
      const planChangedDuringRead = (this._planRevision || 0) !== planRevision || !!this._planSavingOp
      this.applyLoadedData({
        records: res.result.data || [],
        plan: planChangedDuringRead ? this.data.plan : res.result.plan,
        stools: res.result.stools || []
      }, today, true)
    }).catch(err => {
      if (!isCurrent()) return
      console.error(err)
      this.setData({ loading: false, loadFailed: true })
      wx.showToast({ title: '加载日常调理记录失败', icon: 'none' })
    })
  },

  retryLoad() {
    if (this.data.loading) return
    const today = dateUtil.todayStr()
    if (this.data.today && this.data.today !== today) {
      this.onShow()
      return
    }
    return this.fetchData(this.data.familyCode, today)
  },

  resetForm(today = this.data.today || dateUtil.todayStr(), records = this._rawRecords || [], keepItem = '') {
    this._editOriginal = null
    this._addRequest = null
    this._manualDateTime = false
    this._formDirty = false
    this._dosageTouched = false
    this._dosageTouchedForItem = ''
    const item = keepItem || '乳果糖'
    this.setData({
      editingId: '',
      formDate: today,
      formTime: dateUtil.nowTimeStr(),
      formItem: item,
      formDosage: dailyCare.suggestDosage(item, records),
      dosageChips: dailyCare.getDosageChips(item, records),
      formNote: ''
    })
  },

  bindDateChange(e) {
    if (this._savingOp) return
    this._manualDateTime = true
    this._formDirty = true
    this.setData({ formDate: e.detail.value })
  },

  bindTimeChange(e) {
    if (this._savingOp) return
    this._manualDateTime = true
    this._formDirty = true
    this.setData({ formTime: e.detail.value })
  },

  selectItemPreset(e) {
    if (this._savingOp) return
    const name = e.currentTarget.dataset.name
    if (!name) return
    this._formDirty = true
    const keepCurrentDosage = this.data.editingId && this.data.formItem === name
    if (!keepCurrentDosage) {
      this._dosageTouched = false
      this._dosageTouchedForItem = ''
    }
    this.setData({
      formItem: name,
      formDosage: keepCurrentDosage ? this.data.formDosage : dailyCare.suggestDosage(name, this._rawRecords || []),
      dosageChips: dailyCare.getDosageChips(name, this._rawRecords || [])
    })
  },

  bindItemInput(e) {
    if (this._savingOp) return
    const value = e.detail.value
    const prevName = String(this.data.formItem || '').trim()
    const nextName = String(value || '').trim()
    this._formDirty = true
    const patch = {
      formItem: value,
      dosageChips: dailyCare.getDosageChips(value, this._rawRecords || [])
    }
    if (nextName !== prevName) {
      const touchedItem = this._dosageTouchedForItem || ''
      const isRefiningSameItem = Boolean(
        !this.data.editingId && this._dosageTouched && (
          !touchedItem ||
          (nextName && (nextName.startsWith(touchedItem) || touchedItem.startsWith(nextName)))
        )
      )
      if (!isRefiningSameItem) {
        this._dosageTouched = false
        this._dosageTouchedForItem = ''
        patch.formDosage = dailyCare.suggestDosage(value, this._rawRecords || [])
      }
    }
    this.setData(patch)
  },

  selectDosageChip(e) {
    if (this._savingOp) return
    const dosage = e.currentTarget.dataset.dosage
    if (!dosage) return
    this._formDirty = true
    this._dosageTouched = true
    this._dosageTouchedForItem = String(this.data.formItem || '').trim()
    this.setData({ formDosage: dosage })
  },

  bindDosageInput(e) {
    if (this._savingOp) return
    this._formDirty = true
    this._dosageTouched = true
    this._dosageTouchedForItem = String(this.data.formItem || '').trim()
    this.setData({ formDosage: e.detail.value })
  },

  bindNoteInput(e) {
    if (this._savingOp) return
    this._formDirty = true
    this.setData({ formNote: e.detail.value })
  },

  startEdit(e) {
    if (this._savingOp) return
    const id = e.currentTarget.dataset.id
    const target = (this._rawRecords || []).find(item => item._id === id)
    if (!target) return
    this._addRequest = null
    this._formDirty = true
    this._dosageTouched = true
    this._dosageTouchedForItem = String(target.itemName || '').trim()
    // 编辑基准固定为打开表单时的值，不能用刷新后的列表推断用户改了什么。
    this._editOriginal = {
      date: target.date, time: target.time, itemName: target.itemName,
      dosage: target.dosage || '', note: target.note || ''
    }
    this.setData({
      editingId: target._id,
      formDate: target.date || this.data.today,
      formTime: target.time || dateUtil.nowTimeStr(),
      formItem: target.itemName || '',
      formDosage: target.dosage || '',
      dosageChips: dailyCare.getDosageChips(target.itemName || '', this._rawRecords || []),
      formNote: target.note || ''
    })
    if (typeof wx.pageScrollTo === 'function') {
      wx.pageScrollTo({ scrollTop: 0, duration: 250 })
    }
  },

  cancelEdit() {
    if (this._savingOp) return
    this.resetForm(this.data.today, this._rawRecords || [])
  },

  saveRecord() {
    if (this._savingOp || this.data.loading || this.data.loadFailed) return
    const itemName = String(this.data.formItem || '').trim()
    if (!itemName) {
      wx.showToast({ title: '请选择或输入项目名称', icon: 'none' })
      return
    }
    const familyCode = this.data.familyCode
    const editingId = this.data.editingId
    const data = {
      date: this.data.formDate || this.data.today || dateUtil.todayStr(),
      time: this.data.formTime || dateUtil.nowTimeStr(),
      itemName,
      dosage: String(this.data.formDosage || '').trim(),
      note: String(this.data.formNote || '').trim()
    }
    let request
    if (editingId) {
      const original = this._editOriginal
      const changes = {}
      for (const key of Object.keys(data)) {
        if (data[key] !== original[key]) changes[key] = data[key]
      }
      if (changes.itemName) changes.dosage = data.dosage
      request = { action: 'update', familyCode, _id: editingId, data, original, changes }
    } else {
      if (!this._addRequest || this._addRequest.key !== JSON.stringify([familyCode, data])) {
        // 未手选时间的新登记按点击时刻记录，重试保留原请求的日期和时间。
        if (!this._manualDateTime) {
          data.date = dateUtil.todayStr()
          data.time = dateUtil.nowTimeStr()
          this.setData({ formDate: data.date, formTime: data.time })
        }
        this._addRequest = { key: JSON.stringify([familyCode, data]), id: createRequestId() }
      }
      request = { action: 'add', familyCode, data, requestId: this._addRequest.id }
    }
    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'dailyCare',
      data: request
    }).then(res => {
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '保存失败')
      }
      pageSnapshot.invalidate('dailyCare')
      pageSnapshot.invalidate('home')
      if (this._savingOp !== op || this._unloaded) return
      this._savingOp = null
      this._addRequest = null
      this._planRevision = (this._planRevision || 0) + 1
      const title = editingId ? '已更新' : `已登记 ${itemName}`
      if (this._active === false) {
        this._pendingSave = { title, itemName }
        return
      }
      this.setData({ saving: false, today: dateUtil.todayStr() })
      wx.showToast({ title, icon: 'success' })
      const addedRecord = !editingId
        ? (res.result.existing || { _id: res.result._id || `local_${Date.now()}`, familyCode, ...data })
        : null
      const updatedLocal = editingId
        ? (this._rawRecords || []).map(r => (r._id === editingId ? { ...r, ...(res.result.data || request.changes) } : r))
        : [addedRecord, ...(this._rawRecords || []).filter(r => r && r._id !== addedRecord._id)]
      this._rawRecords = dailyCare.sortCareDesc(updatedLocal)
      this.setData({
        homeItemOptions: buildHomeItemOptions(this._rawRecords, this.data.plan),
        totalRecordCount: this._rawRecords.length
      })
      this.rebuildTimeline(this.data.timelineDays, this.data.today)
      this.resetForm(this.data.today, this._rawRecords, itemName)
      return this.fetchData(familyCode, this.data.today)
    }).catch(err => {
      if (this._savingOp !== op) return
      this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '保存失败', icon: 'none' })
    })
  },

  deleteRecord() {
    if (this._savingOp || !this.data.editingId || this.data.loading || this.data.loadFailed) return
    const targetId = this.data.editingId
    const familyCode = this.data.familyCode
    const generation = this._generation
    wx.showModal({
      title: '删除记录',
      content: '确定删除这条日常调理记录吗？',
      confirmColor: '#D96B52',
      success: modalRes => {
        if (!modalRes.confirm) return
        if (this._savingOp || !this.canRenderMutation(familyCode) || this._generation !== generation || this.data.editingId !== targetId) return
        const op = {}
        this._savingOp = op
        this.setData({ saving: true })
        wx.cloud.callFunction({
          name: 'dailyCare',
          data: { action: 'remove', familyCode, _id: targetId }
        }).then(res => {
          if (this._savingOp === op) this._savingOp = null
          if (!res.result || !res.result.success) {
            throw new Error((res.result && res.result.error) || '删除失败')
          }
          pageSnapshot.invalidate('dailyCare')
          pageSnapshot.invalidate('home')
          if (this._unloaded || this.data.familyCode !== familyCode) return
          if (this._active === false) {
            this._pendingSave = { title: '已删除' }
            return
          }
          this.setData({ saving: false, today: dateUtil.todayStr() })
          wx.showToast({ title: '已删除', icon: 'success' })
          this._rawRecords = (this._rawRecords || []).filter(r => r._id !== targetId)
          this.setData({
            homeItemOptions: buildHomeItemOptions(this._rawRecords, this.data.plan),
            totalRecordCount: this._rawRecords.length
          })
          this.rebuildTimeline(this.data.timelineDays, this.data.today)
          this.resetForm(this.data.today, this._rawRecords)
          return this.fetchData(familyCode, this.data.today)
        }).catch(err => {
          if (this._savingOp === op) this._savingOp = null
          console.error(err)
          if (!this.canRenderMutation(familyCode)) return
          this.setData({ saving: false })
          wx.showToast({ title: err.message || '删除失败', icon: 'none' })
        })
      }
    })
  },

  toggleHomeReminder(e) {
    if (this._planSavingOp || this.data.loading || this.data.loadFailed) {
      this.setData({ plan: { ...this.data.plan } })
      return
    }
    const enabled = Boolean(e.detail && e.detail.value)
    const nextPlan = {
      homeReminderEnabled: enabled,
      homeItems: (this.data.plan && this.data.plan.homeItems) || ['乳果糖']
    }
    return this.savePlan(nextPlan, 'homeReminderEnabled', enabled ? '已开启首页每日打卡' : '已关闭首页打卡')
  },

  toggleHomeItem(e) {
    if (this._planSavingOp || this.data.loading || this.data.loadFailed) return
    const name = e.currentTarget.dataset.name
    if (!name) return
    const currentItems = ((this.data.plan && this.data.plan.homeItems) || ['乳果糖']).slice()
    const idx = currentItems.indexOf(name)
    if (idx >= 0) {
      if (currentItems.length <= 1) {
        wx.showToast({ title: '至少保留 1 项；停药请关闭上方总开关', icon: 'none' })
        return
      }
      currentItems.splice(idx, 1)
    } else {
      if (currentItems.length >= dailyCare.MAX_HOME_ITEMS) {
        wx.showToast({ title: `首页最多展示 ${dailyCare.MAX_HOME_ITEMS} 项`, icon: 'none' })
        return
      }
      currentItems.push(name)
    }
    return this.savePlan({
      homeReminderEnabled: Boolean(this.data.plan && this.data.plan.homeReminderEnabled),
      homeItems: currentItems
    }, 'homeItems', '已更新首页打卡项')
  },

  savePlan(nextPlan, planField, successTitle) {
    if (this._planSavingOp || this.data.loading || this.data.loadFailed) return
    const familyCode = this.data.familyCode
    const op = {}
    this._planSavingOp = op
    this.setData({ planSaving: true })
    return wx.cloud.callFunction({
      name: 'dailyCare',
      data: { action: 'setPlan', familyCode, data: nextPlan, planField, previousPlan: this.data.plan }
    }).then(res => {
      if (this._planSavingOp === op) this._planSavingOp = null
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '设置保存失败')
      }
      pageSnapshot.invalidate('dailyCare')
      pageSnapshot.invalidate('home')
      this._planRevision = (this._planRevision || 0) + 1
      if (!this.canRenderMutation(familyCode)) return
      const savedPlan = dailyCare.normalizePlan(res.result.plan || nextPlan)
      this.setData({
        planSaving: false,
        plan: savedPlan,
        homeItemOptions: buildHomeItemOptions(this._rawRecords || [], savedPlan)
      })
      wx.showToast({ title: successTitle, icon: 'none' })
    }).catch(err => {
      if (this._planSavingOp === op) this._planSavingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      // 还原开关显示为上次已保存状态（浅拷贝触发 switch 重新同步）
      this.setData({ planSaving: false, plan: { ...this.data.plan } })
      wx.showToast({ title: err.message || '设置保存失败', icon: 'none' })
    })
  },

  setTimelineDays(e) {
    const days = Number(e.currentTarget.dataset.days) === 30 ? 30 : 14
    const today = dateUtil.todayStr()
    if (this.data.today && this.data.today !== today) {
      this.setData({ timelineDays: days })
      this.onShow()
      return
    }
    this.rebuildTimeline(days, today)
  },

  copyFollowupSummary() {
    if (this.data.loading || this.data.loadFailed || this._savingOp) return
    if (this.data.today !== dateUtil.todayStr()) {
      this.onShow()
      wx.showToast({ title: '日期已变更，请刷新后再复制', icon: 'none' })
      return
    }
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    const today = this.data.today || dateUtil.todayStr()
    const babyAgeText = birthDate ? dateUtil.ageText(birthDate, today) : ''
    const text = dailyCare.buildCareFollowupSummary({
      careRecords: this._rawRecords || [],
      stoolRecords: this._rawStools || [],
      days: this.data.timelineDays,
      today,
      babyAgeText
    })
    wx.setClipboardData({
      data: text,
      success: () => {
        wx.showToast({ title: '已复制调理与排便对照摘要', icon: 'none' })
      }
    })
  }
})
