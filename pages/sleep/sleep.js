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
    nightBreakdownText: '',
    items: []
  }
}

function emptyNightDraft() {
  return {
    firstHalfWakeCount: null,
    secondHalfWakeCount: null,
    wakeCount: null,
    halfWakeCompactText: '',
    rating: '',
    ratingLabel: '',
    ratingManual: false,
    hasHalfBreakdown: false
  }
}

function draftFromNightRating(night) {
  if (!night || !night.rating) return emptyNightDraft()
  return {
    firstHalfWakeCount: night.firstHalfWakeCount !== undefined ? night.firstHalfWakeCount : null,
    secondHalfWakeCount: night.secondHalfWakeCount !== undefined ? night.secondHalfWakeCount : null,
    wakeCount: night.wakeCount !== undefined ? night.wakeCount : null,
    halfWakeCompactText: night.halfWakeCompactText || '',
    rating: night.rating || '',
    ratingLabel: night.ratingLabel || '',
    ratingManual: Boolean(night.ratingManual),
    hasHalfBreakdown: Boolean(night.hasHalfBreakdown)
  }
}

function isSameNightDraft(a, b) {
  return Boolean(a && b) &&
    a.firstHalfWakeCount === b.firstHalfWakeCount &&
    a.secondHalfWakeCount === b.secondHalfWakeCount &&
    a.wakeCount === b.wakeCount &&
    a.rating === b.rating &&
    Boolean(a.ratingManual) === Boolean(b.ratingManual)
}

function computeNightFlags(draft, note, savedNight) {
  const saved = draftFromNightRating(savedNight)
  const savedNote = (savedNight && savedNight.note) || ''
  const wakeDirty = draft.firstHalfWakeCount !== saved.firstHalfWakeCount ||
    draft.secondHalfWakeCount !== saved.secondHalfWakeCount ||
    draft.wakeCount !== saved.wakeCount
  const ratingDirty = !wakeDirty && (draft.rating !== saved.rating || Boolean(draft.ratingManual) !== saved.ratingManual)
  const noteDirty = String(note || '').trim() !== String(savedNote || '').trim()
  const hasChanges = Boolean(draft.rating) && (wakeDirty || ratingDirty || noteDirty)
  return {
    nightWakeDirty: wakeDirty,
    nightRatingDirty: ratingDirty,
    nightNoteDirty: noteDirty,
    hasNightChanges: hasChanges
  }
}

