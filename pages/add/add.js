const dateUtil = require('../../utils/date.js')
const feedingAudit = require('../../utils/feedingAudit.js')
const menuData = require('../../utils/menuData.js')
const solidFood = require('../../utils/solidFood.js')
const foodUnlock = require('../../utils/foodUnlock.js')
const feedingReminderCache = require('../../utils/feedingReminderCache.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')
const menuStorage = require('../../utils/menuStorage.js')
const { createRequestId } = require('../../utils/requestId.js')
const todayStr = dateUtil.todayStr
const nowTimeStr = dateUtil.nowTimeStr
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

Page({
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
    const today = todayStr()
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
        time: nowTimeStr()
      })
      this.loadLatestFeeding(today)
    }
  },

  onShow() {
    const returning = this._addActive === false
    this._addActive = true
    const familyCode = wx.getStorageSync('familyCode') || ''
    const today = todayStr()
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

  loadSolidFoodOptions(refreshTrials = false) {
    this.setData({
      solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date),
      solidFoodFrequentDishes: this.getFrequentSolidFoodDishes(this.data.date),
      solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods)
    })
    const familyCode = wx.getStorageSync('familyCode') || ''
    return Promise.all([
      this.loadFrequentSolidFoods(),
      refreshTrials || this._solidFoodTrialsFamily !== familyCode ? this.loadSolidFoodQuickTags() : Promise.resolve()
    ])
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

  getPlannedSolidFoodDishes(date) {
    if (!date) return []
    const weekStart = menuData.weekStartFor(date)
    const byWeek = this._plannedMenuByWeek && Object.prototype.hasOwnProperty.call(this._plannedMenuByWeek, weekStart)
      ? this._plannedMenuByWeek[weekStart] : undefined
    const loaded = byWeek && Array.isArray(byWeek.days) && byWeek.days.some(day => day && day.date === date)
      ? byWeek
      : (this._plannedMenuPlan && Array.isArray(this._plannedMenuPlan.days) &&
        this._plannedMenuPlan.days.some(day => day && day.date === date)
        ? this._plannedMenuPlan : null)
    const plan = loaded || this.getLocalDraftMenuPlan(date) || this.getGeneratedMenuPlan(date)
    return solidFood.plannedDishesForDate(plan, date, menuData.MEAL_LABELS)
  },

  getGeneratedMenuPlan(date) {
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    if (!birthDate || !date) return null
    const weekStart = menuData.weekStartFor(date)
    const familyCode = wx.getStorageSync('familyCode') || ''
    const hasTrials = familyCode && this._solidFoodTrialsFamily === familyCode && Array.isArray(this._foodTrials)
    return menuData.generateWeeklyMenu({
      birthDate,
      weekStart,
      excludedIngredients: hasTrials ? foodUnlock.getExcludedIngredients(this._foodTrials) : [],
      unlockedFoods: hasTrials ? foodUnlock.getUnlockedFoodNames(this._foodTrials) : null
    })
  },

  getLocalDraftMenuPlan(date) {
    const familyCode = wx.getStorageSync('familyCode') || ''
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    if (!familyCode || !birthDate) return null
    const weekStart = date ? menuData.weekStartFor(date) : menuData.getDefaultPlanningWeekStart({ birthDate, today: todayStr() })
    return wx.getStorageSync(menuStorage.draftKey(familyCode, weekStart)) ||
      wx.getStorageSync(menuStorage.planKey(familyCode, weekStart)) || null
  },

  loadPlannedMenuForDate(date) {
    const context = this.addReadContext()
    const familyCode = context.familyCode
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    if (!familyCode || !birthDate || !date) return Promise.resolve()
    const weekStart = menuData.weekStartFor(date)
    this._plannedMenuByWeek = this._plannedMenuByWeek || {}
    if (Object.prototype.hasOwnProperty.call(this._plannedMenuByWeek, weekStart)) return Promise.resolve()
    const draft = wx.getStorageSync(menuStorage.draftKey(familyCode, weekStart))
    const key = pageSnapshot.key({ operation: 'weeklyMenu', familyCode, weekStart })
    return pageSnapshot.fetch('add', key, () => wx.cloud.callFunction({
      name: 'weeklyMenu',
      data: { action: 'get', familyCode, weekStart }
    }).then(res => {
      if (!res.result || !res.result.success) throw new Error('weekly menu read failed')
      return res.result.data || null
    })).then(savedPlan => {
      if (!this.isCurrentAddRead(context)) return
      this._plannedMenuByWeek[weekStart] = draft || savedPlan || null
      if (this.data.solidFood && this.data.date && menuData.weekStartFor(this.data.date) === weekStart) {
        this.setData({ solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date) })
      }
    }).catch(err => {
      if (this.isCurrentAddRead(context)) console.error(err)
    })
  },

  getFrequentSolidFoodDishes(date) {
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    const ageMonth = Math.max(6, dateUtil.monthsBetween(birthDate, date || todayStr()))
    return solidFood.rankFrequentDishes({
      records: this._recentSolidFoodRecords || [],
      ageMonth,
      customDishes: this._customDishes || [],
      libraryDishes: this._libraryDishes || []
    })
  },

  getSolidFoodQuickTags(date, selectedFoods) {
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    const ageMonth = Math.max(6, dateUtil.monthsBetween(birthDate, date || todayStr()))
    const selected = solidFood.normalizeFoods(selectedFoods)
    return solidFood.getQuickFoodNames({ ageMonth, trials: this._foodTrials || [] }).map(name => ({
      name,
      selected: selected.includes(name)
    }))
  },

  loadSolidFoodQuickTags() {
    const context = this.addReadContext()
    const familyCode = context.familyCode
    if (!familyCode) {
      this._foodTrials = []
      this.setData({ solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods) })
      return Promise.resolve()
    }
    const key = pageSnapshot.key({ operation: 'foodTrials', familyCode })
    return pageSnapshot.fetch('add', key, () => wx.cloud.callFunction({ name: 'foodTrial', data: { action: 'list', familyCode } }))
      .then(res => {
        if (!this.isCurrentAddRead(context)) return
        if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'foodTrial list failed')
        this._foodTrials = res.result.data || []
        this._solidFoodTrialsFamily = familyCode
        this.setData({
          solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods),
          solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date)
        })
      })
      .catch(err => {
        if (!this.isCurrentAddRead(context)) return
        console.error(err)
        this._foodTrials = []
        this._solidFoodTrialsFamily = ''
        this.setData({ solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods) })
      })
  },

  // 常吃列表 = 最近 30 天辅食记录 + 本周菜单里家长自己写的菜（含未保存草稿）+ 家庭菜谱库
  loadFrequentSolidFoods() {
    const context = this.addReadContext()
    const familyCode = context.familyCode
    if (!familyCode) return Promise.resolve()
    const today = todayStr()
    const birthDate = wx.getStorageSync('babyBirthDate') || ''
    const key = pageSnapshot.key({ operation: 'solidFoodCandidates', familyCode, birthDate, today })
    if (this._solidFoodCandidatesKey === key) return Promise.resolve()
    return pageSnapshot.fetch('add', key, () => {
      let complete = true
      const failed = () => { complete = false; return [] }
      const recordsReq = wx.cloud.callFunction({
        name: 'getRecords',
        data: { familyCode, startDate: dateUtil.addDays(today, -30), endDateExclusive: dateUtil.addDays(today, 1) }
      }).then(res => {
        if (!res.result || !res.result.success) throw new Error('recent records read failed')
        return res.result.data || []
      }).catch(failed)
      let defaultWeekStart = ''
      let menuReq = Promise.resolve({ customDishes: [], plan: null })
      if (birthDate) {
        defaultWeekStart = menuData.getDefaultPlanningWeekStart({ birthDate, today })
        const draft = wx.getStorageSync(menuStorage.draftKey(familyCode, defaultWeekStart))
        menuReq = wx.cloud.callFunction({ name: 'weeklyMenu', data: { action: 'get', familyCode, weekStart: defaultWeekStart } })
          .then(res => {
            if (!res.result || !res.result.success) throw new Error('weekly menu read failed')
            return res.result.data || null
          }).catch(() => { complete = false; return null })
          .then(savedPlan => {
            const merged = solidFood.customDishesFromPlan(draft)
            solidFood.customDishesFromPlan(savedPlan).forEach(dish => {
              if (!merged.some(item => item.name === dish.name)) merged.push(dish)
            })
            return { customDishes: merged, plan: draft || savedPlan || null }
          })
      }
      const libraryReq = wx.cloud.callFunction({ name: 'customDish', data: { action: 'list', familyCode } })
        .then(res => {
          if (!res.result || !res.result.success) throw new Error('dish library read failed')
          return solidFood.libraryDishesFromDocs(res.result.data)
        }).catch(failed)
      return Promise.all([recordsReq, menuReq, libraryReq])
        .then(([records, menuResult, libraryDishes]) => ({
          records,
          customDishes: menuResult.customDishes,
          plannedMenuPlan: menuResult.plan,
          defaultWeekStart,
          libraryDishes,
          complete
        }))
    }).then(({ records, customDishes, plannedMenuPlan, defaultWeekStart, libraryDishes, complete }) => {
      if (!this.isCurrentAddRead(context)) return
      this._recentSolidFoodRecords = records
      this._customDishes = customDishes
      this._plannedMenuPlan = plannedMenuPlan
      this._plannedMenuByWeek = this._plannedMenuByWeek || {}
      if (defaultWeekStart) this._plannedMenuByWeek[defaultWeekStart] = plannedMenuPlan
      this._libraryDishes = libraryDishes
      this._solidFoodCandidatesKey = complete ? key : ''
      this.setData({
        solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date),
        solidFoodFrequentDishes: this.getFrequentSolidFoodDishes(this.data.date)
      })
      if (this.data.date && defaultWeekStart && menuData.weekStartFor(this.data.date) !== defaultWeekStart) {
        this.loadPlannedMenuForDate(this.data.date)
      }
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

  bindSolidFoodChange(e) {
    const enabled = e.detail.value
    if (!enabled) {
      this.setData({
        solidFood: false,
        solidFoodDishId: '',
        solidFoodName: '',
        solidFoodCustomName: '',
        solidFoodGrams: '',
        solidFoodFoods: [],
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, []),
        solidFoodReused: false
      })
      return
    }

    const lastSelection = solidFood.restoreLastSelection(wx.getStorageSync('lastSolidFoodSelection'))
    if (lastSelection) {
      this.setData({
        solidFood: true,
        solidFoodDishId: lastSelection.solidFoodDishId,
        solidFoodName: lastSelection.solidFoodDishName,
        solidFoodCustomName: lastSelection.solidFoodDishId ? '' : lastSelection.solidFoodDishName,
        solidFoodGrams: String(lastSelection.solidFoodGrams),
        solidFoodFoods: lastSelection.solidFoodFoods || [],
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, lastSelection.solidFoodFoods),
        solidFoodReused: true
      })
      return this.loadSolidFoodOptions()
    }
    this.setData({ solidFood: true, solidFoodReused: false })
    return this.loadSolidFoodOptions()
  },

  selectFrequentSolidFood(e) {
    const { dishId, name, foods } = e.currentTarget.dataset
    const dish = menuData.getDishById(dishId)
    if (dish) {
      this.setData({
        solidFoodDishId: dish.id,
        solidFoodName: dish.name,
        solidFoodCustomName: '',
        solidFoodFoods: [],
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, []),
        solidFoodReused: false
      })
      return
    }
    if (!name) return
    this.setData({
      solidFoodDishId: '',
      solidFoodName: name,
      solidFoodCustomName: name,
      solidFoodFoods: Array.isArray(foods) ? foods : [],
      solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, foods),
      solidFoodReused: false
    })
  },

  selectSolidFoodQuickTag(e) {
    const foodName = e.currentTarget.dataset.name
    if (!foodName) return
    const selected = this.data.solidFoodQuickTags.filter(item => item.selected).map(item => item.name)
    const index = selected.indexOf(foodName)
    if (index >= 0) selected.splice(index, 1)
    else selected.push(foodName)
    const name = solidFood.buildQuickFoodName(selected)
    this.setData({
      solidFoodDishId: '',
      solidFoodName: name,
      solidFoodCustomName: name,
      solidFoodFoods: selected,
      solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, selected),
      solidFoodReused: false
    })
  },

  bindSolidFoodCustomNameInput(e) {
    const name = e.detail.value
    this.setData({
      solidFoodDishId: '',
      solidFoodName: name,
      solidFoodCustomName: name,
      solidFoodFoods: [],
      solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, []),
      solidFoodReused: false
    })
  },

  bindSolidFoodGramsInput(e) {
    this.setData({ solidFoodGrams: e.detail.value, solidFoodReused: false })
  },

  useSolidFoodGramPreset(e) {
    this.setData({ solidFoodGrams: String(e.currentTarget.dataset.grams), solidFoodReused: false })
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
        feedingReminderCache.clearForToday(payload.familyCode, todayStr())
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

  // 保存/修改/删除辅食记录后同步试吃打卡：先回退旧记录当天的自动打卡，再给新记录打卡。
  // 只处理不晚于今天的记录；早于最近一次试吃日期的补录由 getAutoTrialTarget 拒绝。
  syncSolidFoodTrial({ before, after, recordId, silent }) {
    const familyCode = (after && after.familyCode) || (before && before.familyCode) || wx.getStorageSync('familyCode')
    const today = todayStr()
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
    const dateLabel = payload.date === todayStr() ? '' : `${payload.date.substring(5)} `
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
          feedingReminderCache.clearForToday(familyCode, todayStr())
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
})
