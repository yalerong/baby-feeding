// CDC 清单中文整理（6/9/12/15/18/24 个月）。id 用于保存记录，请保持稳定。
const SUPPORTED_MONTHS = [6, 9, 12, 15, 18, 24]

const CHECKLISTS = {
  6: [
    { id: 'social', title: '社交与情绪', items: [
      { id: '6-social-1', title: '认出熟悉的人', tip: '看到熟悉的照顾者时，留意宝宝的表情和反应。' },
      { id: '6-social-2', title: '喜欢看镜子里的自己', tip: '陪宝宝看安全的婴儿镜，观察是否感兴趣。' },
      { id: '6-social-3', title: '会笑出声', tip: '在宝宝喜欢的互动中，留意是否有笑声。' }
    ] },
    { id: 'language', title: '语言与交流', items: [
      { id: '6-language-1', title: '和你轮流发声音', tip: '模仿宝宝的声音后停一下，观察宝宝是否接着发声。' },
      { id: '6-language-2', title: '会吐舌头吹气、发出噗噗声', tip: '留意自然玩耍时的吐舌吹气声。' },
      { id: '6-language-3', title: '会发出尖亮的声音', tip: '留意兴奋玩耍时的高音发声。' }
    ] },
    { id: 'cognitive', title: '认知与探索', items: [
      { id: '6-cognitive-1', title: '把东西放进嘴里探索', tip: '使用适龄、无小零件的安全玩具，在成人看护下观察。' },
      { id: '6-cognitive-2', title: '伸手抓想要的玩具', tip: '把喜欢的玩具放在容易够到的位置。' },
      { id: '6-cognitive-3', title: '不想继续吃时会闭嘴', tip: '自然进食时观察，不为检查而多喂或强喂。' }
    ] },
    { id: 'motor', title: '动作发展', items: [
      { id: '6-motor-1', title: '从趴着翻成仰卧', tip: '在安全地垫上看护，留意翻身的具体方向。' },
      { id: '6-motor-2', title: '趴着时能伸直手臂撑起身体', tip: '宝宝清醒、舒服时，在地垫上观察。' },
      { id: '6-motor-3', title: '坐着时用手撑住身体', tip: '成人近身扶护，留意宝宝是否用手支撑；疲倦就换姿势。' }
    ] }
  ],
  9: [
    { id: 'social', title: '社交与情绪', items: [
      { id: '9-social-1', title: '遇到陌生人时害羞、黏人或害怕', tip: '留意自然见面时的反应，不刻意让宝宝受惊。' },
      { id: '9-social-2', title: '有多种面部表情', tip: '例如高兴、难过、生气或惊讶时的表情。' },
      { id: '9-social-3', title: '叫名字时会看过来', tip: '在安静环境、宝宝没专注别的事时，轻声叫名字。' },
      { id: '9-social-4', title: '你离开时会有反应', tip: '例如看着你、伸手或哭；留意日常情境即可。' },
      { id: '9-social-5', title: '玩躲猫猫时会微笑或笑出声', tip: '用自己的脸和手互动，留意宝宝是否享受。' }
    ] },
    { id: 'language', title: '语言与交流', items: [
      { id: '9-language-1', title: '发出多种连续声音', tip: '例如 mamamama、babababa；此处不要求有意义地叫爸妈。' },
      { id: '9-language-2', title: '抬起双臂表示想被抱', tip: '在自然抱起前，留意宝宝是否主动伸出双臂。' }
    ] },
    { id: 'cognitive', title: '认知与探索', items: [
      { id: '9-cognitive-1', title: '寻找掉到视线外的东西', tip: '例如玩具掉下后，会往掉落方向寻找。' },
      { id: '9-cognitive-2', title: '把两个东西相互敲击', tip: '提供轻便、适龄的安全玩具，在看护下观察。' }
    ] },
    { id: 'motor', title: '动作发展', items: [
      { id: '9-motor-1', title: '自己变换到坐姿', tip: '观察宝宝是否自己进入坐姿，成人放好坐姿属于不同情况。' },
      { id: '9-motor-2', title: '把东西从一只手换到另一只手', tip: '递一个轻便玩具，留意玩耍中是否自然换手。' },
      { id: '9-motor-3', title: '用手指耙拢食物', tip: '仅在适龄安全食物、坐姿有支撑和成人全程看护的进食中观察。' },
      { id: '9-motor-4', title: '无需支撑也能坐着', tip: '在地面近身保护，留意是否需要手或成人持续支撑。' }
    ] }
  ],
  12: [
    { id: 'social', title: '社交与情绪', items: [
      { id: '12-social-1', title: '会和你一起玩互动游戏', tip: '例如面对面拍拍手，留意宝宝是否参与互动。' }
    ] },
    { id: 'language', title: '语言与交流', items: [
      { id: '12-language-1', title: '会挥手表示再见', tip: '在自然告别时观察宝宝是否挥手。' },
      { id: '12-language-2', title: '用妈妈、爸爸或专属称呼叫家长', tip: '留意是否用固定的称呼指向家长，有别于无指向地重复音节。' },
      { id: '12-language-3', title: '听到“不”时会短暂停下', tip: '在日常需要提醒的情境中，留意是否短暂停顿或停止当前动作。' }
    ] },
    { id: 'cognitive', title: '认知与探索', items: [
      { id: '12-cognitive-1', title: '把东西放进容器里', tip: '例如把较大的适龄积木放进杯子或盒子，全程近身看护。' },
      { id: '12-cognitive-2', title: '寻找看着你藏起来的东西', tip: '让宝宝看见你藏好玩具，再观察是否主动寻找。' }
    ] },
    { id: 'motor', title: '动作发展', items: [
      { id: '12-motor-1', title: '扶着东西自己站起来', tip: '在成人近身保护、家具稳固的环境中，观察是否自己扶着站起。' },
      { id: '12-motor-2', title: '扶着家具走动', tip: '在安全地面近身保护，留意宝宝是否扶着稳固家具移动。' },
      { id: '12-motor-3', title: '成人拿着无盖杯时能从杯中喝水', tip: '日常进食时由成人拿稳杯子，用少量水，在安全坐姿下观察。' },
      { id: '12-motor-4', title: '用拇指和食指捏起东西', tip: '在成人全程看护的进食中用适龄安全食物观察，避免小硬物。' }
    ] }
  ],
  15: [
    { id: 'social', title: '社交与情绪', items: [
      { id: '15-social-1', title: '玩耍时会模仿别的小朋友', tip: '例如看到别的小朋友把玩具从盒子里拿出来时，也学着这么做。' },
      { id: '15-social-2', title: '会把喜欢的物品拿给你看', tip: '留意宝宝是否主动拿玩具或物品分享给你看。' },
      { id: '15-social-3', title: '兴奋时会拍手', tip: '在开心、受表扬或玩到兴奋时，观察是否自然拍手。' },
      { id: '15-social-4', title: '会抱毛绒玩具或玩偶', tip: '给宝宝柔软、安全的玩偶，留意是否会抱一抱。' },
      { id: '15-social-5', title: '会向你表达亲近（拥抱、依偎或亲亲）', tip: '留意日常相处中宝宝主动表达喜爱的方式。' }
    ] },
    { id: 'language', title: '语言与交流', items: [
      { id: '15-language-1', title: '除了“妈妈”“爸爸”外，尝试说一两个词', tip: '如用固定音节代表球、狗狗、水等熟悉事物，发音不必完全清晰。' },
      { id: '15-language-2', title: '你说出熟悉物品的名称时会看过去', tip: '日常说到常玩的球、杯子或绘本时，观察目光是否转向该物品。' },
      { id: '15-language-3', title: '能听懂配合手势的简单指令', tip: '例如伸出手并说“把玩具给我”，观察是否能理解并配合。' },
      { id: '15-language-4', title: '会用手指着想要的东西或寻求帮助', tip: '留意宝宝是否通过手指指物表达需求。' }
    ] },
    { id: 'cognitive', title: '认知与探索', items: [
      { id: '15-cognitive-1', title: '尝试按正确方式使用日常物品', tip: '例如把玩具电话放到耳边、拿杯子假装喝水或翻书。' },
      { id: '15-cognitive-2', title: '能把至少两个小积木叠在一起', tip: '提供较大、无吞咽风险的适龄积木，观察搭高动作。' }
    ] },
    { id: 'motor', title: '动作发展', items: [
      { id: '15-motor-1', title: '能自己走上几步', tip: '在安全、防滑的地面近身看护，观察是否能独立迈出几步。' },
      { id: '15-motor-2', title: '会用手指抓起一些食物自己吃', tip: '在安全坐姿、适龄软烂手指食物和成人全程看护下观察。' }
    ] }
  ],
  18: [
    { id: 'social', title: '社交与情绪', items: [
      { id: '18-social-1', title: '会从你身边走开，但会回头确认你在附近', tip: '在熟悉安全的环境里，留意宝宝探索时是否回头寻找你确认安全感。' },
      { id: '18-social-2', title: '会用手指给你看有趣的东西', tip: '与“指着要东西”不同，这里留意宝宝是否指向新奇事物与你分享。' },
      { id: '18-social-3', title: '洗手时会主动伸出小手', tip: '饭前或玩耍后洗手时，观察是否配合伸出双手。' },
      { id: '18-social-4', title: '会和你一起翻看几页绘本', tip: '亲子共读硬纸板绘本，留意是否愿意一起看上几页。' },
      { id: '18-social-5', title: '穿衣服时会配合伸胳膊或抬脚', tip: '日常穿脱衣物时，留意宝宝是否主动伸手穿袖或抬脚穿裤。' }
    ] },
    { id: 'language', title: '语言与交流', items: [
      { id: '18-language-1', title: '除了“妈妈”“爸爸”外，尝试说三个或更多词', tip: '固定指代具体事物的词或拟声词都算，留意日常自发表达。' },
      { id: '18-language-2', title: '不加手势也能听懂一步口头指令', tip: '例如只口头说“把球给我”而不伸手示意，观察是否能照做。' }
    ] },
    { id: 'cognitive', title: '认知与探索', items: [
      { id: '18-cognitive-1', title: '会模仿你做家务', tip: '例如学着拿小扫帚扫地、擦桌子，留意日常模仿行为。' },
      { id: '18-cognitive-2', title: '会用简单方式玩玩具', tip: '例如推玩具小车、拍打玩具鼓或给玩偶盖被子。' }
    ] },
    { id: 'motor', title: '动作发展', items: [
      { id: '18-motor-1', title: '不扶人或物就能自己走路', tip: '在安全地面观察是否可以独立行走。' },
      { id: '18-motor-2', title: '会拿着笔涂鸦', tip: '使用粗杆、无毒可水洗的婴儿蜡笔，在成人看护下观察。' },
      { id: '18-motor-3', title: '能自己用无盖杯喝水（偶尔洒出没关系）', tip: '用轻便不易碎的小敞口杯装少量水，在安全坐姿下练习。' },
      { id: '18-motor-4', title: '会用手抓东西吃', tip: '在安全进食环境中观察自主抓食能力。' },
      { id: '18-motor-5', title: '尝试自己用勺子吃饭', tip: '提供适合抓握的软头勺，鼓励自主舀食，不强求不洒漏。' },
      { id: '18-motor-6', title: '不用帮忙就能爬上和爬下沙发或椅子', tip: '在安全低矮家具旁近身保护，防止跌落碰撞。' }
    ] }
  ],
  24: [
    { id: 'social', title: '社交与情绪', items: [
      { id: '24-social-1', title: '别人受伤或难过时会注意到', tip: '例如看到有人哭时停下动作、露出一脸关切或凑近安慰。' },
      { id: '24-social-2', title: '遇到新情况时会看你的脸色来决定如何反应', tip: '面对陌生人或新玩具时，留意是否先看向熟悉照顾者的表情。' }
    ] },
    { id: 'language', title: '语言与交流', items: [
      { id: '24-language-1', title: '你问起时能在绘本里指出对应事物', tip: '共读时问“小熊在哪里？”，观察是否能用手指出。' },
      { id: '24-language-2', title: '能把至少两个词连在一起说', tip: '例如“还要奶”“爸爸抱”“狗狗跑”等双词组合。' },
      { id: '24-language-3', title: '你问起时能指出至少两个身体部位', tip: '例如在玩耍中问鼻子、眼睛、小手或肚子在哪里。' },
      { id: '24-language-4', title: '除了挥手和指物外，会用更多手势', tip: '例如飞吻、点头表示好、摇头表示不要或竖大拇指。' }
    ] },
    { id: 'cognitive', title: '认知与探索', items: [
      { id: '24-cognitive-1', title: '能一手拿着东西、另一只手操作', tip: '例如一手扶着收纳盒、另一只手揭开盖子。' },
      { id: '24-cognitive-2', title: '尝试按玩具上的开关、旋钮或按钮', tip: '在安全适龄玩具上观察手指操作与因果探索。' },
      { id: '24-cognitive-3', title: '能同时玩不止一个玩具', tip: '例如把玩具食物放到玩具盘子里，或用勺子喂玩偶吃饭。' }
    ] },
    { id: 'motor', title: '动作发展', items: [
      { id: '24-motor-1', title: '会踢球', tip: '在安全开阔的地面放一个轻软皮球，观察是否能抬脚踢动。' },
      { id: '24-motor-2', title: '会跑步', tip: '在平坦安全的场地观察是否能小跑起来。' },
      { id: '24-motor-3', title: '扶或不扶都能走上几级台阶（不是爬）', tip: '上下台阶时务必近身牵护，留意是否站立迈步而非手脚爬行。' },
      { id: '24-motor-4', title: '会用勺子吃饭', tip: '日常用餐时观察是否能较稳定地用勺子送食物入口。' }
    ] }
  ]
}

