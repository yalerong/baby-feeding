// 录入页「辅食试吃自动打卡、回退与来源移交」子模块（无模块级可变状态，由 add.js 注入依赖）

function createTrialSyncMethods({ dateUtil, menuData, solidFood, foodUnlock }) {
  return {
    // 保存/修改/删除辅食记录后同步试吃打卡：先回退旧记录当天的自动打卡，再给新记录打卡。
    // 只处理不晚于今天的记录；早于最近一次试吃日期的补录由 getAutoTrialTarget 拒绝。
    syncSolidFoodTrial({ before, after, recordId, silent }) {
      const familyCode = (after && after.familyCode) || (before && before.familyCode) || wx.getStorageSync('familyCode')
      const today = dateUtil.todayStr()
      const beforeSolid = !!(before && before.solidFood && before.date && before.date <= today)
      const afterSolid = !!(after && after.solidFood && after.date && after.date <= today)
      if (!familyCode || (!beforeSolid && !afterSolid)) return Promise.resolve({ status: 'noop', message: '' })
      return wx.cloud.callFunction({ name: 'foodTrial', data: { action: 'list', familyCode } }).then(res => {
        if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'foodTrial list failed')
        const trials = res.result.data || []
        const trialMode = foodUnlock.normalizeMode(res.result.settings && res.result.settings.trialMode)
        const extraFoods = menuData.filterExtraFoods(trials.map(trial => trial.foodName))
        const afterFoods = afterSolid
          ? solidFood.getCanonicalFoods({ dishId: after.solidFoodDishId, name: after.solidFoodDishName, foods: after.solidFoodFoods, extraFoods })
          : []
        let chain = Promise.resolve(trials)
        let syncFailure = ''
        let revertedFoods = []
        if (beforeSolid) {
          const beforeFoods = solidFood.getCanonicalFoods({ dishId: before.solidFoodDishId, name: before.solidFoodDishName, foods: before.solidFoodFoods, extraFoods })
          chain = this.loadOtherSolidFoods(before.date, recordId, extraFoods, familyCode).then(otherSources => {
            const otherFoods = Object.keys(otherSources)
            const sameDayAfter = afterSolid && after.date === before.date
            const covered = otherFoods.concat(sameDayAfter ? afterFoods : [])
            const revert = foodUnlock.getTrialRevertFoods({ foods: beforeFoods, otherFoods: covered, trials, date: before.date, recordId })
            // 本记录打的卡、但同一天别的记录还吃着：把来源移交过去（改成同一天同食材时来源仍是本记录，不用动）
            const transfer = foodUnlock.getTrialRevertFoods({ foods: beforeFoods, otherFoods: sameDayAfter ? afterFoods : [], trials, date: before.date, recordId, lastDayOnly: false })
              .filter(food => otherSources[food])
            const calls = revert.map(food => ({ action: 'undoLog', familyCode, foodName: food, date: before.date }))
              .concat(transfer.map(food => ({ action: 'transferLogSource', familyCode, foodName: food, date: before.date, recordId: otherSources[food] })))
            if (calls.length === 0) return trials
            return calls.reduce((prev, data) => prev.then(() => wx.cloud.callFunction({ name: 'foodTrial', data }).then(res => {
              if (!res.result || !res.result.success) throw new Error(`${data.foodName}：${(res.result && res.result.error) || '试吃状态更新失败'}`)
            })), Promise.resolve())
              .then(() => wx.cloud.callFunction({ name: 'foodTrial', data: { action: 'list', familyCode } }))
              .then(listRes => {
                if (!listRes.result || !listRes.result.success) throw new Error('foodTrial list failed')
                revertedFoods = revert
                if (revert.length && !silent) wx.showToast({ title: `已回退 ${revert.join('、')} 当天试吃`, icon: 'none' })
                return listRes.result.data || []
              })
              .catch(err => {
                // 回退/移交没成功就不再给新记录打卡，避免试吃状态和记录对不上
                console.error(err)
                syncFailure = `试吃回退失败${err.message ? `：${err.message}` : ''}`
                if (!silent) wx.showToast({ title: syncFailure.slice(0, 40), icon: 'none', duration: 2500 })
                return null
              })
          }).catch(err => {
            // 同日其它记录拉不到：既不能回退（可能有别的记录撑着），也不能给新食材打卡（旧的没回退），整体中止
            console.error(err)
            syncFailure = '同日记录读取失败，本次未同步试吃'
            if (!silent) wx.showToast({ title: syncFailure, icon: 'none', duration: 2500 })
            return null
          })
        }
        return chain.then(freshTrials => {
          if (!freshTrials) return { status: 'failed', message: syncFailure || '试吃未同步' }
          if (!afterSolid) {
            return revertedFoods.length
              ? { status: 'reverted', message: `已回退 ${revertedFoods.join('、')} 当天试吃` }
              : { status: 'noop', message: '' }
          }
          const nameChanged = !before || before.solidFoodDishName !== after.solidFoodDishName
          if (afterFoods.length === 0) {
            const message = nameChanged ? '没认出食材，未自动记试吃；可在菜单-食物解锁里手动记' : ''
            if (message && !silent) wx.showToast({ title: message, icon: 'none', duration: 2500 })
            return { status: message ? 'skipped' : 'noop', message }
          }
          return this.autoLogSolidFoodTrial(after, afterFoods, freshTrials, recordId, trialMode, silent)
        })
      }).catch(err => {
        console.error(err)
        const message = err.message || '试吃同步失败'
        if (!silent) wx.showToast({ title: `试吃未同步：${message}`.slice(0, 40), icon: 'none', duration: 2500 })
        return { status: 'failed', message }
      })
    },

    // 同一天其它记录吃到的食材 → 其中一条记录的 _id，用来判断回退时是否还有别的记录撑着、以及来源移交给谁
    loadOtherSolidFoods(date, recordId, extraFoods, familyCode = wx.getStorageSync('familyCode')) {
      return wx.cloud.callFunction({ name: 'getRecords', data: { familyCode, date } }).then(res => {
        if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'getRecords failed')
        const sources = {}
        ;((res.result && res.result.data) || []).forEach(record => {
          if (!record || record._id === recordId || !record.solidFood) return
          solidFood.getCanonicalFoods({ dishId: record.solidFoodDishId, name: record.solidFoodDishName, foods: record.solidFoodFoods, extraFoods })
            .forEach(food => { if (!sources[food]) sources[food] = record._id || '' })
        })
        return sources
      })
    },

    // 严格模式沿用「一次只试一种」纪律；宽松模式给这道菜里所有还能打卡的食材各记一天
    autoLogSolidFoodTrial(payload, foods, trials, recordId, mode, silent) {
      const familyCode = payload.familyCode || wx.getStorageSync('familyCode')
      const { targets, ambiguous, reason } = foodUnlock.getAutoTrialResult(foods, trials, payload.date, mode)
      if (ambiguous) {
        const message = reason || '这道菜含多种未试食材，未自动记试吃'
        if (!silent) wx.showToast({ title: message, icon: 'none' })
        return Promise.resolve({ status: 'skipped', message })
      }
      if (targets.length === 0) {
        if (reason && !silent) wx.showToast({ title: reason, icon: 'none', duration: 2500 })
        return Promise.resolve({ status: reason ? 'skipped' : 'noop', message: reason || '' })
      }
      const dateLabel = payload.date === dateUtil.todayStr() ? '' : `${payload.date.substring(5)} `
      const logged = []
      const unlocked = []
      let failure = ''
      return targets.reduce((prev, target) => prev.then(() => wx.cloud.callFunction({
        name: 'foodTrial',
        data: { action: 'log', familyCode, foodName: target, date: payload.date, recordId: recordId || '' }
      }).then(logRes => {
        if (logRes.result && logRes.result.success) {
          const count = Number(logRes.result.data.trialCount) || 0
          if (count >= foodUnlock.UNLOCK_DAYS) unlocked.push(target)
          else logged.push(`${target} ${count}/${foodUnlock.UNLOCK_DAYS}`)
        } else if (!failure) {
          failure = `${target}：${(logRes.result && logRes.result.error) || '记录失败'}`
        }
      })), Promise.resolve()).then(() => {
        const parts = []
        if (unlocked.length) parts.push(`${unlocked.join('、')} 已解锁 🎉`)
        if (logged.length) parts.push(`已自动记试吃 ${dateLabel}${logged.join('，')}`)
        if (failure) parts.push(`未记试吃：${failure}`)
        if (reason) parts.push(reason)
        const message = parts.join('；')
        if (message && !silent) wx.showToast({ title: message, icon: 'none', duration: 2500 })
        if (failure) return { status: 'failed', message: failure }
        return { status: reason ? 'skipped' : (parts.length ? 'synced' : 'noop'), message: parts.length ? `试吃已同步：${message}` : '' }
      })
    }
  }
}

module.exports = { createTrialSyncMethods }
