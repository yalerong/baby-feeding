// 同一笔操作重试时由页面复用，用户明确再记时生成新编号。
let sequence = 0

function createRequestId() {
  sequence += 1
  return [Date.now().toString(36), Math.random().toString(36).slice(2), sequence.toString(36)].join('-')
}

module.exports = { createRequestId }