const STATUS_OPTIONS = [
  { value: 'yes', label: '已观察到' },
  { value: 'notYet', label: '还没观察到' },
  { value: 'unsure', label: '不确定' }
]

// 依据 CDC 同月龄的亲子活动建议，匹配规则只使用月龄和观察状态。
const ACTIVITIES = {
  6: [
    { id: 'sounds', milestoneId: '6-language-1', title: '表情和声音接龙', text: '面对面回应宝宝的笑和声音，模仿后停一下，等宝宝用目光、表情或声音接着回应。' },
    { id: 'rolling', milestoneId: '6-motor-1', title: '地垫上找玩具', text: '宝宝清醒舒服时，在地面活动垫上把玩具放在身体侧边、接近能拿到的位置，近身看护，让宝宝自由尝试转身。' },
    { id: 'reaching', milestoneId: '6-cognitive-2', title: '伸手拿喜欢的玩具', text: '宝宝仰卧或趴着时，递一个轻便、适龄且无小零件的玩具，观察他如何伸手和抓握。' }
  ],
  9: [
    { id: 'sounds', milestoneId: '9-language-1', title: '你说一句，我接一句', text: '模仿宝宝自然发出的连续声音，再说简单的话，留出等待和回应的时间。' },
    { id: 'peekaboo', milestoneId: '9-social-5', title: '面对面躲猫猫', text: '用自己的双手遮住自己的脸，再露出来和宝宝互动，观察宝宝的表情和声音。' },
    { id: 'passing', milestoneId: '9-motor-2', title: '轮流传玩具', text: '在安全地垫上和宝宝来回递轻便、无小零件的玩具，留意玩耍中是否出现换手。坐着玩时按需扶护。' }
  ],
  12: [
    { id: 'clapping', milestoneId: '12-social-1', title: '拍拍手一起玩', text: '面对面做熟悉的拍手游戏，回应宝宝的动作、表情和声音，让宝宝按兴趣参与。' },
    { id: 'words', milestoneId: '12-language-2', title: '接着宝宝的话说', text: '顺着宝宝尝试说的声音回应，在日常互动中说出家人的称呼，留意宝宝是否用固定称呼叫你。' },
    { id: 'blocks', milestoneId: '12-cognitive-1', title: '积木进盒子', text: '准备较大、适龄且无小零件的积木和安全容器，示范放进去，再让宝宝探索；成人全程近身看护。' }
  ],
  15: [
    { id: 'point-name', milestoneId: '15-language-4', title: '指一指、说一说', text: '宝宝指向想看的东西时，顺着方向说出物品名字并回应他，鼓励用手指和声音一起表达。' },
    { id: 'stack-blocks', milestoneId: '15-cognitive-2', title: '一起搭小高塔', text: '用较大且边缘圆润的积木轮流往上叠，宝宝推倒也没关系，在玩乐中练习手眼协调。' },
    { id: 'pretend-daily', milestoneId: '15-cognitive-1', title: '生活物品小模仿', text: '和宝宝玩假装打电话、用空杯子干杯等熟悉动作，观察他是否模仿日常物品的用法。' }
  ],
  18: [
    { id: 'picture-book', milestoneId: '18-social-4', title: '一起翻硬纸板绘本', text: '让宝宝自己翻页并指着图画，你用简短清晰的词命名画面里的小动物或日常用品。' },
    { id: 'simple-chore', milestoneId: '18-cognitive-1', title: '小小家务好帮手', text: '擦桌子或收拾玩具时邀请宝宝一起参与，发出一句简短不带手势的口头邀请。' },
    { id: 'scribble', milestoneId: '18-motor-2', title: '大纸上自由涂鸦', text: '铺一张大纸，提供粗杆安全婴儿蜡笔，在看护下让宝宝自由画线条，不必强求画得像什么。' }
  ],
  24: [
    { id: 'two-words', milestoneId: '24-language-2', title: '把词连成小短句', text: '当宝宝说“奶”或“车”时，自然扩展成“还要奶”“蓝色小车”，在对话中示范双词组合。' },
    { id: 'pretend-feed', milestoneId: '24-cognitive-3', title: '照顾小玩偶游戏', text: '准备玩具盘子和勺子，和宝宝一起给小熊喂饭、盖被子，鼓励同时组合多个玩具玩耍。' },
    { id: 'kick-ball', milestoneId: '24-motor-1', title: '草地或地垫踢皮球', text: '和宝宝面对面轮流轻踢软皮球，练习身体平衡、奔跑和来回互动。' }
  ]
}

