const assert = require('assert')
const Module = require('module')
const path = require('path')

const entry = path.resolve(__dirname, '../cloudfunctions/cryAlertWebhook/index.js')
const example = require('../cloudfunctions/cryAlertWebhook/config.js.example')

function loadWebhook(webhookSecret, configError) {
  const sent = []
  const reads = []
  const cloud = {
    DYNAMIC_CURRENT_ENV: 'test',
    init() {},
    database: () => ({
      command: { inc: n => ({ inc: n }) },
      serverDate: () => new Date(),
      collection: () => ({
        doc: () => ({
          get: async () => {
            reads.push('subscriber')
            return { data: { openid: 'o1', remainingQuota: 5 } }
          },
          update: async () => ({})
        })
      })
    }),
    openapi: { subscribeMessage: { send: async msg => { sent.push(msg) } } }
  }
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'wx-server-sdk') return cloud
    if (request === './config') {
      if (configError) throw configError
      return { webhookSecret, templateId: 't', templateFields: {} }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    delete require.cache[entry]
    return { main: require(entry).main, sent, reads }
  } finally {
    Module._load = originalLoad
  }
}

function post(secret) {
  return { httpMethod: 'POST', body: JSON.stringify({ secret }) }
}

async function expectDenied(webhook, value) {
  const result = await webhook.main(post(value))
  assert.strictEqual(result.statusCode, 401)
  assert.deepStrictEqual(JSON.parse(result.body), { success: false, error: 'UNAUTHORIZED' })
  assert.strictEqual(webhook.reads.length, 0)
  assert.strictEqual(webhook.sent.length, 0)
}

async function run() {
  for (const secret of ['', undefined]) {
    const webhook = loadWebhook(secret)
    const result = await webhook.main({ secret: '' })
    assert.strictEqual(result.success, false)
    assert.strictEqual(result.error, 'UNAUTHORIZED')
    assert.strictEqual(webhook.sent.length, 0)
  }
  console.log('ok - rejects every request when the webhook secret is not configured')

  const webhook = loadWebhook('s3cret')
  assert.strictEqual((await webhook.main({ secret: 'wrong' })).error, 'UNAUTHORIZED')
  assert.strictEqual((await webhook.main({ secret: 's3cret' })).success, true)
  assert.strictEqual(webhook.sent.length, 1)
  console.log('ok - accepts only the configured webhook secret')

  const placeholder = 'replace-with-a-long-random-secret'
  for (const secret of [undefined, null, '', '   ', placeholder, 123, true, ['test']]) {
    await expectDenied(loadWebhook(secret), secret)
  }
  assert.strictEqual(example.webhookSecret, '')
  console.log('ok - missing, blank, placeholder and invalid configurations never authorize HTTP requests')

  const valid = loadWebhook('test-only')
  for (const value of [undefined, null, 'wrong', ['test-only'], { toString: null }]) {
    await expectDenied(valid, value)
  }
  assert.strictEqual((await valid.main(post('test-only'))).statusCode, 200)
  assert.strictEqual(valid.sent.length, 1)
  console.log('ok - HTTP only accepts the exact string and rejects malformed input before subscriber lookup')

  const missing = name => Object.assign(new Error("Cannot find module '" + name + "'"), { code: 'MODULE_NOT_FOUND' })
  await expectDenied(loadWebhook(undefined, missing('./config')), 'test-only')
  assert.throws(() => loadWebhook(undefined, missing('./other')), /other/)
  assert.throws(() => loadWebhook(undefined, new SyntaxError('broken config')), SyntaxError)
  console.log('ok - missing config disables the endpoint without hiding unrelated errors')
}

run().catch(err => { console.error(err); process.exit(1) })
