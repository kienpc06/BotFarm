// Bot treo máy đánh quái ở bí cảnh "Hỏa Diễm Sơn" cho mc.minerua.com (Minecraft Java 1.21.10)
// Dựa trên bot.js. Luồng: vào server Tu Tiên → /bicanh → Hỏa Diễm Sơn → /atq nhận nhiệm vụ
// → BAY (không đi bộ) lên cao, bay ngang tới toạ độ đứng, hạ xuống → nhìn vào 1 block cố định và vung tay đều đặn.
//
// Về việc bay: mineflayer không có "nhấn đúp Space để bay" (nhấn đúp chỉ làm bot nhảy tại chỗ).
// Cách làm ở đây: chờ server cho phép bay (gói abilities có cờ 4), báo cho server là đang bay (gói abilities cờ 2),
// tắt trọng lực của bot rồi tự đặt vận tốc mỗi tick (giống bot.creative.flyTo của mineflayer).
// Cách này không phụ thuộc phiên bản mineflayer/bộ vật lý.
const mineflayer = require('mineflayer')
const readline = require('readline')
const { once } = require('events')
const { setTimeout: delay } = require('timers/promises')

// Đọc file .env (nếu có). Mật khẩu để trong .env, KHÔNG ghi vào code.
try { process.loadEnvFile() } catch (err) { if (err.code !== 'ENOENT') throw err }

const CONFIG = {
  host: process.env.MC_HOST || 'mc.minerua.com',
  port: Number(process.env.MC_PORT || 25565),
  version: '1.21.10',
  // Số chunk bán kính server gửi về. 'tiny' của mineflayer = 6 chunk; Minecraft cho phép tối thiểu 2.
  viewDistance: Number(process.env.VIEW_DISTANCE) || 'tiny'
}

function parseVec (name, fallback) {
  const text = process.env[name] || fallback
  const nums = text.split(',').map(s => Number(s.trim()))
  if (nums.length !== 3 || nums.some(n => !Number.isFinite(n))) {
    console.error(`❌ ${name} phải có dạng x,y,z (ví dụ ${fallback}), hiện là "${text}"`)
    process.exit(1)
  }
  return { x: nums[0], y: nums[1], z: nums[2] }
}

// Cài đặt đánh quái (đổi bằng biến môi trường/.env, không cần sửa code)
const FARM = {
  spot: parseVec('FARM_POS', '-1091,80,-165'), // toạ độ block bot đứng
  aim: parseVec('FARM_AIM', '-1089,80,-173'), // toạ độ block bot nhìn vào khi click
  weaponSlot: Number(process.env.FARM_WEAPON_SLOT || 5) - 1, // ô vũ khí trên thanh đồ (đếm từ 1)
  delayMs: Number(process.env.FARM_DELAY_MS || 1580), // khoảng cách giữa 2 lần click
  tolerance: Number(process.env.FARM_TOLERANCE || 2), // lệch quá số block này thì bay lại toạ độ chuẩn
  flyY: Number(process.env.FARM_FLY_Y || 135), // độ cao bay ngang
  flySpeed: Number(process.env.FARM_FLY_SPEED || 0.4), // tốc độ bay ngang, block/tick (0.4 = 8 block/giây)
  flyVSpeed: Number(process.env.FARM_FLY_VSPEED || 0.35), // tốc độ bay lên/xuống, block/tick
  // Gửi gói abilities (cờ bay) cho server như client thật. Đặt FLY_SEND_ABILITIES=0 để tắt nếu bị kick.
  sendAbilities: process.env.FLY_SEND_ABILITIES !== '0',
  questEveryMs: Number(process.env.FARM_QUEST_EVERY_MIN || 0) * 60 * 1000, // 0 = chỉ nhận nhiệm vụ khi vào
  teleportWaitMs: Number(process.env.FARM_TELEPORT_WAIT_S || 8) * 1000 // chờ sau khi chọn bí cảnh
}
if (!(FARM.weaponSlot >= 0 && FARM.weaponSlot <= 8)) {
  console.error('❌ FARM_WEAPON_SLOT phải từ 1 đến 9')
  process.exit(1)
}
if (!(FARM.delayMs >= 500)) {
  console.error('❌ FARM_DELAY_MS tối thiểu 500 (click quá nhanh dễ bị server phạt)')
  process.exit(1)
}

const START_GAP = 30 // giây giữa lần vào server của 2 tài khoản liên tiếp
// Nếu bộ nhớ JavaScript vượt mức này (MB), cho 1 bot vào lại để giải phóng
const RECYCLE_HEAP_MB = Number(process.env.RECYCLE_HEAP_MB || 280)