function getReferenceMonth(ageMonths) {
  if (ageMonths >= 24) return 24
  if (ageMonths >= 18) return 18
  if (ageMonths >= 15) return 15
  if (ageMonths >= 12) return 12
  return ageMonths >= 9 ? 9 : 6
}

function getSourceUrl(month, type) {
  const agePath = month === 12 ? '1-year' : month === 24 ? '2-years' : `${month}-months`
  const section = type === 'activities' ? 'milestones' : 'digital-online-checklist'
  return `https://www.cdc.gov/act-early/${section}/${agePath}.html`
}

function buildChecklist(month, records) {
  const groups = (CHECKLISTS[month] || []).map(group => ({
    ...group,
    items: group.items.map(item => {
      const record = (records || []).find(row => row.milestoneId === item.id)
      const option = record && STATUS_OPTIONS.find(value => value.value === record.status)
      return {
        ...item,
        status: option ? option.value : '',
        statusLabel: option ? option.label : '未记录',
        note: option ? record.note || '' : '',
        observedDate: option ? record.observedDate || '' : ''
      }
    })
  }))
  const items = groups.reduce((all, group) => all.concat(group.items), [])
  return { groups, total: items.length, recordedCount: items.filter(item => item.status).length }
}

function getActivities(ageMonths, month, records) {
  if (ageMonths === null || ageMonths < 6 || ageMonths >= 30 || month !== getReferenceMonth(ageMonths)) return []
  const items = buildChecklist(month, records).groups.reduce((all, group) => all.concat(group.items), [])
  const priority = { unsure: 0, notYet: 0, '': 1, yes: 2 }
  return (ACTIVITIES[month] || []).map((activity, index) => {
    const item = items.find(row => row.id === activity.milestoneId)
    const reason = item.status === 'yes' ? '已观察到这项表现，可以继续玩熟悉的游戏。'
      : item.status === 'unsure' ? '这项还不确定，可以在自然互动中继续观察。'
        : item.status === 'notYet' ? '这项尚未观察到，可在陪玩中留意，并和儿保医生沟通。'
          : '这项还未记录，可以从宝宝感兴趣的互动开始观察。'
    return { ...activity, targetTitle: item.title, reason, priority: priority[item.status], order: index }
  }).sort((a, b) => a.priority - b.priority || a.order - b.order).slice(0, 2)
}

function buildObservationSummary(month, records, options) {
  const checklist = buildChecklist(month, records)
  const lines = [
    '宝宝发育观察摘要（家长记录）',
    `整理日期：${options.today}`, `宝宝月龄：${options.ageText || '未设置生日'}`,
    `参考清单：${month}个月 · 已记录 ${checklist.recordedCount}/${checklist.total} 项`,
    options.stageHint, ''
  ]
  checklist.groups.forEach(group => {
    lines.push(`【${group.title}】`)
    group.items.forEach(item => {
      lines.push(`- ${item.title}：${item.statusLabel}${item.observedDate ? '（观察日期 ' + item.observedDate + '）' : ''}`)
      if (item.note) lines.push(`  备注：${item.note}`)
    })
    lines.push('')
  })
  lines.push('本摘要用于儿保沟通，不能替代专业发育筛查。',
    `来源：${getSourceUrl(month)}`)
  return lines.join('\n')
}

module.exports = { SUPPORTED_MONTHS, CHECKLISTS, STATUS_OPTIONS, getReferenceMonth, getSourceUrl, buildChecklist, getActivities, buildObservationSummary }
