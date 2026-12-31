// 公共小程序单元测试脚手架：统一模拟 global.wx / Page / Component，供新测试与契约测试复用。

function createStorageMock(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    store,
    getStorageSync(key) {
      return store.has(key) ? store.get(key) : ''
    },
    setStorageSync(key, value) {
      store.set(key, value)
    },
    removeStorageSync(key) {
      store.delete(key)
    },
    setStorage({ key, data, success }) {
      store.set(key, data)
      if (success) success()
    },
    removeStorage({ key, success }) {
      store.delete(key)
      if (success) success()
    }
  }
}

function createWxMock(overrides = {}) {
  const storage = createStorageMock(overrides.initialStorage)
  const toasts = []
  const modals = []
  const navCalls = []
  const cloudCalls = []
  const defaultCallFunction = overrides.callFunction || (req => {
    cloudCalls.push(req)
    return Promise.resolve({ result: { success: true } })
  })

  const wxMock = {
    getStorageSync: storage.getStorageSync,
    setStorageSync: storage.setStorageSync,
    removeStorageSync: storage.removeStorageSync,
    setStorage: storage.setStorage,
    removeStorage: storage.removeStorage,
    getSystemInfoSync: () => ({ windowWidth: 375, pixelRatio: 2 }),
    showToast(opts) { toasts.push(opts) },
    showLoading() {},
    hideLoading() {},
    showModal(opts) {
      modals.push(opts)
      if (opts && opts.success) opts.success({ confirm: true, cancel: false })
    },
    navigateTo(opts) { navCalls.push({ api: 'navigateTo', ...opts }) },
    redirectTo(opts) { navCalls.push({ api: 'redirectTo', ...opts }) },
    navigateBack(opts) { navCalls.push({ api: 'navigateBack', ...opts }) },
    switchTab(opts) { navCalls.push({ api: 'switchTab', ...opts }) },
    setClipboardData(opts) { if (opts && opts.success) opts.success() },
    cloud: {
      callFunction(req) {
        if (overrides.callFunction) cloudCalls.push(req)
        return defaultCallFunction(req)
      }
    }
  }

  const { initialStorage, callFunction, ...rest } = overrides
  void initialStorage
  void callFunction
  Object.assign(wxMock, rest)
  return { wx: wxMock, storage: storage.store, toasts, modals, navCalls, cloudCalls }
}

function loadPageDef(jsAbsPath, wxOverrides = {}) {
  let captured = null
  const prevPage = global.Page
  const prevApp = global.getApp
  const prevWx = global.wx
  const mock = createWxMock(wxOverrides)
  global.Page = def => { captured = def }
  global.getApp = () => ({ globalData: {} })
  global.wx = mock.wx
  try {
    delete require.cache[require.resolve(jsAbsPath)]
    require(jsAbsPath)
  } finally {
    global.Page = prevPage
    global.getApp = prevApp
    global.wx = prevWx
  }
  return captured
}

function loadComponentDef(jsAbsPath, wxOverrides = {}) {
  let captured = null
  const prevComponent = global.Component
  const prevWx = global.wx
  const mock = createWxMock(wxOverrides)
  global.Component = def => { captured = def }
  global.wx = mock.wx
  try {
    delete require.cache[require.resolve(jsAbsPath)]
    require(jsAbsPath)
  } finally {
    global.Component = prevComponent
    global.wx = prevWx
  }
  return captured
}

module.exports = {
  createStorageMock,
  createWxMock,
  loadPageDef,
  loadComponentDef
}