// Số slot ở đây đếm từ 0 (slot bạn đếm từ 1 thì trừ đi 1)
const SLOT = {
  compass: 4, // ô thứ 5 trên thanh đồ
  rpg: 21,    // ống nhòm "Chế độ RPG" (ô thứ 22)
  tuTien: 13, // máy chủ "Tu Tiên" (ô thứ 14)
  door: 19,   // cánh cửa vào máy chủ (ô thứ 20)
  hoaDiem: 12,   // /bicanh: kem dung nham "3. Hỏa Diễm Sơn" (ô thứ 13)
  questEgg: 20,    // /atq: Nhiệm vụ = quả trứng rồng (ô thứ 21)
  questActive: 10,        // menu nhiệm vụ: ô thứ 11, có nhiệm vụ này = đã nhận rồi
  questList: [14, 15]     // menu nhiệm vụ: ô thứ 15 và 16, tìm nhiệm vụ cần nhận ở đây
}

// Tài khoản 1: MC_USERNAME, MC_PASSWORD. Tài khoản 2 trở đi: MC_USERNAME_2, MC_PASSWORD_2, ...
function loadAccounts () {
  const list = []
  for (let i = 1; i <= 10; i++) {
    const suffix = i === 1 ? '' : `_${i}`
    const username = (process.env[`MC_USERNAME${suffix}`] || (i === 1 ? 'ChicKien' : '')).trim()
    const password = process.env[`MC_PASSWORD${suffix}`]
    if (!username && !password) continue
    if (!username || !password) {
      console.error(`⚠️  Bỏ qua tài khoản ${i}: thiếu MC_USERNAME${suffix} hoặc MC_PASSWORD${suffix}`)
      continue
    }
    if (list.some(a => a.username.toLowerCase() === username.toLowerCase())) {
      console.error(`⚠️  Bỏ qua tài khoản ${i}: tên ${username} bị trùng`)
      continue
    }
    list.push({ username, password, bot: null, failures: 0, stopped: false, cultivatingSince: null })
  }
  // FARM_ACCOUNTS=Acc1,Acc2: chỉ cho các tài khoản này đi đánh quái (bỏ trống = tất cả)
  const only = (process.env.FARM_ACCOUNTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  return only.length ? list.filter(a => only.includes(a.username.toLowerCase())) : list
}

const accounts = loadAccounts()
if (!accounts.length) {
  console.error('❌ Chưa có tài khoản nào. Cần khai báo MC_USERNAME và MC_PASSWORD (file .env hoặc biến môi trường).')
  process.exit(1)
}

let stopping = false

const log = (...args) => console.log(`[${new Date().toLocaleTimeString('vi-VN')}]`, ...args)

// Gom phần chữ HIỂN THỊ của một thành phần văn bản (NBT có kiểu hoặc đã đơn giản hoá), bỏ qua tên kiểu,
// màu... để các đoạn chữ nối liền nhau dù server cắt chữ thế nào
function collectText (node, out, depth = 0) {
  if (depth > 12 || node == null) return
  if (typeof node === 'string') { out.push(node); return }
  if (Array.isArray(node)) { node.forEach(n => collectText(n, out, depth + 1)); return }
  if (typeof node !== 'object' || ArrayBuffer.isView(node)) return
  const keys = Object.keys(node)
  // NBT có kiểu: { type: 'string' | 'compound' | 'list', value: ... }
  if (keys.length === 2 && typeof node.type === 'string' && 'value' in node) { collectText(node.value, out, depth + 1); return }
  for (const key of ['text', 'translate', 'value', 'extra']) {
    if (key in node) collectText(node[key], out, depth + 1)
  }
}

// Phần chữ tuỳ chỉnh của vật phẩm (tên + mô tả do server đặt)
function customParts (item) {
  const parts = []
  for (const component of item?.components ?? []) {
    if (['custom_name', 'item_name', 'lore'].includes(component?.type)) collectText(component.data, parts)
  }
  try { collectText(item?.customName, parts) } catch (err) {}
  try { collectText(item?.customLore, parts) } catch (err) {}
  return parts
}

// Dạng để so khớp: bỏ mã màu, dấu tiếng Việt, khoảng trắng và ký tự lạ (Hoả/Hỏa, "|"... đều không ảnh hưởng)
function normalizeText (text) {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/§./g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

// Toàn bộ chữ của vật phẩm (tên gốc + chữ tuỳ chỉnh) ở dạng so khớp
function itemText (item) {
  if (!item) return ''
  return normalizeText([item.displayName ?? '', item.name ?? '', ...customParts(item)].join(''))
}

// Nhãn đọc được để ghi log
function itemLabel (item) {
  if (!item) return '(trống)'
  const text = customParts(item).join('').replace(/§./g, '').trim()
  return (text || item.displayName || item.name).slice(0, 90)
}

// Tên nhiệm vụ cần nhận (đổi bằng FARM_QUEST_NAME nếu cần)
const QUEST_NAME = process.env.FARM_QUEST_NAME || 'Nhiệm vụ | Bí cảnh Hoả Yêu | Hoả Yêu'
const QUEST_KEY = normalizeText(QUEST_NAME)

function createBot (account) {
  if (stopping || account.stopped) return

  const isMain = account === accounts[0]
  const botLog = (...args) => log(`[${account.username}]`, ...args)
  const current = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: account.username,
    version: CONFIG.version,
    auth: 'offline',
    viewDistance: CONFIG.viewDistance,
    // Tắt các phần thư viện mà bot treo máy không dùng
    plugins: {
      particle: false, sound: false, title: false, tablist: false,
      boss_bar: false, scoreboard: false, team: false
    }
  })
  account.bot = current

  let aimPoint = null

  // Dọn thực thể ảo (sét, hologram, quái...) tích tụ trong bot.entities. Bot không cần dò quái nên xoá hết, chỉ giữ người chơi.
  const entityCleaner = setInterval(() => {
    if (!current.entity) return
    const keepIds = new Set([String(current.entity.id)])
    for (const player of Object.values(current.players)) {
      if (player?.entity?.id != null) keepIds.add(String(player.entity.id))
    }
    for (const id of Object.keys(current.entities)) {
      if (!keepIds.has(id)) delete current.entities[id]
    }
  }, 30 * 1000)
  current.once('end', () => clearInterval(entityCleaner))

  const session = new AbortController() // huỷ mọi việc đang chờ khi mất kết nối
  const { signal } = session
  let farming = false
  let checkingPassword = false
  let menuFlow = 0 // >0 khi chính bot đang thao tác menu (để không tự đóng nhầm)
  let flightBusy = false // chống gọi bay chồng
  let nextCheck = 0
  let lastDeath = 0

  const sleep = (ms) => delay(ms, undefined, { signal })

  // Chờ một sự kiện của bot, quá thời gian thì báo lỗi
  function waitFor (event, ms, what) {
    const timeout = AbortSignal.timeout(ms)
    const promise = once(current, event, { signal: AbortSignal.any([signal, timeout]) })
      .catch(err => { throw timeout.aborted ? new Error(`Quá thời gian chờ ${what}`) : err })
    promise.catch(() => {}) // tránh lỗi "unhandled" nếu bước trước đó đã hỏng
    return promise
  }

  async function waitUntil (check, ms, what) {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const value = check()
      if (value) return value
      await sleep(250)
    }
    throw new Error(`Quá thời gian chờ ${what}`)
  }

  function printWindow (window) {
    for (let i = 0; i < window.inventoryStart; i++) {
      const item = window.slots[i]
      if (item && !item.name.includes('glass_pane')) botLog(`    ô ${i + 1}: ${item.name} | ${itemLabel(item)}`)
    }
  }

  // Chờ vật phẩm hiện ra trong menu rồi bấm chuột trái
  async function clickSlot (window, slot, expected, label) {
    let item
    try {
      item = await waitUntil(() => window.slots[slot], 10000, `vật phẩm "${label}"`)
      if (!item.name.includes(expected)) throw new Error(`Ô ${slot + 1} là ${item.name}, không phải ${expected}`)
    } catch (err) {
      botLog('📋 Menu đang mở có:')
      printWindow(window)
      throw err
    }
    await sleep(1000)
    botLog(`🖱️  Chọn ${label} (ô ${slot + 1})`)
    await current.clickWindow(slot, 0, 0)
  }

  // Bấm 1 ô để sang menu kế tiếp. Nếu server chỉ đổi nội dung menu cũ (không mở cửa sổ mới) thì dùng lại menu đang mở.
  async function clickToNextMenu (window, slot, expected, label, what) {
    const opened = waitFor('windowOpen', 6000, what)
    await clickSlot(window, slot, expected, label)
    try {
      const [next] = await opened
      return next
    } catch (err) {
      if (signal.aborted) throw err
      return current.currentWindow ?? window
    }
  }

  // Đóng sạch mọi menu/tab đang mở
  async function dismissAllWindows () {
    for (let i = 0; i < 3 && current.currentWindow; i++) {
      try { current.closeWindow(current.currentWindow) } catch (err) {}
      await sleep(250)
    }
  }

  // Cầm la bàn, chuột phải để mở menu chọn chế độ chơi
  async function openMainMenu () {
    for (let attempt = 1; attempt <= 5; attempt++) {
      await waitUntil(() => current.inventory.slots[36 + SLOT.compass]?.name === 'compass', 30000,
        'la bàn ở ô 5 (kiểm tra xem /login đã thành công chưa)')
      current.setQuickBarSlot(SLOT.compass)
      await sleep(1000)

      const opened = waitFor('windowOpen', 5000, 'menu chọn chế độ chơi')
      botLog(`🧭 Chuột phải la bàn (lần ${attempt})`)
      current.activateItem()
      try {
        const [window] = await opened
        return window
      } catch (err) {
        if (signal.aborted) throw err
        current.deactivateItem()
        await sleep(2000)
      }
    }
    throw new Error('Không mở được menu chọn chế độ chơi')
  }

  // /atq → Nhiệm vụ (trứng rồng). Ô 11 có nhiệm vụ cần nhận = đã nhận rồi, bỏ qua.
  // Chưa có thì tìm nhiệm vụ đó ở ô 15 hoặc 16 và bấm để nhận.
  async function acceptQuest () {
    menuFlow++
    try {
      await dismissAllWindows()
      const opened = waitFor('windowOpen', 15000, 'menu /atq')
      current.chat('/atq')
      const [atqMenu] = await opened
      const questMenu = await clickToNextMenu(atqMenu, SLOT.questEgg, 'egg', 'Nhiệm vụ (trứng rồng)', 'menu nhiệm vụ')
      await waitUntil(() => [SLOT.questActive, ...SLOT.questList].some(i => questMenu.slots[i]), 10000, 'nội dung menu nhiệm vụ')
      await sleep(1500) // chờ các ô nạp đủ

      const active = questMenu.slots[SLOT.questActive]
      botLog(`📜 Ô ${SLOT.questActive + 1}: ${itemLabel(active)}`)
      for (const i of SLOT.questList) botLog(`📜 Ô ${i + 1}: ${itemLabel(questMenu.slots[i])}`)

      if (itemText(active).includes(QUEST_KEY)) {
        botLog('📜 Nhiệm vụ đã nhận rồi (ô 11 đã có), không cần nhận lại')
        return
      }
      const target = SLOT.questList.find(i => itemText(questMenu.slots[i]).includes(QUEST_KEY))
      if (target === undefined) {
        botLog('📋 Menu đang mở có:')
        printWindow(questMenu)
        throw new Error(`Không thấy nhiệm vụ "${QUEST_NAME}" ở ô ${SLOT.questList.map(i => i + 1).join(' hoặc ')}`)
      }
      await clickSlot(questMenu, target, '', `nhận nhiệm vụ (ô ${target + 1})`)
      await sleep(1500)
      botLog('📜 Đã bấm nhận nhiệm vụ')
    } finally {
      menuFlow--
      await dismissAllWindows().catch(() => {})
    }
  }

  // /bicanh → Hỏa Diễm Sơn → nhận nhiệm vụ → cầm vũ khí
  async function enterDungeon () {
    menuFlow++
    try {
      await dismissAllWindows()
      const opened = waitFor('windowOpen', 15000, 'menu /bicanh')
      current.chat('/bicanh')
      const [bicanhMenu] = await opened
      await clickSlot(bicanhMenu, SLOT.hoaDiem, 'magma_cream', '3. Hỏa Diễm Sơn')
      botLog(`⏳ Đợi ${FARM.teleportWaitMs / 1000}s để vào bí cảnh...`)
      await sleep(FARM.teleportWaitMs)
    } finally {
      menuFlow--
      await dismissAllWindows().catch(() => {})
    }

    const p = current.entity?.position
    if (p) botLog(`📍 Đang ở (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`)
    await acceptQuest()

    current.setQuickBarSlot(FARM.weaponSlot)
    const weapon = current.inventory.slots[36 + FARM.weaponSlot]
    if (weapon) botLog(`⚔️  Vũ khí ô ${FARM.weaponSlot + 1}: ${weapon.name}`)
    else botLog(`⚠️  Ô vũ khí (ô ${FARM.weaponSlot + 1}) đang trống!`)
  }

  function atSpot () {
    const p = current.entity?.position
    if (!p || !Number.isFinite(p.x)) return false
    const { spot } = FARM
    return Math.hypot(p.x - (spot.x + 0.5), p.z - (spot.z + 0.5)) <= FARM.tolerance && Math.abs(p.y - spot.y) <= 2
  }

  // ---------- Bay ----------
  // Trạng thái quyền bay do server gửi qua gói abilities (cờ 4 = được phép bay, cờ 2 = đang bay)
  const flight = { mayFly: false, flags: null, active: false, normalGravity: null }

  // Chỉ đọc và ghi log
  current._client.on('abilities', (packet) => {
    flight.mayFly = (packet.flags & 4) !== 0
    if (packet.flags !== flight.flags) {
      flight.flags = packet.flags
      botLog(`✈️  abilities flags=${packet.flags} | được phép bay: ${flight.mayFly ? 'có' : 'chưa'} | ` +
        `đang bay: ${(packet.flags & 2) ? 'có' : 'không'} | tốc độ bay ${packet.flyingSpeed}`)
    }
  })

  // Đặt vận tốc (block/tick) cho bộ vật lý ở tick kế tiếp; va chạm và chạm đất vẫn do bộ vật lý tính
  function setVelocity (x, y, z) {
    const v = current.entity.velocity
    v.x = x
    v.y = y
    v.z = z
  }

  // Bật/tắt bay: tắt/bật trọng lực của bot và báo server. Gói abilities gửi lên server chỉ có 1 byte cờ
  // (2 = đang bay), đúng chuẩn 1.21.10 như client thật.
  function setFlying (on) {
    flight.active = on
    if (on) {
      if (flight.normalGravity == null) flight.normalGravity = current.physics.gravity
      current.physics.gravity = 0
    } else {
      if (flight.normalGravity != null) current.physics.gravity = flight.normalGravity
      flight.normalGravity = null
    }
    if (FARM.sendAbilities) {
      try {
        current._client.write('abilities', { flags: on ? 2 : 0 })
      } catch (err) {
        botLog(`⚠️  Không gửi được gói abilities: ${err.message}`)
      }
    }
    if (!on) current.clearControlStates()
  }

  async function climbTo (targetY) {
    const startedAt = Date.now()
    let bestY = current.entity.position.y
    let bestAt = Date.now()
    while (current.entity.position.y < targetY - 0.5) {
      if (signal.aborted) throw new Error('Mất kết nối')
      const y = current.entity.position.y
      if (y > bestY + 0.5) { bestY = y; bestAt = Date.now() }
      if (Date.now() - bestAt > 4000) throw new Error(`Kẹt khi bay lên ở y=${y.toFixed(1)} (có mái che hoặc server không cho bay)`)
      if (Date.now() - startedAt > 60000) throw new Error('Bay lên quá lâu')
      setVelocity(0, FARM.flyVSpeed, 0)
      await sleep(50)
    }
    setVelocity(0, 0, 0)
  }

  // Bay ngang tới (tx, tz), giữ độ cao quanh FARM.flyY, chậm dần khi tới gần đích
  async function flyHorizontal (tx, tz) {
    const Vec3 = current.entity.position.constructor
    const startedAt = Date.now()
    let settled = 0
    while (true) {
      if (signal.aborted) throw new Error('Mất kết nối')
      const p = current.entity.position
      const dx = tx - p.x
      const dz = tz - p.z
      const dist = Math.hypot(dx, dz)
      if (dist <= 0.4) {
        setVelocity(0, 0, 0)
        if (++settled >= 2) return
      } else {
        settled = 0
        const speed = Math.min(FARM.flySpeed, Math.max(0.03, dist * 0.25))
        const vy = Math.max(-0.3, Math.min(0.3, (FARM.flyY - p.y) * 0.3))
        setVelocity(dx / dist * speed, vy, dz / dist * speed)
        current.lookAt(new Vec3(tx, p.y + 1.62, tz), true).catch(() => {})
      }
      if (Date.now() - startedAt > 120000) {
        if (dist <= FARM.tolerance) return
        throw new Error(`Bay ngang quá lâu, còn cách đích ${dist.toFixed(1)} block`)
      }
      await sleep(50)
    }
  }

  async function descendTo (targetY) {
    const startedAt = Date.now()
    while (!(current.entity.onGround || current.entity.position.y <= targetY + 0.1)) {
      if (signal.aborted) throw new Error('Mất kết nối')
      if (Date.now() - startedAt > 60000) throw new Error('Hạ xuống quá lâu')
      const down = Math.min(FARM.flyVSpeed, Math.max(0.1, (current.entity.position.y - targetY) * 0.2))
      setVelocity(0, -down, 0)
      await sleep(50)
    }
    setVelocity(0, 0, 0)
    const y = current.entity.position.y
    if (Math.abs(y - targetY) > 2) throw new Error(`Đáp xuống y=${y.toFixed(1)}, không phải y=${targetY} (có vật cản bên dưới?)`)
  }

  // Bay từ chỗ đang đứng tới toạ độ chuẩn: lên cao → bay ngang → hạ xuống
  async function flyToSpot () {
    if (flightBusy) return // chống gọi chồng
    flightBusy = true
    try {
      await dismissAllWindows()
      if (!flight.mayFly) botLog('✈️  Chờ server cho phép bay...')
      await waitUntil(() => flight.mayFly, 60000, 'server cho phép bay (abilities cờ 4)')
      try {
        await waitUntil(() => current.entity.onGround, 8000, 'đứng trên đất')
      } catch (err) {
        if (signal.aborted) throw err
        botLog('ℹ️  Chưa chạm đất, vẫn tiến hành bay')
      }
      await sleep(500)
      const { spot } = FARM
      setFlying(true)
      botLog(`✈️  Bay lên y=${FARM.flyY}...`)
      await climbTo(FARM.flyY)
      botLog(`✈️  Bay ngang tới (${spot.x}, ${spot.z})...`)
      await flyHorizontal(spot.x + 0.5, spot.z + 0.5)
      botLog(`✈️  Hạ xuống y=${spot.y}...`)
      await descendTo(spot.y)
      botLog('✈️  Đã đáp xuống toạ độ chuẩn')
    } finally {
      if (flight.active) setFlying(false)
      flightBusy = false
    }
  }

  // Nhìn vào block cố định rồi vung tay (click trái vào không khí) 1 lần
  async function hitOnce () {
    if (current.quickBarSlot !== FARM.weaponSlot) current.setQuickBarSlot(FARM.weaponSlot)
    aimPoint ??= new (current.entity.position.constructor)(FARM.aim.x + 0.5, FARM.aim.y + 0.5, FARM.aim.z + 0.5)
    current.lookAt(aimPoint, true).catch(() => {})
    await sleep(60) // để gói tin hướng nhìn tới server trước cú đánh
    current.swingArm('right')
  }

  async function farmLoop () {
    let lastQuest = Date.now()
    let spotFailures = 0
    while (!signal.aborted) {
      // Đang chuyển server, chết hoặc chưa sẵn sàng thì chờ
      if (!current.physicsEnabled || !current.entity || current.isAlive === false || Date.now() - lastDeath < 4000) {
        await sleep(500)
        continue
      }

      if (FARM.questEveryMs && Date.now() - lastQuest >= FARM.questEveryMs) {
        lastQuest = Date.now()
        try {
          await acceptQuest()
        } catch (err) {
          if (signal.aborted) return
          botLog(`⚠️  Không nhận được nhiệm vụ định kỳ: ${err.message}`)
        }
        continue
      }

      if (Date.now() >= nextCheck) {
        nextCheck = Date.now() + 3000
        if (!atSpot()) {
          const p = current.entity.position
          botLog(`📍 Đang ở (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}), bay tới toạ độ chuẩn...`)
          const far = Math.hypot(p.x - FARM.spot.x, p.z - FARM.spot.z) > 400
          try {
            // Quá xa (có thể đã bị đẩy khỏi bí cảnh) hoặc bay thất bại nhiều lần: vào lại bí cảnh trước
            if (far || spotFailures === 3) await enterDungeon()
            await flyToSpot()
            spotFailures = 0
          } catch (err) {
            if (signal.aborted) return
            if (++spotFailures >= 6) throw new Error(`Không về được toạ độ chuẩn 6 lần liên tiếp: ${err.message}`)
            botLog(`⚠️  Bay về toạ độ lỗi (${spotFailures}/6): ${err.message}`)
            await sleep(3000)
          }
          continue
        }
        spotFailures = 0
      }

      await hitOnce()
      // Cộng thêm 0-60ms ngẫu nhiên: chỉ chậm hơn một chút, không bao giờ nhanh hơn thời gian hồi chiêu
      await sleep(FARM.delayMs - 60 + Math.random() * 60)
    }
  }

  async function joinAndFarm () {
    await sleep(3000)
    // Chỉ /login khi chưa có la bàn ở ô 5 (chưa đăng nhập)
    if (current.inventory.slots[36 + SLOT.compass]?.name === 'compass') {
      botLog('🧭 Đã có la bàn ở ô 5, bỏ qua /login')
    } else {
      botLog('🔑 Đăng nhập...')
      checkingPassword = true
      current.chat(`/login ${account.password}`)
      await sleep(5000)
      checkingPassword = false
    }

    menuFlow++
    let doorSwitched
    try {
      const mainMenu = await openMainMenu()
      // Tìm ống nhòm theo tên, phòng khi server đổi vị trí
      const spyglass = mainMenu.slots.findIndex((item, i) => i < mainMenu.inventoryStart && item?.name === 'spyglass')
      const serverMenuOpened = waitFor('windowOpen', 20000, 'menu chọn máy chủ')
      await clickSlot(mainMenu, spyglass >= 0 ? spyglass : SLOT.rpg, 'spyglass', 'Chế độ RPG')
      const [serverMenu] = await serverMenuOpened

      const doorMenuOpened = waitFor('windowOpen', 20000, 'menu Tu Tiên')
      await clickSlot(serverMenu, SLOT.tuTien, 'head', 'Tu Tiên')
      const [doorMenu] = await doorMenuOpened

      // Phải đăng ký chờ TRƯỚC khi bấm cửa, vì việc chuyển server có thể rất nhanh
      doorSwitched = waitFor('login', 60000, 'chuyển sang máy chủ Tu Tiên')
      await clickSlot(doorMenu, SLOT.door, 'door', 'cánh cửa vào máy chủ')
      await doorSwitched
    } finally {
      menuFlow--
    }
    if (signal.aborted) return

    // Không tự thoát khi nhận thêm sự kiện 'login' nữa (từng gây kick về sảnh); việc bị đẩy ra ngoài
    // được phát hiện bằng kiểm tra toạ độ trong farmLoop.
    botLog('🚪 Đã vào máy chủ Tu Tiên, đợi tải dữ liệu...')
    await sleep(8000)
    await dismissAllWindows()

    await enterDungeon()
    farming = true
    account.failures = 0
    account.cultivatingSince = Date.now()
    botLog('⚔️  Bắt đầu treo máy đánh quái.')
    await farmLoop()
  }

  current.once('spawn', () => {
    botLog('✅ Đã vào sảnh')
    joinAndFarm().catch(err => {
      if (signal.aborted) return
      botLog(`❌ ${err.message}`)
      current.quit()
    })
  })

  // Không đi lại trong lúc proxy đang chuyển server, tránh bị kick
  current._client.on('start_configuration', () => { current.physicsEnabled = false })
  current.on('login', () => {
    current.physicsEnabled = true
    // Thư viện giữ lại 1024 tin chat gần nhất (chỉ để báo cáo người chơi), bot không cần
    const history = current._client._lastChatHistory
    if (history) {
      history.capacity = 0
      history.length = 0
    }
  })

  current.on('resourcePack', () => current.acceptResourcePack())

  // Đang farm mà tự mở menu lạ (server đẩy tab, thông báo...) thì đóng lại
  current.on('windowOpen', (window) => {
    if (!farming || menuFlow > 0) return
    botLog('🗑️  Có menu lạ vừa mở, đóng lại')
    setTimeout(() => { try { current.closeWindow(window) } catch (err) {} }, 300)
  })

  // Chết: sau khi hồi sinh, vòng lặp sẽ thấy lệch toạ độ và tự bay lại (không gọi chồng nhờ flightBusy)
  current.on('death', () => {
    if (!farming) return
    botLog('💀 Bot chết, sẽ bay lại toạ độ chuẩn sau khi hồi sinh...')
    lastDeath = Date.now()
    nextCheck = 0
  })

  function stopIfWrongPassword (text) {
    if (!/sai mật khẩu|mật khẩu (không đúng|không chính xác|sai)|(wrong|incorrect) password/i.test(text.normalize('NFC'))) return
    botLog('⛔ Server báo sai mật khẩu. Dừng tài khoản này để tránh bị khoá. Hãy kiểm tra lại mật khẩu.')
    account.stopped = true
    current.quit()
    if (accounts.every(a => a.stopped)) input.close()
  }

  current.on('messagestr', (message) => {
    // Khi đã treo máy, chỉ in chat của tài khoản đầu tiên cho đỡ lặp
    if (isMain || !farming) botLog(`💬 ${message}`)
    if (checkingPassword) stopIfWrongPassword(message)
  })

  current.on('kicked', (reason) => {
    const text = typeof reason === 'string' ? reason : JSON.stringify(reason)
    botLog(`👢 Bị kick: ${text}`)
    if (checkingPassword) stopIfWrongPassword(text)
  })

  current.on('error', (err) => botLog(`❗ Lỗi: ${err.message}`))

  // Chỉ kết nối lại ở đây (sự kiện 'end' luôn chạy sau lỗi/kick) để không tạo 2 bot
  current.once('end', (reason) => {
    session.abort()
    current.removeAllListeners()
    current.on('error', () => {}) // Giữ lại để tránh crash nếu socket ném lỗi muộn sau khi đóng
    current._client?.on('error', () => {})
    account.bot = null
    account.cultivatingSince = null
    if (stopping || account.stopped) return
    // Mỗi tài khoản lệch nhau 10s để không vào lại cùng lúc
    const seconds = Math.min(15 * 2 ** account.failures, 300) + 10 * accounts.indexOf(account)
    account.failures++
    botLog(`🔁 Mất kết nối (${reason}). Thử lại sau ${seconds}s...`)
    setTimeout(() => createBot(account), seconds * 1000)
  })
}

