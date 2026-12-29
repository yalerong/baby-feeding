// 首页「昨日记录审查 + 昨晚睡眠评级」子模块（无模块级可变状态，由 index.js 注入依赖）

function emptyDailyReview() {
  return {
    visible: false,
    date: '',
    feedingCount: 0,
    totalMilk: 0,
    closePairCount: 0,
    wakeCount: null,
    firstHalfWakeCount: null,
    secondHalfWakeCount: null,
    halfWakeCompactText: '',
    rating: '',
    ratingLabel: '',
    ratingManual: false
  }
}

function createReviewMethods({ dateUtil, feedingAudit, pageSnapshot, dailyReviewError, sleepLog }) {
  // 昨晚的评级按醒来当天保存，与当前正在查看的喂养日期无关。
  async function readReviewNight(familyCode, today) {
    const { result } = await wx.cloud.callFunction({
      name: 'sleepRecord',
      data: { action: 'list', familyCode, startDate: today, endDateExclusive: dateUtil.addDays(today, 1) }
    })
    if (!result || !result.success || !Array.isArray(result.data)) throw new Error('读取睡眠评级失败')
    return sleepLog.getNightRatingForDate(result.data, today)
  }

  return {
    viewReviewDay() {
      const reviewDate = this.data.dailyReview && this.data.dailyReview.date
      if (!reviewDate) return
      this.switchToDate(reviewDate)
    },

    refreshDailyReview() {
      if (this._homeActive === false) return
      const generation = this._homeGeneration
      const familyCode = this.data.familyCode
      const current = () => this._homeActive !== false && generation === this._homeGeneration && familyCode === this.data.familyCode
      const reviewDate = feedingAudit.getPreviousDayReviewDate(this.data.todayDate)
      if (!reviewDate) {
        this.setData({ dailyReview: emptyDailyReview() })
        return
      }
      if (this._dailyReviewRequestDate === reviewDate) return
      this._dailyReviewRequestDate = reviewDate

      wx.cloud.callFunction({
        name: 'dailyReview',
        data: { action: 'get', familyCode: this.data.familyCode, date: reviewDate }
      }).then(res => {
        if (!current()) return null
        if (feedingAudit.getPreviousDayReviewDate(this.data.todayDate) !== reviewDate) return null
        if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'dailyReview failed')
        if (res.result.confirmed) {
          this.setData({ dailyReview: emptyDailyReview() })
          return null
        }
        return wx.cloud.callFunction({
          name: 'getRecords',
          data: { familyCode: this.data.familyCode, date: reviewDate }
        })
      }).then(res => {
        if (!current() || !res || feedingAudit.getPreviousDayReviewDate(this.data.todayDate) !== reviewDate) return
        if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'getRecords failed')
        this.showDailyReview(reviewDate, res.result.data || [])
      }).catch(err => {
        if (!current()) return
        this._dailyReviewRequestDate = ''
        console.error(err)
      })
    },

    showDailyReview(date, records) {
      const review = feedingAudit.buildDailyReview(records)
      const previous = this.data.dailyReview
      const draft = previous.date === date && !previous.saved ? previous : {}
      const draftMetrics = sleepLog.extractNightWakeMetrics(draft)
      const draftAuto = draftMetrics.wakeCount !== null
        ? sleepLog.ratingFromWakeCount(draftMetrics.wakeCount, draftMetrics.firstHalfWakeCount, draftMetrics.secondHalfWakeCount)
        : ''
      const draftManual = Boolean(draft.ratingManual && draftAuto && draft.rating && draft.rating !== draftAuto)
      const draftRating = draftManual ? draft.rating : (draftAuto || draft.rating || '')
      const draftMeta = sleepLog.getNightRatingMeta(draftRating)
      this.setData({
        dailyReview: {
          visible: true,
          date,
          feedingCount: review.feedingCount,
          totalMilk: review.totalMilk,
          closePairCount: review.closePairs.length,
          wakeCount: draftMetrics.wakeCount,
          firstHalfWakeCount: draftMetrics.firstHalfWakeCount,
          secondHalfWakeCount: draftMetrics.secondHalfWakeCount,
          halfWakeCompactText: sleepLog.formatHalfWakeCompact(draftMetrics.firstHalfWakeCount, draftMetrics.secondHalfWakeCount),
          rating: draftRating,
          ratingLabel: draftMeta ? draftMeta.label : '',
          ratingManual: draftManual,
          note: draft.note || '',
          saved: false
        }
      })
      return this.loadReviewSleep()
    },

    reviewGuard() {
      const { familyCode, todayDate, dailyReview } = this.data
      const generation = this._homeGeneration
      return () => this._homeActive !== false && this._homeGeneration === generation &&
        this.data.familyCode === familyCode && this.data.todayDate === todayDate &&
        this.data.dailyReview.visible && this.data.dailyReview.date === dailyReview.date
    },

    async loadReviewSleep() {
      const { familyCode, todayDate, dailyReview: review } = this.data
      if (!review.visible || review.loading || review.saving) return
      const current = this.reviewGuard()
      this.setData({ dailyReview: { ...review, loading: true, loadFailed: false } })
      try {
        const night = await readReviewNight(familyCode, todayDate)
        if (!current()) return
        const latest = this.data.dailyReview
        this.setData({
          dailyReview: {
            ...latest,
            loading: false,
            loadFailed: false,
            saved: !!night,
            wakeCount: night ? night.wakeCount : latest.wakeCount,
            firstHalfWakeCount: night ? night.firstHalfWakeCount : latest.firstHalfWakeCount,
            secondHalfWakeCount: night ? night.secondHalfWakeCount : latest.secondHalfWakeCount,
            halfWakeCompactText: night ? (night.halfWakeCompactText || '') : (latest.halfWakeCompactText || ''),
            rating: night ? night.rating : latest.rating,
            ratingLabel: night ? night.ratingLabel : (latest.ratingLabel || ''),
            ratingManual: night ? Boolean(night.ratingManual) : Boolean(latest.ratingManual),
            note: night ? night.note || '' : latest.note
          }
        })
      } catch (err) {
        if (current()) this.setData({ dailyReview: { ...this.data.dailyReview, loading: false, loadFailed: true } })
      }
    },

    applyReviewHalfWakes(firstHalfWakeCount, secondHalfWakeCount) {
      const review = this.data.dailyReview
      const halves = sleepLog.normalizeHalfWakeCounts(firstHalfWakeCount, secondHalfWakeCount)
      if (!halves.valid || !halves.hasBreakdown) return
      const rating = sleepLog.ratingFromWakeCount(halves.total, halves.first, halves.second)
      const meta = sleepLog.getNightRatingMeta(rating)
      this.setData({
        dailyReview: {
          ...review,
          firstHalfWakeCount: halves.first,
          secondHalfWakeCount: halves.second,
          wakeCount: halves.total,
          halfWakeCompactText: sleepLog.formatHalfWakeCompact(halves.first, halves.second),
          rating,
          ratingLabel: meta ? meta.label : '',
          ratingManual: false
        }
      })
    },

    selectReviewWholeNight() {
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving) return
      this.applyReviewHalfWakes(0, 0)
    },

    selectReviewHalfWake(e) {
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving) return
      const half = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.half
      const count = sleepLog.normalizeWakeCount(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.count)
      if ((half !== 'first' && half !== 'second') || count === null) return
      const curFirst = sleepLog.normalizeWakeCount(review.firstHalfWakeCount)
      const curSecond = sleepLog.normalizeWakeCount(review.secondHalfWakeCount)
      if (half === 'first') {
        const other = curSecond !== null ? curSecond : 0
        this.applyReviewHalfWakes(Math.min(count, sleepLog.MAX_NIGHT_WAKE_COUNT - other), other)
      } else {
        const other = curFirst !== null ? curFirst : 0
        this.applyReviewHalfWakes(other, Math.min(count, sleepLog.MAX_NIGHT_WAKE_COUNT - other))
      }
    },

    stepReviewHalfWake(e) {
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving) return
      const half = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.half
      const delta = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.delta) || 0
      if ((half !== 'first' && half !== 'second') || !delta) return
      const curFirst = sleepLog.normalizeWakeCount(review.firstHalfWakeCount)
      const curSecond = sleepLog.normalizeWakeCount(review.secondHalfWakeCount)
      if (half === 'first') {
        if (delta < 0 && (curFirst === null || curFirst <= 0)) return
        const other = curSecond !== null ? curSecond : 0
        const base = curFirst !== null ? curFirst : (delta > 0 ? 4 : 0)
        if (delta > 0 && base + other >= sleepLog.MAX_NIGHT_WAKE_COUNT) return
        const next = Math.max(0, Math.min(sleepLog.MAX_NIGHT_WAKE_COUNT - other, base + delta))
        this.applyReviewHalfWakes(next, other)
      } else {
        if (delta < 0 && (curSecond === null || curSecond <= 0)) return
        const other = curFirst !== null ? curFirst : 0
        const base = curSecond !== null ? curSecond : (delta > 0 ? 4 : 0)
        if (delta > 0 && base + other >= sleepLog.MAX_NIGHT_WAKE_COUNT) return
        const next = Math.max(0, Math.min(sleepLog.MAX_NIGHT_WAKE_COUNT - other, base + delta))
        this.applyReviewHalfWakes(other, next)
      }
    },

    cycleReviewRating() {
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving || !review.rating) return
      const nextRating = sleepLog.nextNightRating(review.rating)
      const meta = sleepLog.getNightRatingMeta(nextRating)
      const autoRating = review.wakeCount !== null && review.wakeCount !== undefined
        ? sleepLog.ratingFromWakeCount(review.wakeCount, review.firstHalfWakeCount, review.secondHalfWakeCount)
        : ''
      this.setData({
        dailyReview: {
          ...review,
          rating: nextRating,
          ratingLabel: meta ? meta.label : '',
          ratingManual: Boolean(autoRating && nextRating !== autoRating)
        }
      })
    },

    toggleReviewNoteTag(e) {
      const review = this.data.dailyReview
      const tag = e.currentTarget.dataset.tag
      if (review.saved || review.loading || review.saving || !tag) return
      this.setData({
        dailyReview: {
          ...review,
          note: sleepLog.toggleNoteTag(review.note, tag)
        }
      })
    },

    bindReviewNote(e) {
      const review = this.data.dailyReview
      if (!review.saved && !review.loading && !review.saving) this.setData({ dailyReview: { ...review, note: e.detail.value } })
    },

    confirmDailyReview() {
      const { todayDate, dailyReview: review } = this.data
      if (!review.visible || review.loading || review.saving) return
      if (todayDate !== dateUtil.todayStr()) return this.onShow()
      if (!review.rating || review.loadFailed) {
        return this.promptReviewSkip(review.loadFailed ? '未能读取昨晚睡眠' : '还没记录昨晚睡眠')
      }
      return this.saveDailyReview(false)
    },

    promptReviewSkip(title) {
      const current = this.reviewGuard()
      wx.showModal({
        title,
        content: '可以返回填写，或仅核对奶量，稍后在「睡眠小睡」里补记。',
        cancelText: '返回',
        confirmText: '仅核对',
        success: res => {
          if (res.confirm && current()) this.saveDailyReview(true)
        }
      })
    },

    async saveDailyReview(skipSleep) {
      const { familyCode, todayDate, dailyReview: review } = this.data
      if (!review.visible || review.saving || review.loading || todayDate !== dateUtil.todayStr()) return
      const current = this.reviewGuard()
      let savingSleep = !skipSleep && !review.saved
      this.setData({ dailyReview: { ...review, saving: true } })
      try {
        if (savingSleep) {
          const note = review.note.trim()
          const halves = sleepLog.normalizeHalfWakeCounts(review.firstHalfWakeCount, review.secondHalfWakeCount)
          const wakeCount = halves.valid && halves.hasBreakdown
            ? halves.total
            : sleepLog.normalizeWakeCount(review.wakeCount)
          const autoRating = wakeCount !== null
            ? sleepLog.ratingFromWakeCount(
              wakeCount,
              halves.valid && halves.hasBreakdown ? halves.first : null,
              halves.valid && halves.hasBreakdown ? halves.second : null
            )
            : ''
          const ratingManual = Boolean(review.ratingManual && autoRating && review.rating && review.rating !== autoRating)
          const payload = {
            date: todayDate,
            rating: ratingManual ? review.rating : (autoRating || review.rating),
            ...(wakeCount !== null ? { wakeCount } : {}),
            ...(halves.valid && halves.hasBreakdown ? {
              firstHalfWakeCount: halves.first,
              secondHalfWakeCount: halves.second
            } : {}),
            ...(ratingManual ? { ratingManual: true } : {}),
            note
          }
          const { result } = await wx.cloud.callFunction({
            name: 'sleepRecord',
            data: { action: 'createNightRating', familyCode, data: payload }
          })
          const existing = result && result.existing
          if (!result || (!result.success && !existing)) throw new Error('保存睡眠评级失败')
          pageSnapshot.invalidate('sleep')
          if (!current()) return
          if (existing) {
            const existingRating = sleepLog.getEffectiveNightRating(existing) || existing.rating || ''
            const existingMeta = sleepLog.getNightRatingMeta(existingRating)
            const existingMetrics = sleepLog.extractNightWakeMetrics(existing)
            const existingAuto = existingMetrics.wakeCount !== null
              ? sleepLog.ratingFromWakeCount(existingMetrics.wakeCount, existingMetrics.firstHalfWakeCount, existingMetrics.secondHalfWakeCount)
              : ''
            this.setData({
              dailyReview: {
                ...review,
                saving: false,
                saved: true,
                wakeCount: existingMetrics.wakeCount,
                firstHalfWakeCount: existingMetrics.firstHalfWakeCount,
                secondHalfWakeCount: existingMetrics.secondHalfWakeCount,
                halfWakeCompactText: sleepLog.formatHalfWakeCompact(existingMetrics.firstHalfWakeCount, existingMetrics.secondHalfWakeCount),
                rating: existingRating,
                ratingLabel: existingMeta ? existingMeta.label : '',
                ratingManual: Boolean(existing.ratingManual && existingAuto && existingRating !== existingAuto),
                note: existing.note || ''
              }
            })
            wx.showToast({ title: '已有夜间记录，请核对', icon: 'none' })
            return
          }
          this.setData({ dailyReview: { ...review, saving: true, saved: true, note } })
          savingSleep = false
        }
        const res = await wx.cloud.callFunction({
          name: 'dailyReview',
          data: { action: 'confirm', familyCode, date: review.date }
        })
        if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'confirm failed')
        if (current()) this.setData({ dailyReview: emptyDailyReview() })
      } catch (err) {
        if (!current()) return
        this.setData({ dailyReview: { ...this.data.dailyReview, saving: false } })
        if (savingSleep) return this.promptReviewSkip('睡眠未保存，可返回重试')
        wx.showToast({ title: dailyReviewError.formatDailyReviewError(err), icon: 'none' })
      }
    }
  }
}

module.exports = {
  emptyDailyReview,
  createReviewMethods
}
