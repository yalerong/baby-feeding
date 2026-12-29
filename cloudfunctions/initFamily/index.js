// 历史一次性初始化入口已停用；家庭文档由各业务云函数按需维护，不再对外暴露。
exports.main = async () => {
  return { success: false, error: 'MAINTENANCE_DISABLED' }
}
