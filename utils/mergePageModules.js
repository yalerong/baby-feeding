// 将拆分后的页面子模块合并为单个 Page 配置对象，发现同名属性时立即抛错，防止静默覆盖。
function mergePageModules(pageName, ...modules) {
  const merged = {}
  modules.forEach(mod => {
    Object.keys(mod).forEach(key => {
      if (Object.prototype.hasOwnProperty.call(merged, key)) {
        throw new Error(`Duplicate ${pageName} page property: ${key}`)
      }
      merged[key] = mod[key]
    })
  })
  return merged
}

module.exports = { mergePageModules }
