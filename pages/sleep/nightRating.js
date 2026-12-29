// 睡眠页「昨晚夜间评级 & 前后半夜夜醒详情」子模块（无模块级可变状态，由 sleep.js 注入依赖）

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

function createNightRatingMethods({ dateUtil, sleepLog, pageSnapshot }) {
  return {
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
    }
  }
}

module.exports = { emptyNightDraft, createNightRatingMethods }
