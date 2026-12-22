const dateUtil = require('../../utils/date.js')
const sleepLog = require('../../utils/sleepLog.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')

function emptySummary() {
  return {
    daytimeCount: 0,
    daytimeMinutes: 0,
    daytimeText: '0 分钟',
    nighttimeCount: 0,
    nighttimeMinutes: 0,
    nighttimeText: '0 分钟',
    totalCount: 0,
    totalMinutes: 0,
    totalText: '0 分钟',
    nightRating: null,
    nightDisplayText: '未评',
    items: []
  }
}

Page({
  data: {
    familyCode: '',
    today: '',
    selectedDate: '',
    loading: false,
    nightReady: false,
    saving: false,
    ongoingSleep: null,
    timerNote: '',
    nightRatingOptions: sleepLog.NIGHT_RATING_OPTIONS,
    nightNote: '',
    nightNoteDirty: false,
    summary: emptySummary(),
    showForm: false,
    editingId: '',
    editingInstanceId: '',
    editingOngoing: false,
    finishOngoing: false,
    formStartDate: '',
    formStartTime: '',
    formEndDate: '',
    formEndTime: '',
    formNote: '',
    previewDurationText: '',
    previewDurationError: ''
  },

  onShow() {
    this._active = true
    this._generation = (this._generation || 0) + 1
    const familyCode = wx.getStorageSync('familyCode') || 'FAMILY'
    const today = dateUtil.todayStr()
    const familyChanged = Boolean(this.data.familyCode && this.data.familyCode !== familyCode)
    const wasViewingToday = !this.data.selectedDate || this.data.selectedDate === this.data.today
    const selectedDate = familyChanged ? today : (wasViewingToday ? today : this.data.selectedDate)
    const dateChanged = Boolean(this.data.selectedDate && this.data.selectedDate !== selectedDate)

    if (familyChanged) {
      this._rawRecords = []
      this._savingOp = null
      this.setData({
        ongoingSleep: null,
        summary: emptySummary(),
        showForm: false,
        editingId: '',
        editingInstanceId: '',
        editingOngoing: false,
        finishOngoing: false,
        timerNote: '',
        nightNote: '',
        nightNoteDirty: false
      })
    } else if (dateChanged) {
      this.setData({ nightNote: '', nightNoteDirty: false })
    }

    this.setData({
      familyCode,
      today,
      selectedDate,
      nightReady: false,
      saving: !!this._savingOp
    })
    this.showSnapshot(familyCode, selectedDate)
    this.fetchRecords(selectedDate, familyCode)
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

  onPullDownRefresh() {
    const done = () => {
      if (typeof wx.stopPullDownRefresh === 'function') wx.stopPullDownRefresh()
    }
    const today = dateUtil.todayStr()
    if (this.data.today && this.data.today !== today) {
      this.onShow()
      done()
      return
    }
    Promise.resolve(this.fetchRecords(this.data.selectedDate, this.data.familyCode)).then(done, done)
  },

  shouldResyncOnError(message) {
    return /已变化|已结束|已有进行中|已记录|已清除|record not found/i.test(String(message || ''))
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
      if (Array.isArray(this._rawRecords) && this.data.ongoingSleep) {
        this.setData({ ongoingSleep: sleepLog.getOngoingSleep(this._rawRecords) })
      }
    }, 60000)
  },

  stopTimer() {
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  },

  snapshotKey(familyCode, date) {
    return pageSnapshot.key({ familyCode, date })
  },

  syncNightNote(summary, force = false) {
    const savedNote = (summary && summary.nightRating && summary.nightRating.note) || ''
    if (force || !this.data.nightNoteDirty) {
      this.setData({ nightNote: savedNote, nightNoteDirty: false })
    }
  },

  showSnapshot(familyCode, date) {
    const cached = pageSnapshot.read('sleep', this.snapshotKey(familyCode, date))
    if (Array.isArray(cached)) {
      this.applyRecords(cached, date, false)
      return
    }
    const summary = sleepLog.summarizeSleepForDate(this._rawRecords || [], date)
    this.setData({ summary })
    this.syncNightNote(summary)
  },

  applyRecords(rawRecords, date = this.data.selectedDate, save = true) {
    const list = Array.isArray(rawRecords) ? rawRecords : []
    this._rawRecords = list
    if (save && this.data.familyCode && date) {
      pageSnapshot.write('sleep', this.snapshotKey(this.data.familyCode, date), list)
    }
    const summary = sleepLog.summarizeSleepForDate(list, date)
    this.setData({
      ongoingSleep: sleepLog.getOngoingSleep(list),
      summary
    })
    this.syncNightNote(summary)
  },

  fetchRecords(date = this.data.selectedDate, familyCode = this.data.familyCode) {
    const seq = this._readSeq = (this._readSeq || 0) + 1
    const generation = this._generation
    const isCurrent = () => this._active !== false && this._generation === generation &&
      this._readSeq === seq && this.data.familyCode === familyCode && this.data.selectedDate === date
    const startDate = dateUtil.addDays(date, -7)
    const endDateExclusive = dateUtil.addDays(date, 2)
    this.setData({ loading: true })
    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: { action: 'list', familyCode, startDate, endDateExclusive }
    }).then(res => {
      if (!isCurrent()) return
      if (!res.result || !res.result.success || !Array.isArray(res.result.data)) {
        throw new Error((res.result && res.result.error) || '加载失败')
      }
      this.applyRecords(res.result.data, date, true)
      this.setData({ loading: false, nightReady: true })
    }).catch(err => {
      if (!isCurrent()) return
      console.error(err)
      this.setData({ loading: false, nightReady: false })
      wx.showToast({ title: '加载睡眠记录失败', icon: 'none' })
    })
  },

  retryLoad() {
    if (!this.data.loading) return this.fetchRecords()
  },

  switchDate(nextDate) {
    if (!nextDate || nextDate === this.data.selectedDate) return
    if (this.data.today && nextDate > this.data.today) return
    this.setData({ selectedDate: nextDate, nightReady: false, nightNote: '', nightNoteDirty: false })
    this.showSnapshot(this.data.familyCode, nextDate)
    this.fetchRecords(nextDate, this.data.familyCode)
  },

  prevDay() {
    this.switchDate(dateUtil.addDays(this.data.selectedDate || this.data.today, -1))
  },

  nextDay() {
    const next = dateUtil.addDays(this.data.selectedDate || this.data.today, 1)
    if (this.data.today && next > this.data.today) return
    this.switchDate(next)
  },

  goToday() {
    this.switchDate(this.data.today || dateUtil.todayStr())
  },

  bindDateChange(e) {
    this.switchDate(e.detail.value)
  },

  bindTimerNoteInput(e) {
    this.setData({ timerNote: e.detail.value })
  },

  bindNightNoteInput(e) {
    const value = e.detail.value
    const savedNote = (this.data.summary.nightRating && this.data.summary.nightRating.note) || ''
    this.setData({
      nightNote: value,
      nightNoteDirty: String(value || '').trim() !== String(savedNote || '').trim()
    })
  },

  selectNightRating(e) {
    const rating = e.currentTarget.dataset.rating
    if (!sleepLog.getNightRatingMeta(rating)) return
    return this.saveNightRating(rating)
  },

  saveNightNote() {
    const current = this.data.summary.nightRating
    if (!current || !current.rating) {
      wx.showToast({ title: '请先选择 优 / 良 / 差', icon: 'none' })
      return
    }
    if (this.data.nightNoteDirty) return this.saveNightRating(current.rating, true)
  },

  saveNightRating(rating, noteOnly = false) {
    if (this._savingOp || !this.data.nightReady) return
    const meta = sleepLog.getNightRatingMeta(rating)
    if (!meta) return
    const familyCode = this.data.familyCode
    const targetDate = this.data.selectedDate || this.data.today || dateUtil.todayStr()
    const note = String(this.data.nightNote || '').trim()
    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: {
        action: this.data.summary.nightRating ? 'setNightRating' : 'createNightRating',
        familyCode,
        data: {
          date: targetDate, rating,
          ...(this.data.nightNoteDirty ? { note } : {}),
          ...(noteOnly ? { noteOnly: true } : {})
        }
      }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (res.result && res.result.existing) {
        pageSnapshot.invalidate('sleep')
        if (!this.canRenderMutation(familyCode)) return
        this.setData({ saving: false })
        wx.showToast({ title: '已有评级，请核对', icon: 'none' })
        return this.fetchRecords(this.data.selectedDate, familyCode)
      }
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '保存失败')
      }
      pageSnapshot.invalidate('sleep')
      if (!this.canRenderMutation(familyCode)) return
      const savedDoc = {
        _id: res.result._id || `night_${targetDate}`,
        familyCode,
        recordType: 'night_rating',
        startDate: targetDate,
        startTime: '',
        endDate: '',
        endTime: '',
        durationMinutes: 0,
        ongoing: false,
        rating: (res.result.data && res.result.data.rating) || rating,
        note: res.result.data ? res.result.data.note || '' : note
      }
      this._rawRecords = (this._rawRecords || [])
        .filter(r => !(sleepLog.isNightRatingRecord(r) && r.startDate === targetDate))
        .concat([savedDoc])
      const unchangedDraft = this.data.selectedDate === targetDate && String(this.data.nightNote || '').trim() === note
      this.setData({
        saving: false,
        summary: sleepLog.summarizeSleepForDate(this._rawRecords, this.data.selectedDate),
        ...(unchangedDraft ? { nightNote: savedDoc.note, nightNoteDirty: false } : {})
      })
      wx.showToast({ title: noteOnly ? '已保存备注' : `夜间睡眠：${meta.label}`, icon: 'success' })
      return this.fetchRecords(this.data.selectedDate, familyCode)
    }).catch(err => {
      if (this._savingOp === op) this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '保存失败', icon: 'none' })
      if (this.shouldResyncOnError(err.message)) return this.fetchRecords(this.data.selectedDate, familyCode)
    })
  },

  clearNightRating() {
    if (this._savingOp || !this.data.nightReady || !this.data.summary.nightRating) return
    const familyCode = this.data.familyCode
    const targetDate = this.data.selectedDate || this.data.today || dateUtil.todayStr()
    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: {
        action: 'clearNightRating',
        familyCode,
        data: { date: targetDate }
      }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '清除失败')
      }
      pageSnapshot.invalidate('sleep')
      if (!this.canRenderMutation(familyCode)) return
      this._rawRecords = (this._rawRecords || [])
        .filter(r => !(sleepLog.isNightRatingRecord(r) && r.startDate === targetDate))
      this.setData({
        saving: false,
        summary: sleepLog.summarizeSleepForDate(this._rawRecords, this.data.selectedDate),
        ...(this.data.selectedDate === targetDate ? { nightNote: '', nightNoteDirty: false } : {})
      })
      wx.showToast({ title: '已清除昨晚评级', icon: 'none' })
      return this.fetchRecords(this.data.selectedDate, familyCode)
    }).catch(err => {
      if (this._savingOp === op) this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '清除失败', icon: 'none' })
    })
  },

  startSleep() {
    if (this._savingOp || this.data.ongoingSleep) return
    const familyCode = this.data.familyCode
    const today = dateUtil.todayStr()
    const time = dateUtil.nowTimeStr()
    const note = String(this.data.timerNote || '').trim()
    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: {
        action: 'start',
        familyCode,
        data: { startDate: today, startTime: time, note }
      }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (!res.result || !res.result.success) {
        const msg = (res.result && res.result.error) || '开始失败'
        if (res.result && res.result.existing && this.canRenderMutation(familyCode)) {
          this.setData({ saving: false })
          wx.showToast({ title: msg, icon: 'none' })
          return this.fetchRecords(this.data.selectedDate, familyCode)
        }
        throw new Error(msg)
      }
      pageSnapshot.invalidate('sleep')
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false, timerNote: '' })
      wx.showToast({ title: '已开始记录睡眠', icon: 'success' })
      return this.fetchRecords(this.data.selectedDate, familyCode)
    }).catch(err => {
      if (this._savingOp === op) this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '开始失败', icon: 'none' })
      if (this.shouldResyncOnError(err.message)) return this.fetchRecords(this.data.selectedDate, familyCode)
    })
  },

  stopSleep() {
    const ongoing = this.data.ongoingSleep
    if (this._savingOp || !ongoing) return
    const familyCode = this.data.familyCode
    const endDate = dateUtil.todayStr()
    const endTime = dateUtil.nowTimeStr()
    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: {
        action: 'stop',
        familyCode,
        _id: ongoing._id,
        instanceId: ongoing.instanceId || '',
        data: { endDate, endTime }
      }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '结束失败')
      }
      pageSnapshot.invalidate('sleep')
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      const mins = res.result.durationMinutes || 0
      wx.showToast({ title: `已结束 · ${sleepLog.formatDuration(mins)}`, icon: 'none' })
      return this.fetchRecords(this.data.selectedDate, familyCode)
    }).catch(err => {
      if (this._savingOp === op) this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '结束失败', icon: 'none' })
      if (this.shouldResyncOnError(err.message)) return this.fetchRecords(this.data.selectedDate, familyCode)
    })
  },

  cancelOngoingSleep() {
    const ongoing = this.data.ongoingSleep
    if (this._savingOp || !ongoing) return
    const familyCode = this.data.familyCode
    const generation = this._generation
    wx.showModal({
      title: '取消本次计时',
      content: '确定删除这次进行中的睡眠计时吗？',
      confirmColor: '#D96B52',
      success: modalRes => {
        if (!modalRes.confirm) return
        if (this._savingOp || !this.canRenderMutation(familyCode) || this._generation !== generation) return
        const op = {}
        this._savingOp = op
        this.setData({ saving: true })
        wx.cloud.callFunction({
          name: 'sleepRecord',
          data: { action: 'remove', familyCode, _id: ongoing._id, instanceId: ongoing.instanceId || '' }
        }).then(res => {
          if (this._savingOp === op) this._savingOp = null
          if (!res.result || !res.result.success) {
            throw new Error((res.result && res.result.error) || '取消失败')
          }
          pageSnapshot.invalidate('sleep')
          if (!this.canRenderMutation(familyCode)) return
          this.setData({ saving: false })
          wx.showToast({ title: '已取消', icon: 'none' })
          return this.fetchRecords(this.data.selectedDate, familyCode)
        }).catch(err => {
          if (this._savingOp === op) this._savingOp = null
          console.error(err)
          if (!this.canRenderMutation(familyCode)) return
          this.setData({ saving: false })
          wx.showToast({ title: err.message || '取消失败', icon: 'none' })
          if (this.shouldResyncOnError(err.message)) return this.fetchRecords(this.data.selectedDate, familyCode)
        })
      }
    })
  },

  updateDurationPreview(startDate, startTime, endDate, endTime, editingOngoing, finishOngoing = false) {
    const requireEnd = !editingOngoing || finishOngoing
    if (!requireEnd) {
      this.setData({ previewDurationText: '仅修改入睡时间，保持计时中', previewDurationError: '' })
      return
    }
    const mins = sleepLog.calcDurationMinutes(startDate, startTime, endDate, endTime)
    if (mins === null) {
      this.setData({ previewDurationText: '', previewDurationError: '请填写完整的起止时间' })
      return
    }
    const minReq = editingOngoing ? 0 : 1
    if (mins < minReq) {
      this.setData({ previewDurationText: '', previewDurationError: '醒来时间需晚于入睡时间（跨夜请将醒来日期设为次日）' })
      return
    }
    if (mins > sleepLog.MAX_SLEEP_MINUTES) {
      this.setData({ previewDurationText: '', previewDurationError: '单次睡眠时长不能超过 24 小时' })
      return
    }
    this.setData({ previewDurationText: `预计时长：${sleepLog.formatDuration(mins)}`, previewDurationError: '' })
  },

  defaultWakeForOngoing(ongoing) {
    const today = this.data.today || dateUtil.todayStr()
    const nowTime = dateUtil.nowTimeStr()
    const minsNow = sleepLog.calcDurationMinutes(ongoing.startDate, ongoing.startTime, today, nowTime)
    if (minsNow !== null && minsNow >= 0 && minsNow <= sleepLog.MAX_SLEEP_MINUTES) {
      return { endDate: today, endTime: nowTime }
    }
    const startTs = dateUtil.toBeijingTimestamp(ongoing.startDate, ongoing.startTime)
    if (startTs !== null) {
      const plus1h = new Date(startTs + 60 * 60 * 1000)
      const endDate = dateUtil.formatDate(plus1h)
      if (endDate <= today) return { endDate, endTime: dateUtil.formatTime(plus1h) }
    }
    return { endDate: today, endTime: nowTime }
  },

  openManualForm() {
    const today = this.data.today || dateUtil.todayStr()
    const baseDate = this.data.selectedDate || today
    let startDate = baseDate
    let startTime = '13:00'
    let endDate = baseDate
    let endTime = '14:30'
    if (baseDate === today) {
      const nowTime = dateUtil.nowTimeStr()
      const [hh, mm] = nowTime.split(':').map(Number)
      if (hh === 0) {
        startDate = dateUtil.addDays(baseDate, -1)
        startTime = `23:${String(mm).padStart(2, '0')}`
      } else {
        startTime = `${String(hh - 1).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
      }
      endDate = baseDate
      endTime = nowTime
    }
    this.setData({
      showForm: true,
      editingId: '',
      editingInstanceId: '',
      editingOngoing: false,
      finishOngoing: false,
      formStartDate: startDate,
      formStartTime: startTime,
      formEndDate: endDate,
      formEndTime: endTime,
      formNote: ''
    })
    this.updateDurationPreview(startDate, startTime, endDate, endTime, false, false)
  },

  editOngoingStart() {
    const ongoing = this.data.ongoingSleep
    if (!ongoing) return
    const wake = this.defaultWakeForOngoing(ongoing)
    this.setData({
      showForm: true,
      editingId: ongoing._id,
      editingInstanceId: ongoing.instanceId || '',
      editingOngoing: true,
      finishOngoing: false,
      formStartDate: ongoing.startDate,
      formStartTime: ongoing.startTime,
      formEndDate: wake.endDate,
      formEndTime: wake.endTime,
      formNote: ongoing.note || ''
    })
    this.updateDurationPreview(ongoing.startDate, ongoing.startTime, wake.endDate, wake.endTime, true, false)
  },

  editOngoingFinish() {
    const ongoing = this.data.ongoingSleep
    if (!ongoing) return
    const wake = this.defaultWakeForOngoing(ongoing)
    this.setData({
      showForm: true,
      editingId: ongoing._id,
      editingInstanceId: ongoing.instanceId || '',
      editingOngoing: true,
      finishOngoing: true,
      formStartDate: ongoing.startDate,
      formStartTime: ongoing.startTime,
      formEndDate: wake.endDate,
      formEndTime: wake.endTime,
      formNote: ongoing.note || ''
    })
    this.updateDurationPreview(ongoing.startDate, ongoing.startTime, wake.endDate, wake.endTime, true, true)
  },

  setOngoingEditMode(e) {
    if (!this.data.editingOngoing) return
    const finishOngoing = e.currentTarget.dataset.mode === 'finish'
    this.setData({ finishOngoing })
    this.updateDurationPreview(
      this.data.formStartDate,
      this.data.formStartTime,
      this.data.formEndDate,
      this.data.formEndTime,
      true,
      finishOngoing
    )
  },

  editRecord(e) {
    const id = e.currentTarget.dataset.id
    const target = (this._rawRecords || []).find(item => item._id === id)
    if (!target) return
    this.setData({
      showForm: true,
      editingId: target._id,
      editingInstanceId: target.instanceId || '',
      editingOngoing: !!target.ongoing,
      finishOngoing: false,
      formStartDate: target.startDate,
      formStartTime: target.startTime,
      formEndDate: target.endDate || target.startDate,
      formEndTime: target.endTime || dateUtil.nowTimeStr(),
      formNote: target.note || ''
    })
    this.updateDurationPreview(target.startDate, target.startTime, target.endDate || target.startDate, target.endTime || dateUtil.nowTimeStr(), !!target.ongoing, false)
    if (typeof wx.pageScrollTo === 'function') {
      wx.pageScrollTo({ scrollTop: 0, duration: 250 })
    }
  },

  closeForm() {
    this.setData({ showForm: false, editingId: '', editingInstanceId: '', editingOngoing: false, finishOngoing: false })
  },

  bindFormStartDate(e) {
    const formStartDate = e.detail.value
    this.setData({ formStartDate })
    this.updateDurationPreview(formStartDate, this.data.formStartTime, this.data.formEndDate, this.data.formEndTime, this.data.editingOngoing, this.data.finishOngoing)
  },

  bindFormStartTime(e) {
    const formStartTime = e.detail.value
    this.setData({ formStartTime })
    this.updateDurationPreview(this.data.formStartDate, formStartTime, this.data.formEndDate, this.data.formEndTime, this.data.editingOngoing, this.data.finishOngoing)
  },

  bindFormEndDate(e) {
    const formEndDate = e.detail.value
    this.setData({ formEndDate })
    this.updateDurationPreview(this.data.formStartDate, this.data.formStartTime, formEndDate, this.data.formEndTime, this.data.editingOngoing, this.data.finishOngoing)
  },

  bindFormEndTime(e) {
    const formEndTime = e.detail.value
    this.setData({ formEndTime })
    this.updateDurationPreview(this.data.formStartDate, this.data.formStartTime, this.data.formEndDate, formEndTime, this.data.editingOngoing, this.data.finishOngoing)
  },

  bindFormNote(e) {
    this.setData({ formNote: e.detail.value })
  },

  saveManualRecord() {
    if (this._savingOp) return
    if (this.data.previewDurationError) {
      wx.showToast({ title: this.data.previewDurationError, icon: 'none' })
      return
    }
    const familyCode = this.data.familyCode
    const editingId = this.data.editingId
    const editingInstanceId = this.data.editingInstanceId
    const data = {
      startDate: this.data.formStartDate,
      startTime: this.data.formStartTime,
      note: String(this.data.formNote || '').trim()
    }
    if (!this.data.editingOngoing || this.data.finishOngoing) {
      data.endDate = this.data.formEndDate
      data.endTime = this.data.formEndTime
    }

    const op = {}
    this._savingOp = op
    this.setData({ saving: true })
    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: editingId
        ? { action: 'update', familyCode, _id: editingId, ...(editingInstanceId ? { instanceId: editingInstanceId } : {}), data }
        : { action: 'add', familyCode, data }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '保存失败')
      }
      pageSnapshot.invalidate('sleep')
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false, showForm: false, editingId: '', editingInstanceId: '', editingOngoing: false, finishOngoing: false })
      wx.showToast({ title: editingId ? '已更新' : '已补录', icon: 'success' })
      return this.fetchRecords(this.data.selectedDate, familyCode)
    }).catch(err => {
      if (this._savingOp === op) this._savingOp = null
      console.error(err)
      if (!this.canRenderMutation(familyCode)) return
      this.setData({ saving: false })
      wx.showToast({ title: err.message || '保存失败', icon: 'none' })
      if (this.shouldResyncOnError(err.message)) return this.fetchRecords(this.data.selectedDate, familyCode)
    })
  },

  deleteManualRecord() {
    if (this._savingOp || !this.data.editingId) return
    const targetId = this.data.editingId
    const targetInstanceId = this.data.editingInstanceId
    const familyCode = this.data.familyCode
    const generation = this._generation
    wx.showModal({
      title: '删除睡眠记录',
      content: '确定删除这条睡眠记录吗？',
      confirmColor: '#D96B52',
      success: modalRes => {
        if (!modalRes.confirm) return
        if (this._savingOp || !this.canRenderMutation(familyCode) || this._generation !== generation) return
        const op = {}
        this._savingOp = op
        this.setData({ saving: true })
        wx.cloud.callFunction({
          name: 'sleepRecord',
          data: { action: 'remove', familyCode, _id: targetId, ...(targetInstanceId ? { instanceId: targetInstanceId } : {}) }
        }).then(res => {
          if (this._savingOp === op) this._savingOp = null
          if (!res.result || !res.result.success) {
            throw new Error((res.result && res.result.error) || '删除失败')
          }
          pageSnapshot.invalidate('sleep')
          if (!this.canRenderMutation(familyCode)) return
          this.setData({ saving: false, showForm: false, editingId: '', editingInstanceId: '', editingOngoing: false, finishOngoing: false })
          wx.showToast({ title: '已删除', icon: 'success' })
          return this.fetchRecords(this.data.selectedDate, familyCode)
        }).catch(err => {
          if (this._savingOp === op) this._savingOp = null
          console.error(err)
          if (!this.canRenderMutation(familyCode)) return
          this.setData({ saving: false })
          wx.showToast({ title: err.message || '删除失败', icon: 'none' })
          if (this.shouldResyncOnError(err.message)) return this.fetchRecords(this.data.selectedDate, familyCode)
        })
      }
    })
  }
})