// Gõ vào cửa sổ chạy bot: "/lenh" gửi bằng tài khoản đầu, "TenTaiKhoan: /lenh" gửi bằng tài khoản đó
const input = readline.createInterface({ input: process.stdin })
input.on('line', (line) => {
  const match = line.trim().match(/^(\w+):\s*(.+)$/)
  const account = match ? accounts.find(a => a.username.toLowerCase() === match[1].toLowerCase()) : accounts[0]
  const text = match ? match[2] : line.trim()
  if (text && account?.bot?.entity && account.bot.physicsEnabled) {
    account.bot.chat(text)
  }
})

function shutdown () {
  log('👋 Tắt bot')
  stopping = true
  for (const account of accounts) {
    try { account.bot?.quit() } catch (err) {}
  }
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

const toMB = (bytes) => Math.round(bytes / 1024 / 1024)
const count = (object) => Object.keys(object || {}).length

let lastCpu = process.cpuUsage()
let lastCpuAt = performance.now()

// Báo RAM, CPU mỗi 5 phút
setInterval(() => {
  const memory = process.memoryUsage()
  const cpu = process.cpuUsage(lastCpu)
  const vcpu = (cpu.user + cpu.system) / 1000 / (performance.now() - lastCpuAt)
  lastCpu = process.cpuUsage()
  lastCpuAt = performance.now()
  log(`📊 RAM ${toMB(memory.rss)} MB | heap ${toMB(memory.heapUsed)} MB | ngoài heap ${toMB(memory.external)} MB | ` +
    `CPU ${vcpu.toFixed(3)} vCPU`)
  for (const { username, bot } of accounts) {
    if (!bot?._client) continue
    const p = bot.entity?.position
    log(`📊 [${username}] vị trí ${p ? `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}` : '?'} | ` +
      `người chơi ${count(bot.players)} | chunk ${bot.world?.getColumns?.().length ?? 0}`)
  }
}, 5 * 60 * 1000).unref()

