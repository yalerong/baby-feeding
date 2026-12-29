// 睡眠页「白天小睡一键计时 & 手动补录/编辑表单」子模块（无模块级可变状态，由 sleep.js 注入依赖）

function createNapFormMethods({ dateUtil, sleepLog, pageSnapshot }) {
  return {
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
  }
}

module.exports = { createNapFormMethods }
