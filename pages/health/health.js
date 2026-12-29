const dateUtil = require('../../utils/date.js')
const healthLog = require('../../utils/healthLog.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')

function buildSymptomOptions(selectedList) {
  const set = new Set(selectedList || [])
  return healthLog.SYMPTOM_OPTIONS.map(name => ({ name, selected: set.has(name) }))
}

function decorateRecord(record) {
  const hasTemp = typeof record.temperature === 'number' && Number.isFinite(record.temperature)
  return {
    ...record,
    hasTemp,
    tempText: hasTemp ? healthLog.formatTemperature(record.temperature) : '',
    tempLevel: hasTemp ? healthLog.temperatureLevel(record.temperature) : '',
    tempLevelLabel: hasTemp ? healthLog.temperatureLevelLabel(record.temperature) : '',
    symptoms: Array.isArray(record.symptoms) ? record.symptoms : [],
    shortDate: record.date ? record.date.slice(5) : ''
  }
}

Page({
  data: {
    familyCode: '',
    today: '',
    loading: false,
    loadFailed: false,
    saving: false,
    records: [],
    antipyreticStatus: { visible: false, items: [], disclaimer: healthLog.DISCLAIMER },
    summaryDays: 3,
    medicinePresets: healthLog.MEDICINE_PRESETS,
    symptomOptions: buildSymptomOptions([]),
    editingId: '',
    formDate: '',
    formTime: '',
    formTemperature: '',
    formMedicine: '',
    formDosage: '',
    formSymptoms: [],
    formNote: ''
  },

  onShow() {
    this._active = true
    this._generation = (this._generation || 0) + 1
    const familyCode = wx.getStorageSync('familyCode') || 'FAMILY'
    const today = dateUtil.todayStr()
    const familyChanged = Boolean(this.data.familyCode && this.data.familyCode !== familyCode)
    const dayChanged = Boolean(this.data.today && this.data.today !== today)

    const hasDraft = Boolean(
      String(this.data.formTemperature || '').trim() ||
      String(this.data.formMedicine || '').trim() ||
      String(this.data.formDosage || '').trim() ||
      (Array.isArray(this.data.formSymptoms) && this.data.formSymptoms.length > 0) ||
      String(this.data.formNote || '').trim()
    )

    if (familyChanged) {
      this._rawRecords = []
      this._savingOp = null
      this._pendingMutation = null
      this.resetForm(today)
      this.setData({
        records: [],
        loadFailed: false,
        antipyreticStatus: { visible: false, items: [], disclaimer: healthLog.DISCLAIMER }
      })
    } else if (this._pendingMutation && this._pendingMutation.familyCode === familyCode) {
      const pending = this._pendingMutation
      this._pendingMutation = null
      this.resetForm(today)
      if (pending.toastTitle) wx.showToast({ title: pending.toastTitle, icon: 'success' })
    } else if (!this.data.editingId && (!this.data.formDate || (dayChanged && !hasDraft))) {
      this.setData({
        formDate: today,
        formTime: dateUtil.nowTimeStr()
      })
    }

    this.setData({ familyCode, today, saving: !!this._savingOp })
    this.showSnapshot(familyCode)
    this.fetchRecords(familyCode)
    this.startTimer()
  },

  onHide() {
    this._active = false
    this._generation = (this._generation || 0) + 1
    this.stopTimer()
  },

  onUnload() {
    this._unloaded = true
    this.onHide()
  },

  canRenderMutation(familyCode) {
    return !this._unloaded && this._active !== false && this.data.familyCode === familyCode
  },

  startTimer() {
    this.stopTimer()
    this._timer = setInterval(() => {
      if (this._active === false) return
      const today = dateUtil.todayStr()
      if (this.data.today && today !== this.data.today) {
        this.onShow()
        return
      }
      this.refreshAntipyreticStatus()
    }, 60000)
  },

  stopTimer() {
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  },

  snapshotKey(familyCode) {
    return pageSnapshot.key({ familyCode })
  },

  showSnapshot(familyCode) {
    const cached = pageSnapshot.read('health', this.snapshotKey(familyCode))
    if (Array.isArray(cached)) {
      this.applyRecords(cached, false)
    }
  },

  applyRecords(rawRecords, save = true) {
    const list = Array.isArray(rawRecords) ? rawRecords : []
    this._rawRecords = list
    if (save && this.data.familyCode) {
      pageSnapshot.write('health', this.snapshotKey(this.data.familyCode), list)
    }
    this.setData({
      records: list.map(decorateRecord),
      antipyreticStatus: healthLog.getAntipyreticStatus(list)
    })
  },

  refreshAntipyreticStatus() {
    if (!Array.isArray(this._rawRecords)) return
    this.setData({
      antipyreticStatus: healthLog.getAntipyreticStatus(this._rawRecords)
    })
  },

  fetchRecords(familyCode = this.data.familyCode) {
    const seq = this._readSeq = (this._readSeq || 0) + 1
    const generation = this._generation
    const isCurrent = () => !this._unloaded && this._active !== false && this._generation === generation &&
      this._readSeq === seq && this.data.familyCode === familyCode
    this.setData({ loading: true, loadFailed: false })
    return wx.cloud.callFunction({
      name: 'healthRecord',
      data: { action: 'list', familyCode }
    }).then(res => {
      if (!isCurrent()) return
      this.setData({ loading: false, loadFailed: false })
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '加载失败')
      }
      this.applyRecords(res.result.data || [], true)
    }).catch(err => {
      if (!isCurrent()) return
      console.error(err)
      this.setData({ loading: false, loadFailed: true })
      wx.showToast({ title: '加载健康记录失败', icon: 'none' })
    })
  },

  retryLoad() {
    if (!this.data.loading) return this.fetchRecords(this.data.familyCode)
  },

  resetForm(today = this.data.today || dateUtil.todayStr()) {
    this.setData({
      editingId: '',
      formDate: today,
      formTime: dateUtil.nowTimeStr(),
      formTemperature: '',
      formMedicine: '',
      formDosage: '',
      formSymptoms: [],
      symptomOptions: buildSymptomOptions([]),
      formNote: ''
    })
  },

  bindDateChange(e) {
    this.setData({ formDate: e.detail.value })
  },

  bindTimeChange(e) {
    this.setData({ formTime: e.detail.value })
  },

  bindTempInput(e) {
    this.setData({ formTemperature: e.detail.value })
  },

  bindMedicineInput(e) {
    this.setData({ formMedicine: e.detail.value })
  },

  bindDosageInput(e) {
    this.setData({ formDosage: e.detail.value })
  },

  bindNoteInput(e) {
    this.setData({ formNote: e.detail.value })
  },

  selectMedicinePreset(e) {
    const name = e.currentTarget.dataset.name
    if (!name) return
    const next = this.data.formMedicine === name ? '' : name
    this.setData({
      formMedicine: next,
      formDosage: next ? this.data.formDosage : ''
    })
  },

  toggleSymptom(e) {
    const name = e.currentTarget.dataset.name
    if (!name) return
    const current = Array.isArray(this.data.formSymptoms) ? [...this.data.formSymptoms] : []
    const idx = current.indexOf(name)
    if (idx >= 0) current.splice(idx, 1)
    else current.push(name)
    this.setData({
      formSymptoms: current,
      symptomOptions: buildSymptomOptions(current)
    })
  },

  startEdit(e) {
    const id = e.currentTarget.dataset.id
    const target = (this._rawRecords || []).find(item => item._id === id)
    if (!target) return
    const symptoms = Array.isArray(target.symptoms) ? [...target.symptoms] : []
    this.setData({
      editingId: target._id,
      formDate: target.date || this.data.today,
      formTime: target.time || dateUtil.nowTimeStr(),
      formTemperature: typeof target.temperature === 'number' ? String(target.temperature) : '',
      formMedicine: target.medicineName || '',
      formDosage: target.dosage || '',
      formSymptoms: symptoms,
      symptomOptions: buildSymptomOptions(symptoms),
      formNote: target.note || ''
    })
    if (typeof wx.pageScrollTo === 'function') {
      wx.pageScrollTo({ scrollTop: 0, duration: 250 })
    }
  },

  cancelEdit() {
    this.resetForm()
  },

  saveRecord() {
    if (this._savingOp) return
    const rawTemp = String(this.data.formTemperature || '').trim()
    let temperature = null
    if (rawTemp) {
      const parsed = Number(rawTemp)
      if (!Number.isFinite(parsed) || parsed < 34 || parsed > 43) {
        wx.showToast({ title: '体温请在 34.0 ~ 43.0℃ 之间', icon: 'none' })
        return
      }
      temperature = Math.round(parsed * 10) / 10
    }
    const medicineName = String(this.data.formMedicine || '').trim()
    const dosage = medicineName ? String(this.data.formDosage || '').trim() : ''
    const symptoms = Array.isArray(this.data.formSymptoms) ? this.data.formSymptoms : []
    const note = String(this.data.formNote || '').trim()
    if (temperature === null && !medicineName && symptoms.length === 0 && !note) {
      wx.showToast({ title: '请至少填写体温、用药、症状或备注', icon: 'none' })
      return
    }

    const familyCode = this.data.familyCode
    const editingId = this.data.editingId
    const data = {
      date: this.data.formDate || this.data.today || dateUtil.todayStr(),
      time: this.data.formTime || dateUtil.nowTimeStr(),
      temperature,
      medicineName,
      dosage,
      symptoms,
      note
    }

    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'healthRecord',
      data: editingId
        ? { action: 'update', familyCode, _id: editingId, data }
        : { action: 'add', familyCode, data }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '保存失败')
      }
      pageSnapshot.invalidate('health')
      pageSnapshot.invalidate('home')
      const toastTitle = editingId ? '已更新' : '已记录'
      if (!this.canRenderMutation(familyCode)) {
        if (!this._unloaded && this.data.familyCode === familyCode) {
          this._pendingMutation = { familyCode, toastTitle }
        }
        return
      }
      this.setData({ saving: false })
      wx.showToast({ title: toastTitle, icon: 'success' })
      this.resetForm()
      return this.fetchRecords(familyCode)
    }).catch(err => {
      if (this._savingOp === op) this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '保存失败', icon: 'none' })
    })
  },

  deleteRecord() {
    if (this._savingOp || !this.data.editingId) return
    const targetId = this.data.editingId
    const familyCode = this.data.familyCode
    const generation = this._generation
    wx.showModal({
      title: '删除记录',
      content: '确定删除这条发热/用药记录吗？',
      confirmColor: '#D96B52',
      success: modalRes => {
        if (!modalRes.confirm) return
        if (this._savingOp || !this.canRenderMutation(familyCode) || this._generation !== generation) return
        const op = {}
        this._savingOp = op
        this.setData({ saving: true })
        wx.cloud.callFunction({
          name: 'healthRecord',
          data: { action: 'remove', familyCode, _id: targetId }
        }).then(res => {
          if (this._savingOp === op) this._savingOp = null
          if (!res.result || !res.result.success) {
            throw new Error((res.result && res.result.error) || '删除失败')
          }
          pageSnapshot.invalidate('health')
          pageSnapshot.invalidate('home')
          if (!this.canRenderMutation(familyCode)) {
            if (!this._unloaded && this.data.familyCode === familyCode) {
              this._pendingMutation = { familyCode, toastTitle: '已删除' }
            }
            return
          }
          this.setData({ saving: false })
          wx.showToast({ title: '已删除', icon: 'success' })
          this.resetForm()
          return this.fetchRecords(familyCode)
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

  setSummaryDays(e) {
    const days = Number(e.currentTarget.dataset.days) === 7 ? 7 : 3
    this.setData({ summaryDays: days })
  },

  copySummary() {
    if (this.data.loading || this.data.saving) {
      wx.showToast({ title: '记录同步中，请稍候', icon: 'none' })
      return
    }
    if (this.data.loadFailed) {
      wx.showToast({ title: '健康记录加载失败，请先重试', icon: 'none' })
      return
    }
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    const today = this.data.today || dateUtil.todayStr()
    const babyAgeText = birthDate ? dateUtil.ageText(birthDate, today) : ''
    const text = healthLog.buildIllnessSummary(this._rawRecords || [], {
      days: this.data.summaryDays,
      today,
      babyAgeText
    })
    wx.setClipboardData({
      data: text,
      success: () => {
        wx.showToast({ title: '已复制就诊病程摘要', icon: 'none' })
      }
    })
  }
})