Page({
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

  syncNightDraft(summary, force = false) {
    const savedNight = (summary && summary.nightRating) || null
    const savedNote = (savedNight && savedNight.note) || ''
    const keepDraft = !force && (this.data.nightWakeDirty || this.data.nightRatingDirty)
    const keepNote = !force && this.data.nightNoteDirty
    const nextDraft = keepDraft ? this.data.nightDraft : draftFromNightRating(savedNight)
    const nextNote = keepNote ? this.data.nightNote : savedNote
    const flags = computeNightFlags(nextDraft, nextNote, savedNight)
    this.setData({
      nightDraft: nextDraft,
      nightNote: nextNote,
      ...flags
    })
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
  },

  bindNightNoteInput(e) {
    const value = e.detail.value
    const flags = computeNightFlags(this.data.nightDraft, value, this.data.summary.nightRating)
    this.setData({
      nightNote: value,
      ...flags
    })
  },

  toggleNightNoteTag(e) {
    if (!this.data.nightReady || this.data.saving) return
    const tag = e.currentTarget.dataset.tag
    if (!tag) return
    const nextNote = sleepLog.toggleNoteTag(this.data.nightNote, tag)
    const flags = computeNightFlags(this.data.nightDraft, nextNote, this.data.summary.nightRating)
    this.setData({
      nightNote: nextNote,
      ...flags
    })
  },

  applyHalfWakeDraft(firstHalfWakeCount, secondHalfWakeCount) {
    const halves = sleepLog.normalizeHalfWakeCounts(firstHalfWakeCount, secondHalfWakeCount)
    if (!halves.valid || !halves.hasBreakdown) return
    const rating = sleepLog.ratingFromWakeCount(halves.total, halves.first, halves.second)
    const meta = sleepLog.getNightRatingMeta(rating)
    const nextDraft = {
      firstHalfWakeCount: halves.first,
      secondHalfWakeCount: halves.second,
      wakeCount: halves.total,
      halfWakeCompactText: sleepLog.formatHalfWakeCompact(halves.first, halves.second),
      rating,
      ratingLabel: meta ? meta.label : '',
      ratingManual: false,
      hasHalfBreakdown: true
    }
    const flags = computeNightFlags(nextDraft, this.data.nightNote, this.data.summary.nightRating)
    this.setData({
      nightDraft: nextDraft,
      ...flags
    })
  },

  selectWholeNightSleep() {
    if (!this.data.nightReady || this.data.saving || this._savingOp) return
    this.applyHalfWakeDraft(0, 0)
  },

  selectHalfWakeCount(e) {
    if (!this.data.nightReady || this.data.saving || this._savingOp) return
    const half = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.half
    const count = sleepLog.normalizeWakeCount(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.count)
    if ((half !== 'first' && half !== 'second') || count === null) return
    const draft = this.data.nightDraft || emptyNightDraft()
    const curFirst = sleepLog.normalizeWakeCount(draft.firstHalfWakeCount)
    const curSecond = sleepLog.normalizeWakeCount(draft.secondHalfWakeCount)
    if (half === 'first') {
      const other = curSecond !== null ? curSecond : 0
      this.applyHalfWakeDraft(Math.min(count, sleepLog.MAX_NIGHT_WAKE_COUNT - other), other)
    } else {
      const other = curFirst !== null ? curFirst : 0
      this.applyHalfWakeDraft(other, Math.min(count, sleepLog.MAX_NIGHT_WAKE_COUNT - other))
    }
  },

  stepHalfWakeCount(e) {
    if (!this.data.nightReady || this.data.saving || this._savingOp) return
    const half = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.half
    const delta = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.delta) || 0
    if ((half !== 'first' && half !== 'second') || !delta) return
    const draft = this.data.nightDraft || emptyNightDraft()
    const curFirst = sleepLog.normalizeWakeCount(draft.firstHalfWakeCount)
    const curSecond = sleepLog.normalizeWakeCount(draft.secondHalfWakeCount)
    if (half === 'first') {
      if (delta < 0 && (curFirst === null || curFirst <= 0)) return
      const other = curSecond !== null ? curSecond : 0
      const base = curFirst !== null ? curFirst : 0
      if (delta > 0 && base + other >= sleepLog.MAX_NIGHT_WAKE_COUNT) return
      const next = Math.max(0, Math.min(sleepLog.MAX_NIGHT_WAKE_COUNT - other, base + delta))
      this.applyHalfWakeDraft(next, other)
    } else {
      if (delta < 0 && (curSecond === null || curSecond <= 0)) return
      const other = curFirst !== null ? curFirst : 0
      const base = curSecond !== null ? curSecond : 0
      if (delta > 0 && base + other >= sleepLog.MAX_NIGHT_WAKE_COUNT) return
      const next = Math.max(0, Math.min(sleepLog.MAX_NIGHT_WAKE_COUNT - other, base + delta))
      this.applyHalfWakeDraft(other, next)
    }
  },

  cycleNightRating() {
    if (this._savingOp || !this.data.nightReady || this.data.saving) return
    const draft = this.data.nightDraft || emptyNightDraft()
    if (!draft.rating) return
    const nextRating = sleepLog.nextNightRating(draft.rating)
    const meta = sleepLog.getNightRatingMeta(nextRating)
    if (!meta) return
    const autoRating = draft.wakeCount !== null && draft.wakeCount !== undefined
      ? sleepLog.ratingFromWakeCount(draft.wakeCount, draft.firstHalfWakeCount, draft.secondHalfWakeCount)
      : ''
    const nextDraft = {
      ...draft,
      rating: nextRating,
      ratingLabel: meta.label,
      ratingManual: Boolean(autoRating && nextRating !== autoRating)
    }
    const flags = computeNightFlags(nextDraft, this.data.nightNote, this.data.summary.nightRating)
    this.setData({
      nightDraft: nextDraft,
      ...flags
    })
  },

  saveNightRecord() {
    if (this._savingOp || !this.data.nightReady) return
    const current = this.data.summary.nightRating
    const draft = this.data.nightDraft || emptyNightDraft()
    const note = String(this.data.nightNote || '').trim()
    const flags = computeNightFlags(draft, note, current)
    if (!draft.rating) {
      wx.showToast({ title: '请先选择前半夜/后半夜夜醒次数', icon: 'none' })
      return
    }
    if (!flags.hasNightChanges) return

    const noteOnly = Boolean(current && !flags.nightWakeDirty && !flags.nightRatingDirty && flags.nightNoteDirty)
    const halves = sleepLog.normalizeHalfWakeCounts(draft.firstHalfWakeCount, draft.secondHalfWakeCount)
    const normalizedWake = halves.valid && halves.hasBreakdown
      ? halves.total
      : sleepLog.normalizeWakeCount(draft.wakeCount)
    const autoRating = normalizedWake !== null
      ? sleepLog.ratingFromWakeCount(
        normalizedWake,
        halves.valid && halves.hasBreakdown ? halves.first : null,
        halves.valid && halves.hasBreakdown ? halves.second : null
      )
      : ''
    const ratingManual = Boolean(draft.ratingManual && autoRating && draft.rating !== autoRating)
    const targetRating = noteOnly
      ? current.rating
      : (ratingManual ? draft.rating : (autoRating || draft.rating))
    const meta = sleepLog.getNightRatingMeta(targetRating)
    if (!meta) return

    const familyCode = this.data.familyCode
    const targetDate = this.data.selectedDate || this.data.today || dateUtil.todayStr()
    const sentDraft = { ...draft }
    const sentNote = note
    const op = {}
    this._savingOp = op
    this.setData({ saving: true })

    const payload = noteOnly
      ? { date: targetDate, rating: targetRating, note, noteOnly: true }
      : {
          date: targetDate,
          rating: targetRating,
          ...(normalizedWake !== null ? { wakeCount: normalizedWake } : {}),
          ...(halves.valid && halves.hasBreakdown ? {
            firstHalfWakeCount: halves.first,
            secondHalfWakeCount: halves.second
          } : {}),
          ...(ratingManual ? { ratingManual: true } : {}),
          ...((flags.nightNoteDirty || !current) ? { note } : {})
        }

    return wx.cloud.callFunction({
      name: 'sleepRecord',
      data: {
        action: current ? 'setNightRating' : 'createNightRating',
        familyCode,
        data: payload
      }
    }).then(res => {
      if (this._savingOp === op) this._savingOp = null
      if (res.result && res.result.existing) {
        pageSnapshot.invalidate('sleep')
        if (!this.canRenderMutation(familyCode)) return
        this.setData({
          saving: false,
          nightWakeDirty: false,
          nightRatingDirty: false,
          nightNoteDirty: false,
          hasNightChanges: false
        })
        wx.showToast({ title: '已有夜间记录，请核对', icon: 'none' })
        return this.fetchRecords(this.data.selectedDate, familyCode)
      }
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '保存失败')
      }
      pageSnapshot.invalidate('sleep')
      if (!this.canRenderMutation(familyCode)) return
      const returned = res.result.data || null
      const returnedMetrics = returned
        ? sleepLog.extractNightWakeMetrics(returned)
        : {
            wakeCount: normalizedWake,
            firstHalfWakeCount: halves.valid && halves.hasBreakdown ? halves.first : null,
            secondHalfWakeCount: halves.valid && halves.hasBreakdown ? halves.second : null,
            hasHalfBreakdown: Boolean(halves.valid && halves.hasBreakdown)
          }
      const finalRating = (returned && sleepLog.getEffectiveNightRating(returned)) || targetRating
      const finalAuto = returnedMetrics.wakeCount !== null
        ? sleepLog.ratingFromWakeCount(returnedMetrics.wakeCount, returnedMetrics.firstHalfWakeCount, returnedMetrics.secondHalfWakeCount)
        : ''
      const finalManual = returned && returned.ratingManual !== undefined
        ? Boolean(returned.ratingManual && finalAuto && finalRating !== finalAuto)
        : ratingManual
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
        rating: finalRating,
        ratingManual: finalManual,
        wakeCount: returnedMetrics.wakeCount,
        firstHalfWakeCount: returnedMetrics.firstHalfWakeCount,
        secondHalfWakeCount: returnedMetrics.secondHalfWakeCount,
        note: returned ? returned.note || '' : note
      }
      this._rawRecords = (this._rawRecords || [])
        .filter(r => !(sleepLog.isNightRatingRecord(r) && r.startDate === targetDate))
        .concat([savedDoc])
      const nextSummary = sleepLog.summarizeSleepForDate(this._rawRecords, this.data.selectedDate)
      const patch = { saving: false, summary: nextSummary }
      if (this.data.selectedDate === targetDate) {
        const draftChangedMidSave = !isSameNightDraft(this.data.nightDraft, sentDraft)
        const noteChangedMidSave = String(this.data.nightNote || '').trim() !== sentNote
        const finalDraft = draftChangedMidSave ? this.data.nightDraft : draftFromNightRating(nextSummary.nightRating)
        const finalNote = noteChangedMidSave ? this.data.nightNote : ((nextSummary.nightRating && nextSummary.nightRating.note) || '')
        Object.assign(patch, {
          nightDraft: finalDraft,
          nightNote: finalNote,
          ...computeNightFlags(finalDraft, finalNote, nextSummary.nightRating)
        })
      }
      this.setData(patch)
      const finalMeta = sleepLog.getNightRatingMeta(finalRating) || meta
      const halfText = returnedMetrics.hasHalfBreakdown
        ? `(${sleepLog.formatHalfWakeCompact(returnedMetrics.firstHalfWakeCount, returnedMetrics.secondHalfWakeCount)})`
        : ''
      const toastTitle = noteOnly
        ? '已保存备注'
        : (returnedMetrics.wakeCount !== null
          ? `夜醒${returnedMetrics.wakeCount}次${halfText} · ${finalMeta.label}`
          : `已调整为 ${finalMeta.label}`)
      wx.showToast({ title: toastTitle, icon: 'success' })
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
        ...(this.data.selectedDate === targetDate ? {
          nightDraft: emptyNightDraft(),
          nightWakeDirty: false,
          nightRatingDirty: false,
          nightNote: '',
          nightNoteDirty: false,
          hasNightChanges: false
        } : {})
      })
      wx.showToast({ title: '已清除昨晚记录', icon: 'none' })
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
      const toastTitle = editingId ? '已更新' : '已补录'
      if (!this.canRenderMutation(familyCode)) {
        if (!this._unloaded && this.data.familyCode === familyCode) {
          this._pendingManualMutation = { familyCode, toastTitle }
        }
        return
      }
      this.setData({ saving: false, showForm: false, editingId: '', editingInstanceId: '', editingOngoing: false, finishOngoing: false })
      wx.showToast({ title: toastTitle, icon: 'success' })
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
          if (!this.canRenderMutation(familyCode)) {
            if (!this._unloaded && this.data.familyCode === familyCode) {
              this._pendingManualMutation = { familyCode, toastTitle: '已删除' }
            }
            return
          }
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
