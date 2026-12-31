// 只清理本应用 feeding-photos/ 目录下、且曾挂在当前家庭记录上的照片，避免误删其他私有文件。
const FEEDING_PHOTO_PATTERN = /^cloud:\/\/[^/?#]+\/feeding-photos\/\d+-[a-z0-9]{0,6}\.jpg$/

function ownFeedingPhotos(images) {
  if (!Array.isArray(images)) return []
  return Array.from(new Set(images.filter(id => typeof id === 'string' && FEEDING_PHOTO_PATTERN.test(id))))
}

async function deleteFeedingPhotos(cloud, fileIDs) {
  const list = ownFeedingPhotos(fileIDs)
  if (!list.length) return true
  if (!cloud || typeof cloud.deleteFile !== 'function') return false
  try {
    let allOk = true
    for (let offset = 0; offset < list.length; offset += 50) {
      const res = await cloud.deleteFile({ fileList: list.slice(offset, offset + 50) })
      if (res && Array.isArray(res.fileList) && res.fileList.some(item => item && item.status !== 0)) {
        allOk = false
      }
    }
    return allOk
  } catch (err) {
    console.error('deleteFeedingPhotos failed', err)
    return false
  }
}

module.exports = { ownFeedingPhotos, deleteFeedingPhotos }
