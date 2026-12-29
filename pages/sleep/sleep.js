const dateUtil = require('../../utils/date.js')
const sleepLog = require('../../utils/sleepLog.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')
const { mergePageModules } = require('../../utils/mergePageModules.js')
const { emptyNightDraft, createNightRatingMethods } = require('./nightRating.js')
const { createNapFormMethods } = require('./napForm.js')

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
    nightBreakdownText: '',
    items: []
  }
}

const nightRatingMethods = createNightRatingMethods({ dateUtil, sleepLog, pageSnapshot })
const napFormMethods = createNapFormMethods({ dateUtil, sleepLog, pageSnapshot })

Page(mergePageModules('sleep', nightRatingMethods, napFormMethods, {
  data: {
    familyCode: '',
    today: '',
    selectedDate: '',
    nightDate: '',
    nightDateShort: '',
    loading: false,
    nightReady: false,
    saving: false,
    ongoingSleep: null,
    timerNote: '',
    halfWakeQuickOptions: sleepLog.HALF_WAKE_QUICK_OPTIONS,
    nightNoteTags: sleepLog.NIGHT_NOTE_TAGS,
    nightDraft: emptyNightDraft(),
    nightWakeDirty: false,
    nightRatingDirty: false,
    nightNote: '',
    nightNoteDirty: false,
    hasNightChanges: false,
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

  onLoad(options) {
    const rawDate = options && typeof options.date === 'string' ? options.date.trim() : ''
    const today = dateUtil.todayStr()
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      const parsed = new Date(`${rawDate}T00:00:00Z`)
      if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === rawDate && rawDate <= today) {
        this._initialDate = rawDate
      }
    }
  },

  onShow() {
    this._active = true
    this._generation = (this._generation || 0) + 1
    const familyCode = wx.getStorageSync('familyCode') || 'FAMILY'
    const today = dateUtil.todayStr()
    const familyChanged = Boolean(this.data.familyCode && this.data.familyCode !== familyCode)
    const wasViewingToday = !this.data.selectedDate || this.data.selectedDate === this.data.today
    const initialDate = this._initialDate || ''
    this._initialDate = ''
    const selectedDate = initialDate
      ? initialDate
      : (familyChanged ? today : (wasViewingToday ? today : this.data.selectedDate))
    const dateChanged = Boolean(this.data.selectedDate && this.data.selectedDate !== selectedDate)

    if (familyChanged) {
      this._rawRecords = []
      this._savingOp = null
      this._pendingManualMutation = null
      this.setData({
        ongoingSleep: null,
        summary: emptySummary(),
        showForm: false,
        editingId: '',
        editingInstanceId: '',
        editingOngoing: false,
        finishOngoing: false,
        timerNote: '',
        nightDraft: emptyNightDraft(),
        nightWakeDirty: false,
        nightRatingDirty: false,
        nightNote: '',
        nightNoteDirty: false,
        hasNightChanges: false
      })
    } else if (dateChanged) {
      this.setData({
        nightDraft: emptyNightDraft(),
        nightWakeDirty: false,
        nightRatingDirty: false,
        nightNote: '',
        nightNoteDirty: false,
        hasNightChanges: false
      })
    }

    const pendingManual = this._pendingManualMutation
    if (pendingManual && pendingManual.familyCode === familyCode) {
      this._pendingManualMutation = null
      this.setData({
        showForm: false,
        editingId: '',
        editingInstanceId: '',
        editingOngoing: false,
        finishOngoing: false
      })
      if (pendingManual.toastTitle) wx.showToast({ title: pendingManual.toastTitle, icon: 'success' })
    }

    const nightDate = dateUtil.addDays(selectedDate, -1)
    this.setData({
      familyCode,
      today,
      selectedDate,
      nightDate,
      nightDateShort: nightDate ? nightDate.slice(5) : '',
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

  showSnapshot(familyCode, date) {
    const cached = pageSnapshot.read('sleep', this.snapshotKey(familyCode, date))
    if (Array.isArray(cached)) {
      this.applyRecords(cached, date, false)
      return
    }
    const summary = sleepLog.summarizeSleepForDate(this._rawRecords || [], date)
    this.setData({ summary })
    this.syncNightDraft(summary)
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
    this.syncNightDraft(summary)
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
    const nightDate = dateUtil.addDays(nextDate, -1)
    this.setData({
      selectedDate: nextDate,
      nightDate,
      nightDateShort: nightDate ? nightDate.slice(5) : '',
      nightReady: false,
      nightDraft: emptyNightDraft(),
      nightWakeDirty: false,
      nightRatingDirty: false,
      nightNote: '',
      nightNoteDirty: false,
      hasNightChanges: false
    })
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

  goSleepCalendar() {
    if (typeof getApp === 'function') {
      const app = getApp()
      if (app && app.globalData) {
        app.globalData.statsInitialSection = 'sleep'
        const targetMonth = (this.data.nightDate || this.data.selectedDate || '').slice(0, 7)
        if (targetMonth) app.globalData.statsInitialSleepMonth = targetMonth
      }
    }
    wx.switchTab({ url: '/pages/stats/stats' })
  }
}))
