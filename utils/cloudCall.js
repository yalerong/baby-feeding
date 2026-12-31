// 轻量云函数调用封装：统一自动注入 familyCode、拆包 result.success 并保留结构化错误。
// 新功能及后续改动优先使用本模块，避免在各页面重复编写 callFunction 判错样板。

function getFamilyCode(override) {
  if (typeof override === 'string' && override.trim()) return override.trim()
  try {
    const stored = typeof wx !== 'undefined' && wx.getStorageSync ? wx.getStorageSync('familyCode') : ''
    return (typeof stored === 'string' && stored.trim()) ? stored.trim() : 'FAMILY'
  } catch (err) {
    return 'FAMILY'
  }
}

function callCloud(name, data = {}, options = {}) {
  if (!name || typeof name !== 'string') {
    return Promise.reject(new Error('cloud function name required'))
  }
  const {
    withFamilyCode = true,
    familyCode,
    fallbackError = '操作失败',
    toastOnError = false
  } = options

  const payload = { ...(data && typeof data === 'object' ? data : {}) }
  if (withFamilyCode && payload.familyCode === undefined) {
    payload.familyCode = getFamilyCode(familyCode)
  }

  return wx.cloud.callFunction({ name, data: payload })
    .then(res => {
      const result = res && res.result
      if (!result || !result.success) {
        const message = (result && typeof result.error === 'string' && result.error.trim())
          ? result.error.trim()
          : fallbackError
        const error = new Error(message)
        error.result = result || null
        error.cloudFunction = name
        throw error
      }
      return result
    })
    .catch(err => {
      const error = err instanceof Error ? err : new Error(String(err || fallbackError))
      if (!error.cloudFunction) error.cloudFunction = name
      if (toastOnError && typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
        wx.showToast({ title: error.message || fallbackError, icon: 'none' })
      }
      throw error
    })
}

module.exports = { getFamilyCode, callCloud }