// Phòng sập vì đầy bộ nhớ: cho bot treo máy lâu nhất vào lại, tối đa 10 phút một lần
let lastRecycle = 0
setInterval(() => {
  const heap = toMB(process.memoryUsage().heapUsed)
  if (heap < RECYCLE_HEAP_MB || Date.now() - lastRecycle < 10 * 60 * 1000) return
  const oldest = accounts
    .filter(a => a.cultivatingSince && a.bot)
    .sort((a, b) => a.cultivatingSince - b.cultivatingSince)[0]
  if (!oldest) return
  lastRecycle = Date.now()
  log(`♻️  Heap ${heap} MB, cho ${oldest.username} vào lại để giải phóng bộ nhớ`)
  oldest.cultivatingSince = null
  oldest.bot.quit()
}, 60 * 1000).unref()

let libVersion = '?'
try { libVersion = require('mineflayer/package.json').version } catch (err) {}
const { spot, aim } = FARM
log(`▶️  Chạy ${accounts.length} tài khoản: ${accounts.map(a => a.username).join(', ')}`)
log(`🎯 Đứng ${spot.x} ${spot.y} ${spot.z}, nhìn block ${aim.x} ${aim.y} ${aim.z}, ` +
  `click ô ${FARM.weaponSlot + 1} mỗi ${FARM.delayMs}ms, bay ở y=${FARM.flyY} (mineflayer ${libVersion})`)
accounts.forEach((account, i) => setTimeout(() => createBot(account), i * START_GAP * 1000))
