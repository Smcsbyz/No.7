/* =========================================================
   第七病室 · 全景心理恐怖问卷（Day 1 - Day 7）
   ---------------------------------------------------------
   结构：章节制。
     新游戏 = Prologue 旁白 → 全黑过场「第 1 天」→ 护士交班 → 问卷
     每一天 = { dayTitle + 环境类 + 护士交班台词 + 若干题目 }
     答完当天最后一题 → 黑屏「第 X 天结束 / 熄灯」→ 2 秒
       → 全黑过场「第 X+1 天」→ 3 秒后淡出 → 次日交班
     第七天最后一题的选项带 action:'stay' | 'wake' → 直接进结局

   你可以改的地方：
   ① days      —— 七天的台词与题目（每天可带自己的 envClass）
   ② endings   —— 两种结局的标题与正文
   ③ CONFIG    —— 切题延时、打字速度、各天惊吓概率等

   视角是一间"盒子"，不是一条横线：
     水平：0 左（窗）｜ 1 中（病床 / 问卷）｜ 2 右（门）   → #horizontal-scroll 原生横向滚动
     垂直：抬头 → scrollTop 0（天花板从屏幕顶端压下来）  → #scroll-container 原生纵向滚动
     落回 → scrollTop 一屏高（病房）；左右轴完全不受影响。
   平移全部交给浏览器合成器：JS 只调用 scrollTo()，
   不写 transform、不做 JS 动画；scroll 事件把位置读回状态。
   抬头时水平位置强制归回中间，落回时停在中间。

   全局接口（控制台可直接调用）：
   HORROR.lookAt("left" | "center" | "right" | "up" | "down" | 0 | 1 | 2 | 3)
   HORROR.lookUp() / HORROR.lookDown()
   HORROR.switchView("left" | "right")
   HORROR.forceLook("right", 1000)   强制转头，duration 后自动回中间
   HORROR.toggleLights()             拉一下灯绳（关灯 / 开灯）
   HORROR.setLights(true)            true = 关灯
   HORROR.triggerScare("left_sound" | "right_ghost" | "door_creak")
   HORROR.triggerAnomaly("left" | "right" | "up")   起一桩异象（不传则随机方位）
   HORROR.clearAnomaly()                   消除当前异象并停掉逼近倒计时
   HORROR.triggerComa()                    直接昏迷一次（调试结局分支用）
   HORROR.getAnomalyState()                昏迷次数 / 方位 / 等级 / 是否活跃
   HORROR.registerScare("my_scare", fn)   注册自定义惊吓
   HORROR.showDayTransition(3)             黑屏浮出「第 3 天」，返回 Promise
   HORROR.beginDay(3)                      先过场，再进第 3 天交班
   HORROR.gotoDay(4)                       跳到第 4 天（1 起，跳过过场）
   HORROR.nextDay()                        直接进下一天（跳过过场）
   HORROR.finish("stay" | "wake")          直接放结局
   HORROR.getState()                       当前天数 / 题号 / 记录 / 灯光
   ========================================================= */

/* =========================================================
   0. 存档：固定 key，避免和其他游戏抢 localStorage
   ---------------------------------------------------------
   只存"回到病房继续玩"所需的最小数据：
   天数 / 当天题号 / 昏迷次数 / 隐藏数值 / 已答题记录。
   当前视角、灯、异象、对话进度都不存 —— 读档时场景统一复位，
   不重播护士交班，直接从问卷那一题开始。
   ========================================================= */
const SAVE_KEY = "hwu_questionnaire_save_v1";

/* =========================================================
   0.1 配置
   ========================================================= */
const CONFIG = {
  answerDelay: 950,          // 熄灯的那一题：点完到换题，留给房间暗下去
  /* Day2 最后一题是剧本熄灯：必须让玩家真的看见房间暗下去，
     所以比普通熄灯多留一段，再交给黑幕过场。 */
  day2FinalLightsOffHoldMs: 2200,
  /* ---------------------------------------------------------
     切题过渡：淡出 → 换内容 → 淡入。
     ⚠️ quizFadeOutMs 必须与 style.css 里 #question-content 的
        transition-duration 完全一致（0.25s）。淡的只是屏幕内容，
        iPad 外壳（.card）全程常驻。这条数字只用于"什么时候开始
        换内容"，改 CSS 不改这里，淡出还没播完就会换字，能看到硬跳。
     --------------------------------------------------------- */
  quizFadeOutMs: 250,        // 内容淡出时长（对齐 #question-content 的 transition）
  quizHoldMs: 420,           // 没有特效的题：点完到换内容，短一点更跟手
  /* ---------------------------------------------------------
     异象 / 熄灯调度（见 6.5 节 Anomaly Director）
     ---------------------------------------------------------
     旧的"每答完一题掷骰子从池子里抽 left_sound / right_ghost"
     和"题目里写死 scare"这两套都拆了：
       · 每答完一题问一次调度器，由它决定要不要起一桩；
       · 当天配额在 startDay 里就抽好，抽完不再重复；
       · 两桩之间硬性间隔 5 秒 —— 不是概率，是闸门，时间不到
         就算骰子掷中也不发。
     --------------------------------------------------------- */
  anomalyChancePerAnswer: 0.4,   // 单题触发概率（配额不够时会被强制提前）
  anomalyMinGapMs: 5000,         // 两桩异象之间的最小间隔：硬闸门
  lightsOffChancePerAnswer: 0.25,// 单题熄灯概率（当天额度最多 2 次，抽中即用掉 1 次）
  ghostDuration: 2600,       // 异象可见时长：覆盖"转到位 + 停留"
  forceLookDuration: 2500,   // 强制转头在位停留时长（不含来回各一段原生滚动）
  /* 下面两个只是节奏等待时间，不是动画时长：
     平滑滚动由浏览器合成器执行，JS 不驱动任何 transform / transition。 */
  forceTurnMs: 420,          // 等一次原生平滑滚动大致到位
  viewSwitchMs: 420,         // 手动平移锁：连点只滑一次，约等于原生滚动时长
  pullDelay: 150,            // 拉绳下拉到底后再切灯
  pullAnim: 420,             // 与 CSS 的 pullDown 时长对齐
  interludeMs: 2000,         // 「第 X 天 结束」黑屏停留时长
  interludeFadeMs: 600,      // 与 css/desktop.css 里 .interlude 的 opacity 0.6s 对齐
  /* 新的一天：黑屏后浮出「第 X 天」，停留 3 秒，再等 1 秒淡出 */
  dayTransitionHoldMs: 3000,
  dayTransitionFadeMs: 1000, // 与 CSS #day-transition-overlay 的 opacity 1s 对齐

  /* 心电图对话：改为玩家点击推进，没有自动间隔、没有自动关屏。
     fadeMs 必须和 style.css 里 #dialog-screen 的 opacity 0.5s 一致。 */
  dialogCharMs: 45,          // 打字机：每个字间隔（rAF 按真实时间推进）
  dialogFadeMs: 500,         // 关屏淡出时长，和 CSS 对齐

  /* 眨眼：第 3 天解锁。
     时长必须和 style.css 里 .eyelid 的 0.1s / 0.11s 对齐 ——
     两边差太多会出现"眼睛已经睁开了，屏幕还黑着"的错位感。 */
  blinkMinDay: 3,
  /* 眼皮节奏：落下 → 全黑停留 → 抬起 ≈ 0.51s。
     ⚠️ blinkCloseMs / blinkOpenMs 必须和 style.css 里
        .eyelid 的 transition-duration（0.14s / 0.24s）一致：
        JS 靠这两个数字决定"什么时候睁眼、什么时候解锁"，
        CSS 慢一点就会出现"眼睛还没睁开、按钮已经能点了"。 */
  blinkCloseMs: 140,         // 眼皮落下
  blinkHoldMs: 130,          // 全黑停留（不留这一下，肉眼只会觉得"闪了一下"）
  blinkOpenMs: 240,          // 眼皮抬起
  blinkRecurMs: 0,           // 默认关掉"眨眼后异象再回来"：必须做到眨眼后彻底安静
  blinkNoteMs: 1500,         // 眨眼后那句旁白停留多久

  /* 异象逼近：不再自动转头，玩家自己找、自己眨。
     阶段 1 = 立刻；阶段 2 = 5 秒；阶段 3 = 10 秒；强制昏迷 = 15 秒。
     三个时间点各用一个 setTimeout，全放进 anomalyTimers 数组统一管理。 */
  anomalyStepMs: 5000,       // 每级之间的间隔
  anomalyComaMs: 15000,      // 从触发到强制昏迷的总时长
  tabletShadowMs: 3000,      // 平板黑影：点完立刻出现，3 秒内不眨眼直接昏迷
  comaDelayMs: 1000,         // 仅用于 3 级耳鸣音效的拖尾长度
  comaScreenMs: 2100,        // 昏迷黑屏停留（含淡入淡出）
  anomalyCueMs: 1400,        // 方位边缘暗红提示的一次呼吸周期

  /* 物品独白：点场景里的物件后，底部字幕停留多久 */
  subtitleMs: 3000,

  /* 第 7 天：背景心跳每答一题加一档，逐档变大、变急 */
  heartbeatBaseMs: 1060,     // 第 1 题时的心跳间隔
  heartbeatMinMs: 620,       // 第 10 题时的心跳间隔
  /* 常驻心电图 ECG：每答一题音量 +0.15（原来只靠 0.05 的底噪，
     玩家根本听不出"越来越响"），封顶 0.8；倍速也跟着爬，
     让它不只是变响，还明显变急。 */
  day7EcgStep: 0.15,
  day7EcgMax: 0.8,
  day7EcgRateStep: 0.04,
  day7EcgRateMax: 1.45,
  /* 旁观者：每答一题多站一个，最多七个（远 2 / 中 3 / 近 2） */
  watcherMax: 7,

  /* 结局：过场停顿 + 逐行打字机 */
  endingHoldMs: 2000,        // 进结局的黑屏停留（intro:"black" 时用 1200ms，见 showEnding）
  endingFlashMs: 800,        // 白光遮罩淡入 / 淡出（与 CSS .ending-flash 的 0.8s 对齐）
  endingRedFadeMs: 1200,     // 红光遮罩淡出（与 CSS .ending-flash--red 的 1.2s 对齐）
  /* 正文里的 fx 演出：遮罩推到全屏后停多久再退。
     第 7 句（推门 / 切病房）之前用，所以要够长 —— 让玩家看清
     "白了"或"红了"，但别长到像卡住。 */
  endingCueHoldMs: 1600,
  /* 与护士对话同一套 typeWriter，只是刻意放慢：
     80ms/字 + 1000ms 行间停顿，让结局像有人一个字一个字敲出来。 */
  endingCharMs: 80,
  endingLineGapMs: 1000,

  /* 音频：每个音效 5 个 Audio 实例轮询；打字机最快 45ms 一次 */
  soundPoolSize: 5,
  soundTypeMs: 45
};

/* =========================================================
   0.15 全局定时器登记表（cleanSlate 的地基）
   ---------------------------------------------------------
   以前"清理定时器"靠每个模块自己记数组：flowTimers / scareTimers /
   anomalyTimers / blinkTimers / comaTimers / pullTimers …
   只要有一处忘了登记（比如某个 setTimeout 直接写在函数体里），
   它就会跨天活着，在第二天的黑屏里响一声 —— 这就是事件错位的根。

   这里把 window.setTimeout / setInterval 整体包一层：
   所有定时器默认登记进 liveTimers，谁都不用再记得 push 数组。
   cleanSlate() 调 clearLiveTimers() 时，整个页面没有任何一根
   定时器能活下来，包括将来新写的代码。

   ⚠️ 只包裹 setTimeout / setInterval，不碰 requestAnimationFrame：
      打字机与结局用 rAF 推进，它们由 resetDialog / endingRun 令牌取消。
   ========================================================= */
const liveTimers = new Set();
const nativeSetTimeout = window.setTimeout.bind(window);
const nativeClearTimeout = window.clearTimeout.bind(window);
const nativeSetInterval = window.setInterval.bind(window);
const nativeClearInterval = window.clearInterval.bind(window);

window.setTimeout = function (handler, delay) {
  const args = Array.prototype.slice.call(arguments, 2);
  let id = 0;

  id = nativeSetTimeout(function () {
    /* 先出表再执行：回调里再排的新定时器不会被这一根牵连 */
    liveTimers.delete(id);
    if (typeof handler === "function") {
      handler.apply(window, args);
    } else if (typeof handler === "string") {
      window.eval(handler);
    }
  }, delay);

  liveTimers.add(id);
  return id;
};

window.clearTimeout = function (id) {
  liveTimers.delete(id);
  return nativeClearTimeout(id);
};

window.setInterval = function (handler, delay) {
  const args = Array.prototype.slice.call(arguments, 2);
  const id = nativeSetInterval(function () {
    if (typeof handler === "function") {
      handler.apply(window, args);
    } else if (typeof handler === "string") {
      window.eval(handler);
    }
  }, delay);

  liveTimers.add(id);
  return id;
};

window.clearInterval = function (id) {
  liveTimers.delete(id);
  return nativeClearInterval(id);
};

/* 一次掐掉页面上所有还在排队的定时器。
   用原生 clear 逐个清：Set 里可能混着 timeout 与 interval 两种 id，
   两个都调一遍最省事（对不存在的 id 是空操作）。 */
function clearLiveTimers() {
  liveTimers.forEach(function (id) {
    nativeClearTimeout(id);
    nativeClearInterval(id);
  });
  liveTimers.clear();
}

/* =========================================================
   0.2 音频管理：预加载 + new Audio() 实例池
   ---------------------------------------------------------
   所有音效都在启动时按 sounds 字典建好 5 个 Audio 实例并
   load()，首次播放不再等网络。播放按 key 独立轮询：
   打字机的高频连击不会抢同一个实例，click / switch 等也
   不会互相顶掉。type.mp3 本身有 20 秒，按 duration 截断，
   只取一下敲击；ecg / clock_tick 作为 BGM 才整段循环。

   目录是项目里实际存在的 assert/audio/（不是 assets/）。
   click 与 switch 没有独立文件，复用敲金属 / 门轴的素材，
   通过短时长 + 速率调成确认音与灯绳音。
   ========================================================= */
const AUDIO_DIR = "assert/audio/";

const sounds = {
  type: AUDIO_DIR + "type.mp3",
  ecg: AUDIO_DIR + "ecg_beep.mp3",
  knockGlass: AUDIO_DIR + "knock_glass.mp3",
  clockTick: AUDIO_DIR + "clock_tick.mp3",
  clockCrash: AUDIO_DIR + "clock_crash.mp3",
  knockMetal: AUDIO_DIR + "knock_metal.mp3",
  doorCreak: AUDIO_DIR + "knock_door_creak.mp3"
  /* ---------------------------------------------------------
     ⚠️ 这里原来还挂着两条 UI 音效：
          click:  knock_metal.mp3        （敲金属）
          switch: knock_door_creak.mp3   （门轴）
        于是每答一题都像有人在敲铁柜，每拉一次灯绳都像有人推门 ——
        "Day 2 有敲门声 / 开门声"就是这两条借来的素材。
     现在 UI 反馈一律由 playUiTick() 现场合成，
     这两个文件只留给真正的惊吓事件（left_sound / right_ghost /
     door_creak），任何一天都不会再被 UI 误借。
     --------------------------------------------------------- */
};

/* 每个 key 一张池，cursor 各走各的 —— 共用一个 index 会让
   打字机把 click 的音频也一起跳过去，高频时更容易撞车。 */
const audioPool = {};
const audioCursor = {};
const audioPlayCount = {};
const audioLastAt = {};
const audioCutTimer = {};
let soundToken = 0;

let audioUnlocked = false;
let bgmAudio = null;
let bgmPending = null;

/* 一天的"附加" BGM：这里现在整天留空。
   钟表声已经从这张按天重建的表里独立出去，改成常驻 bgmClock（见 0.215）：
   Day 3 起一直循环，Day 1/2 静音；黑屏过场刻意不停（用户指定演出），结局真停。
   心电图同样不在这里 —— 它是常驻的独立实例（见下面 0.21），
   不随 BGM_BY_DAY 启停，只有黑屏与结局能让它闭嘴。
   ⚠️ 若给这里重新挂 clockTick，会和 bgmClock 叠成双份滴答，别这么做。 */
const BGM_BY_DAY = {
  1: null,
  2: null,
  3: null,
  4: null,
  /* 第 5-7 天不再另起一份 ecg：常驻 bgmEcg 已经在循环同一段 mp3，
     两份同时放会拍频（听起来像回声 / 重拍），也违背"心电图用独立实例"的初衷。
     这三天的"加档"改成调常驻实例的速率，见下面的 ECG_RATE_BY_DAY。 */
  5: null,
  6: null,
  7: null
};

/* =========================================================
   0.21 常驻心电图 BGM（ecg_beep.mp3）
   ---------------------------------------------------------
   与其它音频彻底分家：
     ① 不进 audioPool —— 惊吓音效是 5 个槽轮询，打一次敲击就会
        把槽复用掉，心电图放在池里必然被掐；
     ② 不复用 bgmAudio —— 那个实例是按天重建的（第 3/4 天的钟表声），
        stopBgm 的淡出会顺手把它一起收掉。
   所以它自己一个 Audio，loop 常开，音量压到 0.05：
   它只是一层"隐隐约约"的底噪 —— 要稍加留意才听得见，
   绝不抢敲击、耳语、点击音与打字机。
   想再退一档可用 0.03；再往上到 0.1 就会开始盖过打字机。

   生命周期只有一个开关：白天进病房 → play；黑屏过场 / 结局 → stop。
   停止是"真停"：pause + currentTime=0 + 倍速回 1，不是把音量拧小。
   ========================================================= */
const ECG_BGM_VOLUME = 0.05;
const ECG_SRC = sounds.ecg;

const bgmEcg = new Audio(ECG_SRC);
bgmEcg.loop = true;
/* 首屏不下载任何音频：交互前浏览器本来就不许出声，
   提前缓冲只会和 CSS/JS 抢带宽。改为首次点击后 warmAudio() 再 load。 */
bgmEcg.preload = "none";
bgmEcg.volume = ECG_BGM_VOLUME;

/* 第 5 天起心跳略微变调（原本挂在 BGM_BY_DAY 上的那份 ecg），
   现在只调常驻实例的速率，音量仍是 0.05，不额外加响。 */
const ECG_RATE_BY_DAY = { 5: 0.94, 6: 1.05, 7: 1.12 };

let ecgBgmWanted = false;     // 当前是否"应该"在响（跨过自动播放拦截用）
let ecgBgmRate = 1;           // 记住这一天的速率，解锁后原样接上
let ecgBgmRetryBound = false; // 一次性手势重试只绑一次

/* 播放：被浏览器拦下不算错，记下意愿，等第一次真实点击再补上 */
function playEcgBgm(dayNumber) {
  if (Number.isFinite(dayNumber)) ecgBgmRate = ECG_RATE_BY_DAY[dayNumber] || 1;
  ecgBgmWanted = true;

  /* 倍速先落位：自动播放还没解锁时也要让调试读数 / 后续抢答
     看到当天的真实节奏，等 unlock 后直接 play 就行。 */
  bgmEcg.playbackRate = ecgBgmRate;

  if (!audioUnlocked) {
    bindEcgBgmRetry();
    return;
  }

  bgmEcg.volume = ECG_BGM_VOLUME;

  const promise = bgmEcg.play();
  if (promise && typeof promise.catch === "function") {
    promise.catch((err) => {
      console.warn("心电图播放被拦截", err);
      bindEcgBgmRetry();
    });
  }
}

/* 停止：黑屏 / 结局专用。必须 pause + 归零，光调音量等于没停 */
function stopEcgBgm() {
  ecgBgmWanted = false;
  try {
    bgmEcg.pause();
  } catch (e) {
    /* readyState=0 时个别内核会抛，忽略 */
  }
  try {
    bgmEcg.currentTime = 0;
  } catch (e) {
    /* 元数据没到就跳过，下一次 play 会重新定位 */
  }
  bgmEcg.playbackRate = 1;
  bgmEcg.volume = ECG_BGM_VOLUME;
}

/* ---------- 第 7 天：每答一题把心电图拧大一档 ----------
   原来 ECG 从头到尾都是 0.05，真正渐进的只有后来合成的那两声心跳，
   玩家听不出"心电图在逼近"。现在常驻实例也跟着题数走：
     第 1 题 0.05 + 0.15 = 0.20，第 2 题 0.35 …… 第 5 题起封顶 0.8。
   倍速同步从 1.12 爬到 1.45，配合心跳间隔 1060→620ms，
   听觉上就是"越来越响、越来越急"。

   ⚠️ 用题号反推而不是无条件 +=，是为了幂等：
   换题 / 重渲染 / 调试重复调用同一题，音量不会又跳一档；
   换天时 playEcgBgm(day) 会把音量和倍速一起复位。 */
function increaseDay7Tension(level) {
  const n = clampHeartbeatLevel(
    Number.isFinite(Number(level)) ? Number(level) : state.heartbeatLevel || 1
  );
  const day = currentDay();
  if (!day || day.day !== 7) return;

  const target = Math.min(
    ECG_BGM_VOLUME + CONFIG.day7EcgStep * n,
    CONFIG.day7EcgMax
  );
  if (bgmEcg.volume < target) bgmEcg.volume = target;

  ecgBgmRate = Math.min(
    (ECG_RATE_BY_DAY[7] || 1) + CONFIG.day7EcgRateStep * (n - 1),
    CONFIG.day7EcgRateMax
  );
  bgmEcg.playbackRate = ecgBgmRate;
}

/* 自动播放被拦时的补救：等玩家第一次碰屏幕/按键，把该响的接上 */
function bindEcgBgmRetry() {
  if (ecgBgmRetryBound) return;
  ecgBgmRetryBound = true;

  const retry = () => {
    document.removeEventListener("pointerdown", retry, true);
    document.removeEventListener("keydown", retry, true);
    document.removeEventListener("touchstart", retry, true);
    ecgBgmRetryBound = false;
    if (ecgBgmWanted) playEcgBgm();
  };

  document.addEventListener("pointerdown", retry, true);
  document.addEventListener("keydown", retry, true);
  document.addEventListener("touchstart", retry, { capture: true, passive: true });
}

/* =========================================================
   0.215 常驻钟表声（clock_tick.mp3）
   ---------------------------------------------------------
   从第 3 天起一直循环的底噪，Day 1 / Day 2 必须完全静音。
   · 独立 Audio 实例 bgmClock —— 不进 audioPool，也不复用
     bgmAudio / bgmEcg / bgmEnding。音效池会被敲击和打字机抢槽，
     按天重建的 bgmAudio 会在 stopBgm 的淡出里被顺手收掉。
   · volume = 0.08 —— 比心电图(0.05)只高一档，绝不能盖过打字机。
   · loop = true —— 滴答本身就是循环素材，不需要按天换速率。
   生命周期：进病房 → play；Day1/2 → 静音；结局 → 真停
   （pause + currentTime=0），不是把音量拧小。
   ⚠️ 黑屏过场（cutToBlack / showInterlude / showDayTransition / cleanSlate）
   刻意不 stopClockBgm —— 黑屏底下继续滴答是用户指定保留的演出效果。

   资源目录是项目里真实存在的 assert/audio/（不是 assets/）。
   ========================================================= */
const CLOCK_BGM_VOLUME = 0.08;
const CLOCK_BGM_SRC = AUDIO_DIR + "clock_tick.mp3";

const bgmClock = new Audio(CLOCK_BGM_SRC);
bgmClock.loop = true;
bgmClock.preload = "none";  // 同心电图：首次交互后才 load，见 warmAudio()
bgmClock.volume = CLOCK_BGM_VOLUME;

let clockBgmWanted = false;     // 当前是否"应该"在响（跨过自动播放拦截用）
let clockBgmRetryBound = false; // 一次性手势重试只绑一次

function playClockBgm() {
  clockBgmWanted = true;

  if (!audioUnlocked) {
    bindClockBgmRetry();
    return;
  }

  bgmClock.volume = CLOCK_BGM_VOLUME;
  const promise = bgmClock.play();
  if (promise && typeof promise.catch === "function") {
    promise.catch((err) => {
      console.warn("钟表声播放被拦截", err);
      bindClockBgmRetry();
    });
  }
}

function stopClockBgm() {
  clockBgmWanted = false;
  try {
    bgmClock.pause();
  } catch (e) {
    /* readyState=0 时个别内核会抛，忽略 */
  }
  try {
    bgmClock.currentTime = 0;
  } catch (e) {
    /* 元数据没到就跳过，下一次 play 会从头起 */
  }
  bgmClock.volume = CLOCK_BGM_VOLUME;
}

/* 自动播放被拦时，等玩家第一次真实点击/按键把钟表声接上 */
function bindClockBgmRetry() {
  if (clockBgmRetryBound) return;
  clockBgmRetryBound = true;

  const retry = () => {
    document.removeEventListener("pointerdown", retry, true);
    document.removeEventListener("keydown", retry, true);
    document.removeEventListener("touchstart", retry, true);
    clockBgmRetryBound = false;
    if (clockBgmWanted) playClockBgm();
  };

  document.addEventListener("pointerdown", retry, true);
  document.addEventListener("keydown", retry, true);
  document.addEventListener("touchstart", retry, { capture: true, passive: true });
}

/* =========================================================
   0.22 结局 BGM（ending_theme.mp3）
   ---------------------------------------------------------
   只服务结局 A「无尽悔恨」与 B「轮回梦魇」：
     · 独立 Audio 实例 —— 不进 audioPool（池子会被敲击、打字机抢槽），
       也不复用 bgmEcg（那是白天常驻的心跳）/ bgmAudio（按天建的钟表）；
     · loop = true —— 结局字幕逐行浮现，短的 BGM 会断在半句上；
     · volume = 0.5 —— 结局没有别的底噪，可以比白天响一档。
   结局 C（脑死亡）不播这首，只留心电图长鸣（playBraindeadBeep 的合成音）。

   加载时机：这文件 1.8MB，绝不能占首屏带宽（脚本一执行就 load 会让
   网页文字/样式排队等它）。改为首次交互后由 warmAudio() 延后 1.2s
   再 load：那时页面早已可交互，玩家离结局还有整整七天的题要答，
   缓冲时间绰绰有余；同时保留 auto + load()，进结局时不会空窗。
   ========================================================= */
const ENDING_BGM_VOLUME = 0.5;
const ENDING_BGM_SRC = AUDIO_DIR + "ending_theme.mp3";

const bgmEnding = new Audio(ENDING_BGM_SRC);
bgmEnding.loop = true;
bgmEnding.preload = "none";
bgmEnding.volume = ENDING_BGM_VOLUME;

let endingBgmWanted = false;      // 是否"应该"在响（自动播放被拦时保留意愿）
let endingBgmRetryBound = false;  // 一次性手势重试只绑一次

function playEndingBgm() {
  endingBgmWanted = true;

  if (!audioUnlocked) {
    bindEndingBgmRetry();
    return;
  }
  /* 已经在放就不重头来：同一个结局里被调用两次也不会有断点 */
  if (!bgmEnding.paused) return;

  /* 只有元数据到了才写 currentTime：
     readyState 0 时写它会让元素进入 pending seek，
     随后的 play() 要等这个 seek 完成才真正出声。 */
  if (bgmEnding.readyState > 0) {
    try {
      bgmEnding.currentTime = 0;
    } catch (e) {
      /* 极端情况下仍不可写：play() 会从头起 */
    }
  }
  bgmEnding.volume = ENDING_BGM_VOLUME;

  const promise = bgmEnding.play();
  if (promise && typeof promise.catch === "function") {
    promise.catch((err) => {
      console.warn("结局BGM被拦截", err);
      bindEndingBgmRetry();
    });
  }
}

function stopEndingBgm() {
  endingBgmWanted = false;
  try {
    bgmEnding.pause();
  } catch (e) {
    /* readyState=0 时个别内核会抛，忽略 */
  }
  try {
    bgmEnding.currentTime = 0;
  } catch (e) {
    /* 元数据没到就跳过 */
  }
  bgmEnding.volume = ENDING_BGM_VOLUME;
}

function bindEndingBgmRetry() {
  if (endingBgmRetryBound) return;
  endingBgmRetryBound = true;

  const retry = () => {
    document.removeEventListener("pointerdown", retry, true);
    document.removeEventListener("keydown", retry, true);
    document.removeEventListener("touchstart", retry, true);
    endingBgmRetryBound = false;
    if (endingBgmWanted) playEndingBgm();
  };

  document.addEventListener("pointerdown", retry, true);
  document.addEventListener("keydown", retry, true);
  document.addEventListener("touchstart", retry, { capture: true, passive: true });
}

const clampAudioVolume = (v) => Math.max(0, Math.min(1, Number(v) || 0));

/* 启动时只建空池，不下载：preload=none 的 Audio 元素不会发网络请求。
   真正 load() 放到首次交互的 warmAudio()，避免首屏 3.5MB 音频
   和 HTML/CSS/JS 抢带宽 —— 交互前浏览器本来也不许出声。 */
function preloadAudio() {
  Object.keys(sounds).forEach((key) => {
    if (audioPool[key]) return;

    const pool = [];
    for (let i = 0; i < CONFIG.soundPoolSize; i += 1) {
      const audio = new Audio(sounds[key]);
      audio.preload = "none";
      pool.push(audio);
    }
    audioPool[key] = pool;
    audioCursor[key] = 0;
    audioPlayCount[key] = 0;
    audioLastAt[key] = 0;
  });
}

/* 首次交互后分批缓冲音频：先把马上要用的短音效 load 掉，
   结局曲这种大文件再延后一点，错开打字机的第一批请求。 */
function warmAudio() {
  preloadAudio();
  Object.keys(audioPool).forEach((key) => {
    audioPool[key].forEach((audio) => {
      if (audio.preload !== "auto") {
        audio.preload = "auto";
        audio.load();
      }
    });
  });

  [bgmEcg, bgmClock].forEach((audio) => {
    if (audio.preload !== "auto") {
      audio.preload = "auto";
      audio.load();
    }
  });

  /* 结局 BGM 近 1.8MB：再让出一小段时间，别压住开场对话的打字音。
     玩到结局还有几十道题，这点延迟完全无感。 */
  window.setTimeout(() => {
    if (bgmEnding.preload !== "auto") {
      bgmEnding.preload = "auto";
      bgmEnding.load();
    }
  }, 1200);
}

/* 浏览器自动播放策略：用户第一次点击 / 按键前不强行出声。
   解锁时把推迟的 BGM 接上。 */
function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;

  warmAudio();

  if (bgmPending) {
    const cfg = bgmPending;
    bgmPending = null;
    startBgm(cfg.key, cfg.volume, cfg.rate);
  }

  /* 常驻心电图在解锁前就被 startDay 要求播放过：这里补上。
     用独立实例，不经过 bgmPending（那是按天的钟表底噪）。 */
  if (ecgBgmWanted && bgmEcg.paused) {
    bgmEcg.volume = ECG_BGM_VOLUME;
    bgmEcg.playbackRate = ecgBgmRate;
    const promise = bgmEcg.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch(() => {
        /* 仍被拦：留给 bindEcgBgmRetry 的手势重试 */
      });
    }
  }

  /* 钟表声同理：解锁前已经进了 Day 3+ 的话，第一次点击把它接上。
     音量固定在 0.08，不参与渐变。 */
  if (clockBgmWanted && bgmClock.paused) {
    bgmClock.volume = CLOCK_BGM_VOLUME;
    const clockPromise = bgmClock.play();
    if (clockPromise && typeof clockPromise.catch === "function") {
      clockPromise.catch(() => {
        /* 仍被拦：留给 bindClockBgmRetry 的手势重试 */
      });
    }
  }

  /* 结局 BGM 同理：如果在解锁前已经进了结局（控制台直接触发），
     第一次点击就要把它接上，而不是让结局静音到底 */
  if (endingBgmWanted && bgmEnding.paused) {
    bgmEnding.volume = ENDING_BGM_VOLUME;
    const endingPromise = bgmEnding.play();
    if (endingPromise && typeof endingPromise.catch === "function") {
      endingPromise.catch(() => {
        /* 仍被拦：留给 bindEndingBgmRetry */
      });
    }
  }
}

function playSound(key, options = {}) {
  const pool = audioPool[key];
  if (!pool || !pool.length) return null;

  const now = performance.now();
  const minGap = Number.isFinite(options.minGap)
    ? options.minGap
    : key === "type" ? CONFIG.soundTypeMs : 0;
  if (minGap > 0 && now - audioLastAt[key] < minGap) return null;
  audioLastAt[key] = now;

  const slot = audioCursor[key] % pool.length;
  audioCursor[key] = slot + 1;
  audioPlayCount[key] = (audioPlayCount[key] || 0) + 1;

  const audio = pool[slot];
  const token = String(++soundToken);
  audio.dataset.soundToken = token;
  audio.pause();
  try {
    audio.currentTime = 0;
  } catch (e) {
    /* 元数据还没到：currentTime 可能不可写，play() 仍会正常排队 */
  }
  audio.volume = clampAudioVolume(options.volume === undefined ? 0.5 : options.volume);
  audio.playbackRate = Math.max(0.5, Math.min(2, Number(options.rate) || 1));

  /* type.mp3 是一整段 20 秒的连击，单次敲击只放前几十毫秒 */
  if (Number.isFinite(options.duration) && options.duration > 0) {
    const timerKey = key + ":" + slot;
    window.clearTimeout(audioCutTimer[timerKey]);
    audioCutTimer[timerKey] = window.setTimeout(() => {
      /* 只有这一次播放还占着槽位才截断；槽位若已被下一次轮询复用，
         这个定时器不能把新播放掐掉。 */
      if (audio.dataset.soundToken === token) audio.pause();
    }, options.duration * 1000 + 30);
  }

  const promise = audio.play();
  if (promise && typeof promise.catch === "function") {
    promise.catch(() => {
      /* 未解锁 / 系统静音都会 rejected，静默降级，不能打断游戏 */
    });
  }
  return audio;
}

function fadeAudioVolume(audio, target, ms, onDone) {
  if (!audio) return;
  const from = audio.volume;
  const start = performance.now();

  const step = () => {
    const t = Math.min(1, (performance.now() - start) / Math.max(1, ms));
    audio.volume = from + (target - from) * t;
    if (t < 1) window.requestAnimationFrame(step);
    else if (typeof onDone === "function") onDone();
  };
  window.requestAnimationFrame(step);
}

function startBgm(key, volume = 0.12, rate = 1) {
  stopBgm(400);
  if (!audioPool[key]) return;

  const audio = new Audio(sounds[key]);
  audio.preload = "auto";
  audio.loop = true;
  audio.volume = 0;
  audio.playbackRate = Math.max(0.5, Math.min(2, Number(rate) || 1));
  bgmAudio = audio;

  const promise = audio.play();
  if (promise && typeof promise.catch === "function") promise.catch(() => {});
  fadeAudioVolume(audio, clampAudioVolume(volume), 900);
}

function stopBgm(ms = 500) {
  const old = bgmAudio;
  bgmAudio = null;
  if (!old) return;

  fadeAudioVolume(old, 0, ms, () => {
    old.pause();
    old.currentTime = 0;
    /* 循环停下就回 1.0：免得下一天复用同一个实例时带着上一天的倍速 */
    old.playbackRate = 1;
  });
}

/* 换天时的音频清场：每个槽都停掉、倍速回 1.0。
   上一次惊吓的尾巴（敲金属 / 门轴）如果还在播，
   会跟着新的一天一起响 —— 这是"Day 2 有敲门声"的另一半原因。 */
function resetAudioPool() {
  Object.keys(audioPool).forEach((key) => {
    audioPool[key].forEach((audio) => {
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch (e) {
        /* 元数据没到就跳过：反正下一次 playSound 会重新定位 */
      }
      audio.playbackRate = 1;
      audio.volume = 1;
      delete audio.dataset.soundToken;
    });
  });

  Object.keys(audioCutTimer).forEach((key) => {
    window.clearTimeout(audioCutTimer[key]);
    delete audioCutTimer[key];
  });
  soundToken += 1;
}

/* =========================================================
   0.25 WebAudio 现场合成节点的登记与硬停
   ---------------------------------------------------------
   playKnock / playCreak / playUiTick / playAnomalySound / playComaSound /
   playBraindeadBeep 都是现场合成，没有 Audio 实例可 pause：
   一旦 start() 出去，就只能靠 .stop() 掐。

   其中第 3 阶段异象的耳鸣是一个持续到昏迷的 4200Hz 振荡器（≈5 秒）。
   换题 / 换天时如果只是"把音量调小"，它会一直嗡嗡地跟着走 ——
   玩家听到的"上一题的怪声串到下一题"就是它。

   所以每个 source 节点创建时都登记进 liveAudioNodes，
   播放自然结束（ended）自动出表；清理时统一 stop(0) + disconnect()。
   ========================================================= */
const liveAudioNodes = new Set();

function trackAudioNode(node) {
  liveAudioNodes.add(node);
  node.addEventListener("ended", function () {
    liveAudioNodes.delete(node);
    try {
      node.disconnect();
    } catch (e) {
      /* 已经断开的节点再断一次会抛，忽略 */
    }
  });
  return node;
}

function createTrackedOsc(ctx) {
  return trackAudioNode(ctx.createOscillator());
}

function createTrackedBufferSource(ctx) {
  return trackAudioNode(ctx.createBufferSource());
}

/* 把所有还在发声的合成节点立刻停掉（不是调音量，是 stop） */
function stopAllWebAudio() {
  liveAudioNodes.forEach(function (node) {
    try {
      node.stop(0);
    } catch (e) {
      /* 还没 start 过的节点 stop 会抛 InvalidStateError，忽略即可 */
    }
    try {
      node.disconnect();
    } catch (e) {
      /* 同上 */
    }
  });
  liveAudioNodes.clear();
}

/* 场景声 = 敲玻璃 / 敲金属 / 门轴 / 钟。
   换题时只掐这几类，不动打字机（type）与心电图（ecg）：
   把打字机截断表一起清掉的话，20 秒的 type.mp3 会整段放完。 */
const SCENE_SOUND_KEYS = [
  "knockGlass",
  "knockMetal",
  "doorCreak",
  "clockTick",
  "clockCrash"
];

function stopSceneAudio() {
  SCENE_SOUND_KEYS.forEach(function (key) {
    (audioPool[key] || []).forEach(function (audio) {
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch (e) {
        /* 元数据没到就跳过 */
      }
      audio.playbackRate = 1;
      delete audio.dataset.soundToken;
    });
  });

  /* 只清场景声的截断表：type:0 / ecg:1 这些必须留着 */
  Object.keys(audioCutTimer).forEach(function (key) {
    const owner = key.split(":")[0];
    if (SCENE_SOUND_KEYS.indexOf(owner) === -1) return;
    window.clearTimeout(audioCutTimer[key]);
    delete audioCutTimer[key];
  });

  stopAllWebAudio();
}

/* 全量硬停：换天 / 重开 / 进结局用。
   1. 常驻心电图先停（它不受 bgmPending / 池子管理，漏了就一直在响）
   2. 心跳 interval（否则停了又会自己排下一声）
   3. 所有合成节点 stop
   4. BGM 直接 pause + 归零，不走 400ms 淡出（黑屏期间没必要留尾巴）
   5. 音频池每个槽 pause / currentTime=0 / rate=1 / volume=1

   ⚠️ 结局 BGM 故意不在这里停。
      它是"结局演出"的专属音轨，启停由 showEnding / triggerEnding* 独占：
      触发器先起播 → showEnding 里 cleanSlate 再 pause 一次，
      同一帧里 play→pause→play 会被 Chrome 判成
      "The play() request was interrupted by a call to pause()"，
      第二次 play 卡在 seeking 上不出声（实测 currentTime 一直是 0）。
      需要它闭嘴的地方都显式调 stopEndingBgm()：startDay / restart /
      showDayTransition / 结局 C。 */
function hardStopAllAudio() {
  stopEcgBgm();
  /* 钟表声刻意留着：换天过场的黑屏底下继续滴答，是用户指定的演出，
     不要在这里补 stopClockBgm()。结局由 showEnding / triggerEnding*
     显式真停；回到 Day1/2 由 startDay 停。 */
  stopHeartbeat();
  stopAllWebAudio();

  const old = bgmAudio;
  bgmAudio = null;
  bgmPending = null;
  if (old) {
    try {
      old.pause();
    } catch (e) {
      /* 某些浏览器在 readyState=0 时 pause 会抛，忽略 */
    }
    try {
      old.currentTime = 0;
    } catch (e) {
      /* 同上 */
    }
    old.playbackRate = 1;
    old.volume = 0;
  }

  resetAudioPool();
}

/* 按天换 BGM。config 为空 = 这一天没有底噪（第 1、2 天），
   顺手把上一天的循环淡出掉，切天时不会串音。 */
function startBgmForDay(day) {
  const config = BGM_BY_DAY[day] || null;

  if (!config || !config.key) {
    bgmPending = null;
    stopBgm(300);
    return;
  }

  if (!audioUnlocked) {
    bgmPending = config;
    return;
  }
  startBgm(config.key, config.volume, config.rate);
}

function getAudioStatus() {
  const status = {};
  Object.keys(audioPool).forEach((key) => {
    status[key] = {
      size: audioPool[key].length,
      cursor: audioCursor[key],
      played: audioPlayCount[key] || 0,
      ready: audioPool[key].filter((a) => a.readyState >= 2).length,
      src: audioPool[key][0] ? audioPool[key][0].src : null
    };
  });
  return {
    unlocked: audioUnlocked,
    pools: status,
    /* rate 必须能看到：第 3 天"钟声不对"就是这里被写成了 0.9 */
    bgm: bgmAudio
      ? {
          src: bgmAudio.src,
          loop: bgmAudio.loop,
          volume: bgmAudio.volume,
          paused: bgmAudio.paused,
          rate: bgmAudio.playbackRate
        }
      : null,
    pending: bgmPending,
    /* 常驻心电图单独报：验证"黑屏时 paused=true、currentTime=0"就靠它 */
    ecgBgm: {
      src: bgmEcg.src,
      loop: bgmEcg.loop,
      volume: bgmEcg.volume,
      paused: bgmEcg.paused,
      time: bgmEcg.currentTime,
      rate: bgmEcg.playbackRate,
      wanted: ecgBgmWanted
    },
    /* 钟表声：Day1/2 与黑屏/结局必须 paused=true 且 time=0 */
    clockBgm: {
      src: bgmClock.src,
      loop: bgmClock.loop,
      volume: bgmClock.volume,
      paused: bgmClock.paused,
      time: bgmClock.currentTime,
      wanted: clockBgmWanted
    },
    /* 结局 BGM 同理：A/B 必须 paused=false，C 必须 paused=true */
    endingBgm: {
      src: bgmEnding.src,
      loop: bgmEnding.loop,
      volume: bgmEnding.volume,
      paused: bgmEnding.paused,
      time: bgmEnding.currentTime,
      wanted: endingBgmWanted
    },
    /* 还在发声的合成节点数：cleanSlate 之后必须是 0 */
    liveNodes: liveAudioNodes.size
  };
}

/* =========================================================
   0.5 异象 / 昏迷的全局状态
   ---------------------------------------------------------
   控制台可直接读：
     comaCount         累计昏迷次数（3 次触发脑死亡结局）
     anomalyTimers     当前异象的全部 setTimeout，眨眼时整体 clear
     activeAnomalySide 异象方位 'left' | 'right' | 'up'
     activeAnomalyType 异象类型 'glass' | 'locker' | 'door' | 'clock' | ...
     anomalyStage      当前阶段 0 - 3（0 = 没有异象）
     isAnomalyActive   当前是否有一桩"还没处理"的异象
   anomalyView / anomalyLevel 是旧调试口的只读镜像，保持老代码可用。
   ========================================================= */
let comaCount = 0;
let anomalyTimers = [];
let activeAnomalySide = null;
let activeAnomalyType = null;
let anomalyStage = 0;
let isAnomalyActive = false;

/* Day 7 终极惊吓的专属状态。
   day7ForcedAnomaly：当前这桩是"答题必起"的那一只，换题清场要放过它；
   day7BlinkEscalation：这一天累计眨眼次数，黑影按次数越贴越近。
   两者只在 cleanSlate()（换天 / 重开 / 进结局）里归零。 */
let day7ForcedAnomaly = false;
let day7BlinkEscalation = 0;

/* 旧名字镜像：老的控制台脚本还在读这两个值 */
let anomalyView = null;
let anomalyLevel = 0;

/* 异象可能出现的三个方位（抬头算一个独立方位） */
const ANOMALY_VIEWS = ["left", "right", "up"];

/* =========================================================
   0.6 异象配置：视觉 / 音效分表
   ---------------------------------------------------------
   两张表互不引用、互不调用：
     ANOMALY_VISUALS  只描述"屏幕上出现什么"，由 applyAnomalyVisuals 读，
                      只写 DOM / CSS 类，绝不播声音。token 是预留素材钩子。
     ANOMALY_SOUNDS   只描述"播哪个素材"，由 playAnomalySound 读，
                      只调 playSound / Web Audio，绝不碰 DOM。
   以后换素材：玻璃异象换 knockGlass 文件只改 ANOMALY_SOUNDS；
   时钟震动、门缝血迹换皮只改 ANOMALY_VISUALS，两边不会互相牵连。
   ========================================================= */
const ANOMALY_VISUALS = {
  /* 窗帘版左窗异象（题目数据显式写 glass_curtain 时才用）：
     三阶 = 窗帘自动合上，布后站着那个人影。
     Day3 剧本指定的 "window" 走下面的 glass，不合帘 —— 这一种是
     给将来某道题想加"隔布人影"时预留的，别混为一谈。
     两版三档都挂 window-ghost 实体层，由 body.anomaly-stage-1/2/3
     控制它的模糊度 / 大小 / 透明度。 */
  glass_curtain: {
    1: { tokens: ["edge-breathe", "glass-frost", "window-ghost"] },
    2: { tokens: ["glass-frost", "window-ghost"] },
    3: { tokens: ["curtain-closed", "window-ghost"] }
  },
  /* Day 4 题 6 / Day 6 题 5：一阶远影 → 二阶靠近 → 三阶贴玻璃。
     原来的 "glass-crack"（三道裂纹线）已从数据里删除，CSS 那边也整段删掉了。
     ⚠️ 原来三阶还挂 legs-under-curtain（帘下两条黑腿），现在整条腿
        已删：人影自己就带腿，两套腿叠在同一个窗台上会变成四条腿。
        左窗异象的三档，从此只有"人影"这一个主体。 */
  glass: {
    1: { tokens: ["edge-breathe", "glass-frost", "window-ghost"] },
    2: { tokens: ["glass-frost", "window-ghost"] },
    3: { tokens: ["window-ghost"] }
  },
  locker: {
    1: { tokens: ["locker-rattle-faint"] },
    2: { tokens: ["locker-door-shake"] },
    3: { tokens: ["locker-fallen"] }
  },
  /* 门底血泊：三档共用 door-blood 这一个 token 把图层点亮，
     具体多大、多清楚交给 body.anomaly-stage-1/2/3 去推 ——
     跟左窗人影同一套路子，换皮不用再动 ANOMALY_VISUALS。 */
  door: {
    1: { tokens: ["door-blood"] },
    2: { tokens: ["door-blood"] },
    3: { tokens: ["door-blood"] }
  },
  clock: {
    1: { tokens: ["clock-hand-twitch"] },
    2: { tokens: ["clock-reverse-shake"] },
    3: { tokens: ["clock-fallen"] }
  },
  /* Day 5 题 10：没有 5/10/15 秒，只给 3 秒眨眼窗口 */
  tablet: {
    1: { tokens: ["tablet-shadow"] },
    2: { tokens: ["tablet-shadow"] },
    3: { tokens: ["tablet-shadow"] }
  },
  ghost: {
    1: { tokens: ["shadow-edge"] },
    2: { tokens: ["figure-approach"] },
    3: { tokens: ["figure-full"] }
  },
  blood: {
    1: { tokens: ["blood-seep"] },
    2: { tokens: ["blood-spread"] },
    3: { tokens: ["blood-flood"] }
  }
};

const ANOMALY_SOUNDS = {
  glass_curtain: {
    1: { key: "knockGlass", volume: 0.28, rate: 1, duration: 0.85 },
    2: { key: "knockGlass", volume: 0.4, rate: 0.92, duration: 0.85 },
    3: { key: "knockGlass", volume: 0.55, rate: 0.72, duration: 1.3 }
  },
  glass: {
    1: { key: "knockGlass", volume: 0.28, rate: 1, duration: 0.85 },
    2: { key: "knockGlass", volume: 0.4, rate: 0.92, duration: 0.85 },
    3: { key: "knockGlass", volume: 0.55, rate: 0.8, duration: 1.3 }
  },
  locker: {
    1: { key: "knockMetal", volume: 0.28, rate: 1, duration: 1.4 },
    2: { key: "knockMetal", volume: 0.4, rate: 0.92, duration: 1.4 },
    3: { key: "knockMetal", volume: 0.55, rate: 0.78, duration: 1.8 }
  },
  door: {
    1: { key: "knockMetal", volume: 0.26, rate: 1, duration: 0.9 },
    2: { key: "knockMetal", volume: 0.42, rate: 0.88, duration: 0.9 },
    3: { key: "doorCreak", volume: 0.55, rate: 0.72, duration: 2.2 }
  },
  clock: {
    1: { key: "clockTick", volume: 0.34, rate: 1.12, duration: 1.4 },
    2: { key: "clockTick", volume: 0.46, rate: 0.62, duration: 1.4 },
    3: { key: "clockCrash", volume: 0.6, rate: 1, duration: 2.2 }
  },
  tablet: {
    1: { key: "doorCreak", volume: 0.3, rate: 0.62, duration: 0.7 },
    2: { key: "doorCreak", volume: 0.3, rate: 0.62, duration: 0.7 },
    3: { key: "doorCreak", volume: 0.3, rate: 0.62, duration: 0.7 }
  },
  ghost: {
    1: { key: "doorCreak", volume: 0.24, rate: 0.9, duration: 1.4 },
    2: { key: "knockGlass", volume: 0.4, rate: 0.9, duration: 0.85 },
    3: { key: "knockMetal", volume: 0.55, rate: 0.8, duration: 1.8 }
  },
  blood: {
    1: { key: "ecg", volume: 0.24, rate: 0.9, duration: 1.4 },
    2: { key: "ecg", volume: 0.38, rate: 1, duration: 1.8 },
    3: { key: "clockCrash", volume: 0.55, rate: 0.72, duration: 2.2 }
  }
};

/* 每个方位的默认类型：只传方位时按剧本自动选一套视觉 + 音效 */
const ANOMALY_DEFAULT_TYPE = { left: "glass", right: "locker", up: "clock" };

/* 剧本专属异象不再叠通用黑小人：否则会盖掉"窗帘合上 / 窗内人影 / 钟坠落"。
   只有旧调试口 ghost / blood 仍保留通用小人。 */
const ANOMALY_GHOST_STAGES = {
  glass_curtain: [0, 0, 0],
  glass: [0, 0, 0],
  locker: [0, 0, 0],
  door: [0, 0, 0],
  clock: [0, 0, 0],
  tablet: [0, 0, 0],
  ghost: [1, 2, 3],
  blood: [1, 2, 3]
};

/* 视觉 token 的所有可能取值，清场时一次摘干净 */
const ANOMALY_VISUAL_TOKENS = Array.from(
  new Set(
    Object.keys(ANOMALY_VISUALS).reduce(function (all, key) {
      const stages = ANOMALY_VISUALS[key];
      return all.concat(stages[1].tokens, stages[2].tokens, stages[3].tokens);
    }, [])
  )
);

/* =========================================================
   1. 剧本数据：七天（gameData）
   ---------------------------------------------------------
   一天的结构：
   {
     day: 1,                    // 第几天（显示用）
     envClass: "day-1",         // 挂到 body 上，CSS 里决定配色
     title: "……",                // 平板徽标 / 交班抬头的小标题
     nurseText: "……",            // 台词兜底（没写 dialogs 时按行拆成护士独白）
     dialogs: [                  // 交班对话，逐条打字机 + 点击「继续」推进
       { role: "nurse",    text: "……" },  // 显示名字「护士」
       { role: "me",       text: "……" },  // 显示名字「我」
       { role: "narrator", text: "……" }   // 旁白：不显示名字
     ],
     questions: [
       {
         text: "题干",
         options: [
           {
             label: "A",                       // 可省略，按顺序自动 A/B/C
             text: "选项",
             score: { sanity: 1, guilt: 0 },   // 只记账：清醒值 / 负罪值，累加到 state.stats
             action: "stay"                    // 可选：'stay' | 'wake'，直接进结局
           }
         ]
       }
     ]
   }

   ⚠️ 数据里只剩两种东西：题干文字、选项文字 + 纯数值的 score。
      旧字段 effect / scare / trigger 已在本轮重构中全部废弃 ——
      "这一题演什么"不再写在题目里，统一交给 6.5 节的异象调度器
      （按天数抽签，每天不重复，两桩之间至少隔 5 秒）。
      往题目里塞 scare 字段不会有任何效果，只会让数据变脏。
   ⚠️ 第七天最后一题的选项必须带 action，否则落到默认结局（stay）。
   ========================================================= */
const gameData = [
  /* ---------------- Day 1 · 纯白明亮 ---------------- */
  {
    day: 1,
    dayTitle: "第 1 天",
    envClass: "day-1",
    title: "睡眠与梦",
    nurseText: "早上好。今天感觉怎么样？",
    dialogs: [
      /* 开场旁白与出院通知已拆到 prologueScript（9 句），
         过「第 1 天」后才进这段交班：问好 → 我的回答 → 两条旁白，
         最后一条旁白拆成独立的 narrator，不给它加任何名字前缀。 */
      { role: "nurse", text: "早上好。今天感觉怎么样？" },
      { role: "me", text: "很好！" },
      { role: "narrator", text: "想到医院外的世界，你感到非常激动。" },
      { role: "narrator", text: "在你期待的目光下，护士将装着问卷的平板递给了你。" }
    ],
    questions: [
      {
        text: "您最近的睡眠质量如何？",
        options: [
          { label: "A", text: "很好", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "一般", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "极差", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "您在睡觉时会做梦吗？",
        options: [
          { label: "A", text: "几乎每天", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "偶尔", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "从不", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        text: "您喜欢做梦吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        text: "梦的情节总是美好的吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        text: "今晚入睡时，您还会想要做梦吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "不是", score: { sanity: -1, guilt: 1 } }
        ]
      }
    ]
  },

  /* ---------------- Day 2 · 角落变暗，灯不稳 ---------------- */
  {
    day: 2,
    dayTitle: "第 2 天",
    envClass: "day-2",
    title: "梦中的人",
    nurseText: "梦境是对潜意识的映射。按你的第一想法回答就好了。",
    dialogs: [
      { role: "nurse", text: "早上好。今天的感觉怎么样？" },
      { role: "me", text: "很好。" },
      { role: "me", text: "问卷的内容，是对梦境的调查吗？" },
      { role: "nurse", text: "梦境是对潜意识的映射。不过具体内容我也不太清楚呢，问卷是医生们出题的。" },
      { role: "nurse", text: "别担心，按照你的第一想法回答就好了。" },
      { role: "narrator", text: "你点了点头，护士将平板递给你，转身离开了。" }
    ],
    questions: [
      {
        text: "您昨晚有做梦吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 0, guilt: 1 } }
        ]
      },
      {
        text: "做梦的时候，您会梦到什么人吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您经常梦到同一个人吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您认识那个人吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "如果可以，您想要再次梦到那个人吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您害怕梦到那个人吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您知道自己为什么会害怕吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        /* Day 2 的收尾题：选「是的」= 仍然愿意入睡 → 灯光熄灭。
           这也是第 3 天旁白「昨天电灯突然熄灭，把你吓了一跳」的伏笔。
           ⚠️ 别写成 label:"A" / label:"C" —— 两道选项必须是 A、B。 */
        text: "如果提前知道会梦到那个人，您还会入睡吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 0, guilt: 2 } },
          { label: "B", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      }
    ]
  },

  /* ---------------- Day 3 · 灯不间断闪烁 ---------------- */
  {
    day: 3,
    dayTitle: "第 3 天",
    envClass: "day-3",
    title: "梦的地点",
    nurseText: "药物可能会有副作用，如果你看到了幻觉，就眨一眨眼吧。",
    dialogs: [
      { role: "nurse", text: "早上好。今天的感觉怎么样？" },
      { role: "me", text: "挺好的。" },
      { role: "nurse", text: "病房的电灯不太稳定？可能是电压的问题，重新开启就好。" },
      { role: "nurse", text: "维修工人还要一段时间才能来，先忍一忍吧。" },
      { role: "me", text: "好的。" },
      { role: "narrator", text: "昨天电灯突然熄灭，把你吓了一跳。但听护士这么说，得知并不是什么灵异事件，你的心里好受多了。" },
      { role: "narrator", text: "护士将平板交给了你。" },
      { role: "narrator", text: "要转身离开时，她脚步突然顿住。" },
      { role: "nurse", text: "对了，最近的药物可能会有副作用，如果你看到了幻觉，就眨一眨眼吧。" }
    ],
    questions: [
      {
        text: "您昨晚有做梦吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 0, guilt: 1 } }
        ]
      },
      {
        text: "您还记得做梦的地点吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那里是您去过的地方吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那里是在医院之外的地方吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那里是您的家吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "“那个人”也在那里吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "“那个人”总是出现在那里吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那里也是“那个人”的家吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您确定吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      /* 第十题（索引 9）：固定 A/B 二选一，禁止出现 C。
         旧数据是 A/B/C 且 B、C 都是"不是"，已整体覆盖。 */
      {
        text: "今晚，你还想要梦到那里吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      }
    ]
  },

  /* ---------------- Day 4 · 灯恢复正常，窗帘合上 ---------------- */
  {
    day: 4,
    dayTitle: "第 4 天",
    envClass: "day-4",
    title: "那只狗",
    nurseText: "那是幻觉。这里可是7楼，不可能会有人爬上来的。",
    dialogs: [
      { role: "nurse", text: "早上好。今天感觉怎么样？" },
      { role: "me", text: "还可以。" },
      { role: "nurse", text: "电灯已经修好了，不会再一闪一闪的了。" },
      { role: "me", text: "……我昨天好像听到有人在敲窗户。" },
      { role: "nurse", text: "那是幻觉。我不是跟你说过了吗？" },
      { role: "nurse", text: "这里可是7楼，不可能会有人爬上来的。", emphasis: "7楼" },
      { role: "me", text: "我以前吃的药，也有这样的幻觉吗？" },
      { role: "nurse", text: "有的。" },
      { role: "narrator", text: "你还想要再问些什么，但护士已经把平板交到了你手上。" },
      { role: "narrator", text: "今天的问卷，主题似乎有些变化。" }
    ],
    questions: [
      {
        text: "您喜欢小动物吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 0, guilt: 1 } }
        ]
      },
      {
        text: "您喜欢狗吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 0, guilt: 1 } }
        ]
      },
      {
        /* 二选一题：题干问的是"哪种"，选项就必须是两种狗。
           以前这里是"是的 / 我不知道 / 不是" —— 拿是非题的答案去答
           选择题，玩家看题干根本不知道该点哪个。
           大型犬对应后面"高 1.8m、重 70kg"的伏笔，所以挂在 A 上。 */
        text: "您更喜欢大型犬，还是小型犬？",
        options: [
          { label: "A", text: "大型犬", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "小型犬", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您养过狗吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 0, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您梦到过您的狗吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "在梦里，您的狗也在家里吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您的狗已经走到生命尽头了吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您将您的狗安葬了吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "安葬的时候，您也在场吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      /* 第十题（索引 9）：固定 A/B 二选一，禁止出现 C。
         旧数据是 A/B/C 且 B、C 都是"不是"，已整体覆盖。 */
      {
        text: "那真的是狗吗？",
        options: [
          { label: "A", text: "是的" },
          { label: "B", text: "不是" }
        ]
      }
    ]
  },

  /* ---------------- Day 5 · 浅红，窗帘合上 ---------------- */
  {
    day: 5,
    dayTitle: "第 5 天",
    envClass: "day-5",
    title: "血迹",
    nurseText: "这不重要。你只要做了就可以，能顺利出院就是最好的不是吗？",
    dialogs: [
      { role: "nurse", text: "早上好。今天感觉怎么样？" },
      { role: "me", text: "总感觉幻觉加剧了。" },
      { role: "me", text: "还有问卷的问题，好像越来越奇怪了，这到底是要测试什么的？" },
      { role: "nurse", text: "这不重要。你只要做了就可以，能顺利出院就是最好的不是吗？" },
      { role: "me", text: "……你说得对。" },
      { role: "narrator", text: "你在心里给自己打气，只要专注于答题就好了，因为你真的很想要早日出院。" },
      { role: "narrator", text: "说起来，你当初是得了什么病来着。" }
    ],
    questions: [
      {
        text: "您经常在梦里做同一件事吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您经常在梦里安葬您的宠物吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "做这件事的时候，您经常在家里吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您的宠物是在家里死去的吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您的宠物是在客厅里死去的吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那里有很多血吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那些血来自于您吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "那些血来自于您的宠物吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "对您来说，处理那些血迹是困难的吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: 1, guilt: 0 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: -1, guilt: 2 } }
        ]
      },
      /* 第十题（索引 9）：固定 A/B 二选一，禁止出现 C。
         旧数据是 A/B/C 且 B、C 都是"不是"，已整体覆盖。 */
      {
        text: "但您还是做到了，是吗？",
        options: [
          { label: "A", text: "是的" },
          { label: "B", text: "不是" }
        ]
      }
    ]
  },

  /* ---------------- Day 6 · 渗水，深红，灯疯狂闪烁 ---------------- */
  {
    day: 6,
    dayTitle: "第 6 天",
    envClass: "day-6",
    title: "行李箱",
    nurseText: "没关系，你马上就会离开这里了不是吗？",
    dialogs: [
      { role: "nurse", text: "早上好。今天感觉……啊，电灯又坏了。" },
      { role: "nurse", text: "但没关系，你马上就会离开这里了不是吗？" },
      { role: "me", text: "……是的。" },
      { role: "narrator", text: "护士的状态一切如常，是她没有发现这个屋子的变化吗？不，可能是你的幻觉。" },
      { role: "narrator", text: "你感觉很奇怪，非常奇怪。" },
      { role: "narrator", text: "但是，没有关系，只要你出院了，就不会再吃药，不会再看到这些了。" },
      { role: "narrator", text: "你对自己说，主动接过了平板。" }
    ],
    questions: [
      {
        text: "从7楼搬运您的宠物的尸体，是件很费力的事吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "因为您的宠物太沉了吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "因为您的宠物太高了吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您的宠物高1.8m，重70kg，是吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "所以，您将他放进了行李箱吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您将行李箱丢到河里了，是吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "因为是夜晚，没有人发现您是吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 2 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "安葬了他，您感到解脱吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      {
        text: "您早就觉得他很烦人了，是吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -2, guilt: 3 } },
          { label: "B", text: "我不知道", score: { sanity: 0, guilt: 0 } },
          { label: "C", text: "不是", score: { sanity: 1, guilt: 0 } }
        ]
      },
      /* 第十题（索引 9）：固定 A/B 二选一，禁止出现 C。
         旧数据是 A/B/C 且 B、C 都是"不是"，已整体覆盖。 */
      {
        text: "错不在您，是吗？",
        options: [
          { label: "A", text: "是的" },
          { label: "B", text: "不是" }
        ]
      }
    ]
  },

  /* ---------------- Day 7 · 全部崩坏：纯黑 / 血红，只有平板是白的 ----------------
     护士不再出现，交班是三段旁白。九道逼供题全都是"是的"，
     每答一题心跳加重一档；第十题才是 escape / stay 的终局分叉。 */
  {
    day: 7,
    dayTitle: "第 7 天",
    envClass: "day-7",
    title: "最后一天",
    nurseText: "护士没有出现，平板已经被放在了床头。",
    dialogs: [
      { role: "narrator", text: "护士没有出现，平板已经被放在了床头。" },
      { role: "narrator", text: "你知道这意味着什么，第七天了，只要做完问卷，你就可以从这个房间里出去了！" },
      { role: "narrator", text: "你想要出去！" }
    ],
    questions: [
      {
        text: "所以，是你杀了他吗？",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "你杀了他",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "你杀了他",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "你杀了他",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "你杀了他",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "你杀了他",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 2 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 2 } }
        ]
      },
      {
        text: "你后悔了",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        text: "你不该杀他",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        text: "你渴求解脱",
        options: [
          { label: "A", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "B", text: "是的", score: { sanity: -1, guilt: 1 } },
          { label: "C", text: "是的", score: { sanity: -1, guilt: 1 } }
        ]
      },
      {
        text: "你，想要出去",
        options: [
          { label: "A", text: "是的！我要出去！", score: { sanity: -2, guilt: 1 }, action: "escape" },
          { label: "B", text: "不！我绝不出去！", score: { sanity: 1, guilt: 2 }, action: "stay" }
        ]
      }
    ]
  }
];

/* 旧代码里到处引用 days，保留别名即可，不必逐个改名 */
const days = gameData;

/* =========================================================
   开场（Prologue）
   ---------------------------------------------------------
   独立于第 1 天的交班：新游戏先播完整开场（醒来 → 护士进来 →
   出院通知 → 七天问卷说明），玩家逐条点「继续」，最后一条
   关屏后才黑屏过场「第 1 天」，然后才进 gameData[0].dialogs。
   ---------------------------------------------------------
   三种角色：nurse 显示「护士」、me 显示「我」、narrator 旁白
   不显示名字只显示文本。本数组共 9 句，无任何 slice 截断；
   playDialog 返回 Promise，必须点完最后一句「继续」才 resolve。
   ========================================================= */
const prologueScript = [
  { role: "narrator", text: "你从床上醒来，发现自己身处于一个纯白的房间。" },
  { role: "narrator", text: "有护士打扮的人走了进来，你非常确信自己并不认识她，却又觉得熟悉。" },
  { role: "nurse", text: "早上好。" },
  { role: "me", text: "啊……早上好。" },
  { role: "nurse", text: "我是来告诉你。医生说，你之前提出的出院申请已经批下来了。" },
  { role: "narrator", text: "你想起来了。你是病人，这里是你的病房。你已经在这里住了很久了，这是护士第一次跟你提起“出院”。" },
  { role: "me", text: "真的吗？我可以从这里出去了？" },
  { role: "nurse", text: "当然。但在这七天里，我们还需要进行每日的问卷调查，来评估你的精神状况。" },
  { role: "nurse", text: "如果指标合格，你就可以顺利出院了。" }
];

/* 控制台兼容别名：与 prologueScript 指向同一数组 */
const prologue = prologueScript;

/* =========================================================
   心电图对话数据
   ---------------------------------------------------------
   正式流程用 dialogForDay(day)，它取 day.dialogs（nurse / me /
   narrator 三种角色）。nurseDialog 是控制台直接调用的示例：
     playDialog(nurseDialog)
   万一哪天忘了写 dialogs，就退回 day.nurseText 按行拆成护士独白。
   ========================================================= */
/* 控制台示例直接复用最新开场文本，不留任何旧占位句 */
const nurseDialog = prologueScript;

/* 调试口保留 dialogByDay，内容直接从 gameData 派生，避免两份剧本不同步 */
const dialogByDay = gameData.reduce((map, day) => {
  map[day.day] = day.dialogs;
  return map;
}, {});

/* 昏迷后的护士台词：从第 2 天起，只要 comaCount > 0 就插进交班记录。
   1 次是安抚，2 次是威胁；3 次直接进脑死亡结局，不会再有台词。 */
function comaNurseLine() {
  if (comaCount === 1) {
    return "你昨晚一直在尖叫。你看到了什么？别担心，只是梦。今天继续填问卷吧。";
  }
  if (comaCount >= 2) {
    return "你的心率很不稳定。如果撑不住，我们会给你打一针镇静剂。但那样，你就真的醒不过来了。";
  }
  return null;
}

function dialogForDay(day) {
  if (!day) return nurseDialog.map((line) => Object.assign({}, line));

  /* 正式剧本就在 day.dialogs 里；dialogByDay 只是它的派生别名 */
  const script = Array.isArray(day.dialogs) && day.dialogs.length
    ? day.dialogs
    : dialogByDay[day.day];
  const lines = script
    ? script.map((line) => Object.assign({}, line))
    : String(day.nurseText || "")
        .split(/\n+/)
        .filter(Boolean)
        .map((text) => ({ role: "nurse", text }));

  /* 昏迷过才换台词，第 1 天的初次交班永远保持原样 */
  const comaLine = comaNurseLine();
  /* 第 7 天护士根本没来：昏迷台词也不能冒出来冒充她 */
  if (!comaLine || day.day < 2 || day.day === 7) return lines;

  const firstNurse = lines.findIndex((line) => line.role === "nurse");
  if (firstNurse >= 0) {
    lines[firstNurse] = Object.assign({}, lines[firstNurse], { text: comaLine });
  } else {
    lines.unshift({ role: "nurse", name: "护士", text: comaLine });
  }
  return lines;
}

/* =========================================================
   结局
   ---------------------------------------------------------
   三个结局都走黑底打字机；intro 决定"进结局那一刻"的过场：
     escape    → 现在以黑屏开场，"转白"挪到正文里的推门之后
     stay      → 现在以黑屏开场，"转红"挪到正文里的病房回忆之前
     braindead → 直接黑屏，一声极长的"滴——"
   ⚠️ intro 现在只允许 black（或完全省略）：
      白 / 红是剧情节拍，必须打在文本的对应位置，
      不能一进结局就先闪一下 —— 那是"开场特效"，不是"推门"。

   lines 的每一项有两种写法：
     "字符串"            → 打一行字
     { fx: "white" }    → 不占一行，只放一次遮罩（白 / 红），等它淡完再继续
   fx 必须是整项对象，不能挂在字符串上：打字机只逐字吐字符串，
   演出指令要在"这一行之前"发生，两者必须是两个条目。

   wake 是旧调试口 action 的别名，仍指向无尽悔恨。
   ========================================================= */
const endings = {
  escape: {
    tone: "black",
    /* 黑屏开场：人在房间里、门外有人。转白留给"推开门"之后。 */
    intro: "black",
    sound: "clockCrash",
    title: "无尽悔恨",
    lines: [
      "你听到了房门开启的声音。",
      "还有那个人的脚步声，他是从哪里爬上来的？七楼的窗户？还是，那座大桥？",
      "你好像已经听到了他喉咙里模糊不清的呓语。",
      "不能被他抓住！",
      "你试图远离，手忙脚乱间被床单绊倒，狠狠跌在地上。",
      "没有时间想那么多了，手脚并用地爬起来，奋力地，推开了那扇门——！",

      /* ★ 画面由黑转白：就在推门这一下。
         这里不写字，只放白光；白光退去之后，"苍白"的病房才开始显影。 */
      { fx: "white" },

      "睁开眼，视线里一片苍白。",
      "但，这里不是梦境。",
      "你仍旧在医院里，呼吸机维持着你的生命体征。",
      "在你的面前，有医生，还有警察。",
      "与护士长得如此相似的，警察。在逃亡的路上，你曾匆匆见过她一眼。",
      "而此时，她终于追上了你。",
      "“你涉嫌故意杀人罪，跟我们聊聊吧。”",
      "消毒水的味道充斥鼻腔，你什么话也说不出来，只能流下悔恨的泪水。",
      "“啊……啊啊……”",
      "【结局：无尽悔恨】"
    ],
    btn: "重新开始"
  },
  stay: {
    tone: "black",
    /* 同样黑屏开场：这一次他没有推门。转红留给病房里那段回望。 */
    intro: "black",
    sound: "knockMetal",
    title: "轮回梦魇",
    lines: [
      "你听到了房门开启的声音。",
      "你跑了过去，将手放到了门把手上，却迟迟没有推动。",
      "你真的要出去吗？",
      "你真的要到外面去吗？",
      "不……不……",
      "你往后退了一步，没有开门。",
      "余光里，那个身影越来越近，你好像终于，听到那句一直萦绕在你耳边的，重复的含混不清的呓语：",
      /* ⚠️ 这一行是"呓语"本身：31 个"我好痛啊"一个都不能少，
         也不能换行、不能加省略号 —— 它是这一段的听觉主体。
         按 endingCharMs=30 算，这一行要打 3.7 秒左右，
         正好比普通行慢得多地"念"完，不需要另外调速。 */
      "“我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊我好痛啊”",
      "他的手抓住了你的衣摆，就像那个夜晚一样。",
      "留在这里吧，然后，等待下一个“七天”。",
      "不会有比这更好的选择了。",

      /* ★ 画面渐渐变红：视角从房间切到病房，红色是"回望"的颜色。
         红色底会一直留到最后 —— 医生和警察那段对话就在红里打完。 */
      { fx: "red" },

      "病房里，警察盯着病床上昏迷已久的人，叹了口气。",
      "“还没有苏醒的迹象吗？”她问。",
      "医生摇头，“最近监控到的脑电波越来越不活跃了，苏醒的可能，微乎其微吧。”",
      "“继续这样下去，说不定会直接脑死亡。”",
      "警察面色不虞，“对室友行凶抛尸，又在逃亡路上出了事故。”",
      "“真是因果报应。”",
      "【结局：轮回梦魇】"
    ],
    btn: "重新开始"
  },
  braindead: {
    tone: "black",
    intro: "black",
    sound: "ecg",
    title: "脑死亡",
    lines: ["【结局：脑死亡】"],
    btn: "重新开始"
  }
};

/* 旧调试口 HORROR.finish("wake") 仍可用 */
endings.wake = endings.escape;

/* =========================================================
   2. DOM
   ========================================================= */
const dom = {
  body: document.body,
  /* 两层原生滚动容器：纵向 = 上下，横向 = 左右。
     平移只通过 scrollTo() 发生，不再有任何 style.transform 写入。 */
  scrollContainer: document.getElementById("scroll-container"),
  horizontalScroll: document.getElementById("horizontal-scroll"),
  windowEl: document.getElementById("window"),
  /* 玻璃里那个人影：清场时要能单独把它按回隐身态（不靠类名等 CSS 过渡） */
  windowGhost: document.getElementById("window-ghost"),
  door: document.getElementById("door"),
  ghost: document.getElementById("right-ghost"),

  ceilingLight: document.getElementById("ceiling-light"),
  pullCord: document.getElementById("pullCord"),

  questionnaire: document.getElementById("questionnaire"),
  /* 整块 iPad 机身：只用于"外壳必须看得见"的断言与布局结算，
     切题动画绝不对它做 opacity / display / transform 操作。 */
  questionCard: document.querySelector("#questionnaire .card"),
  /* 真正参与切题动画的内层：题干 + 选项。淡出类只加在这里。 */
  questionContent: document.getElementById("question-content"),
  questionText: document.getElementById("question-text"),
  options: document.getElementById("options"),
  dayBadge: document.getElementById("day-badge"),
  progressText: document.getElementById("progress"),
  progressFill: document.getElementById("progress-fill"),

  /* 章节界面：全屏心电图对话 */
  dialogScreen: document.getElementById("dialog-screen"),
  dialogDay: document.getElementById("dialog-day"),
  dialogSkip: document.getElementById("dialog-skip"),
  btnDialogNext: document.getElementById("btn-dialog-next"),
  chatContainer: document.getElementById("chat-container"),

  interlude: document.getElementById("interlude"),
  interludeNum: document.getElementById("interlude-num"),
  interludeText: document.getElementById("interlude-text"),

  /* 天数过场：开场 / 前一天结束后浮出「第 X 天」 */
  dayTransition: document.getElementById("day-transition-overlay"),
  dayTransitionText: document.getElementById("day-transition-text"),

  navLeft: document.getElementById("nav-left"),
  navUp: document.getElementById("nav-up"),
  navRight: document.getElementById("nav-right"),

  /* 眨眼 */
  blinkBtn: document.getElementById("blink-btn"),
  blinkOverlay: document.getElementById("blink-overlay"),
  blinkNote: document.getElementById("blink-note"),

  ending: document.getElementById("ending"),
  endingDay: document.getElementById("ending-day"),
  endingTitle: document.getElementById("ending-title"),
  endingText: document.getElementById("ending-text-container"),
  endingMeta: document.getElementById("ending-meta"),
  restart: document.getElementById("restart")
};

/* =========================================================
   3. 状态
   ========================================================= */
const state = {
  hIndex: 1,          // 水平位置：0 左 / 1 中 / 2 右
  lookingUp: false,   // 是否抬着头（天花板）
  dayIndex: 0,        // 当前第几天（days 的下标）
  index: 0,           // 当前题号（当天之内）
  phase: "boot",      // boot | briefing | answering | interlude | ending
  busy: false,        // 切题锁
  answers: [],        // 全部选择记录（跨天累积）
  stats: {},          // 选项 effect 累加出来的数值，如 sanity / guilt
  forceTimer: 0,
  switchTimer: 0,
  scareTimers: [],
  pullTimers: [],
  pullAnimTimer: 0,
  flowTimers: [],     // 答题延时、过场、打字机
  dialogOpen: false,  // 全屏对话是否正在显示（比 phase 更直接，控制台调用也算）
  dialogScript: [],   // 本次播放的台词副本
  dialogIndex: 0,     // 正在播 / 已播完的下标
  dialogTimer: 0,     // 当前那一下的定时器
  dialogDone: false,  // 台词是否已播完
  dialogTyping: false,// 光标是否正在走字
  dialogOnDone: null, // 关闭后要执行的回调
  dialogRun: null,    // 本轮播放的令牌：换天/重开时用它掐断 async 循环
  lightsOff: false,   // 全局灯光状态（四屏共享）
  blinking: false,    // 眨眼锁：眼皮没抬完，点第二次无效
  blinkTimers: [],    // 眨眼专用定时器（不并进 flowTimers，切天时单独复位）
  blinkNoteTimer: 0,
  comaTimers: [],     // 昏迷黑屏的定时器（换天 / 结局 / 重开时统一清掉）
  endingRun: null,    // 结局打字机的取消令牌（重开时掐断）
  endingTyping: false,
  heartbeatTimer: 0,  // 第 7 天背景心跳的循环定时器
  heartbeatLevel: 0,  // 心跳强度：1 = 第一题，10 = 最后一题
  audio: null
};

const H_VIEWS = ["left", "center", "right"];
const CENTER_H = H_VIEWS.indexOf("center");

/* =========================================================
   3.1 存档 / 读档
   ---------------------------------------------------------
   saveGame() 在三个节点调用：答完一题、进入新的一天、昏迷计数 +1。
   loadGame() 只在 initGame() 里调用一次。对话中途刷新时，
   存档里是"上一次答题完成"的状态，读档跳过交班，直接进问卷。
   ========================================================= */
function clearSave() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch (e) {
    /* 隐私模式 / file:// 限制：存不了就算了，不影响游戏 */
  }
}

function saveGame() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      version: 1,
      dayIndex: state.dayIndex,
      index: state.index,
      comaCount: comaCount,
      stats: Object.assign({}, state.stats),
      answers: state.answers.slice()
    }));
  } catch (e) {
    /* localStorage 被禁用时静默降级：本次游戏仍然可玩 */
  }
}

function loadGame() {
  let raw = null;
  try {
    raw = localStorage.getItem(SAVE_KEY);
  } catch (e) {
    return false;
  }
  if (!raw) return false;

  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("bad save shape");
    }

    /* 天数越界（负数 / >= 7）都不是有效存档，交给 initGame 走重置。
       上界在这里就拦住，不再依赖 initGame 兜底。 */
    const dayIndex = Number(data.dayIndex);
    if (!Number.isInteger(dayIndex) || dayIndex < 0 || dayIndex >= days.length) {
      throw new Error("bad day index");
    }

    const day = days[dayIndex];
    const index = Number(data.index);
    const savedComa = Number(data.comaCount);

    state.dayIndex = dayIndex;
    state.index = Number.isFinite(index)
      ? Math.max(0, Math.min(day ? day.questions.length : 0, Math.floor(index)))
      : 0;
    comaCount = Number.isFinite(savedComa)
      ? Math.max(0, Math.min(3, Math.floor(savedComa)))
      : 0;
    state.stats = data.stats && typeof data.stats === "object" && !Array.isArray(data.stats)
      ? Object.assign({}, data.stats)
      : {};
    state.answers = Array.isArray(data.answers) ? data.answers.slice() : [];
    return true;
  } catch (e) {
    console.warn("存档损坏，重新开始", e);
    clearSave();
    return false;
  }
}

function resetGame() {
  clearSave();
  window.location.reload();
}

/* =========================================================
   4. 视角系统（原生滚动，零 JS 动画）
   ---------------------------------------------------------
   #horizontal-scroll → scrollTo({left: hIndex * 屏宽})
   #scroll-container  → scrollTo({top: 抬头 ? 0 : 屏高})
   滑动、吸附、惯性全由 CSS scroll-snap + 浏览器合成器完成。
   JS 只做两件事：按钮点击 → scrollTo；scroll 事件 → 状态回读。

   ⚠️ 回弹根因：原生 smooth scroll 途中会连续发 scroll 事件，
   若此时用 Math.round(scrollTop / clientHeight) 回读，抬头滚到一半
   就会被判回"病房"，body.view-up 被摘掉，问卷层 transform 从
   "往下 18px"倒退回 0，再重新往下 —— 看起来就是先弹一下再滑。
   修复：程序化 scrollTo 前给对应轴加锁，scrollend / 兜底计时再解锁。
   两条轴各锁各的，X 轴回读永远不会干扰 Y 轴状态。
   ========================================================= */
function prefersReducedMotion() {
  return !!(window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/* 逐轴滚动锁：锁的是"状态回读"，不是滚动本身。
   scrollend 在 Chrome/Edge 可用；700ms 兜底计时兼容旧版 Safari。 */
const axisLockTimer = { h: 0, v: 0 };

function unlockAxis(axis) {
  if (axisLockTimer[axis]) {
    window.clearTimeout(axisLockTimer[axis]);
    axisLockTimer[axis] = 0;
  }
}

function lockAxis(axis, ms) {
  unlockAxis(axis);
  axisLockTimer[axis] = window.setTimeout(() => {
    axisLockTimer[axis] = 0;
  }, ms);
}

function isAxisLocked(axis) {
  return axisLockTimer[axis] !== 0;
}

/* 横向滚到第 index 屏；"smooth" 是浏览器底层平滑滚动，不是 JS 动画 */
function scrollHorizontal(index, behavior) {
  const el = dom.horizontalScroll;
  if (!el) return;
  const i = Math.max(0, Math.min(H_VIEWS.length - 1, index));
  const mode = behavior || (prefersReducedMotion() ? "auto" : "smooth");
  if (mode === "smooth") lockAxis("h", 700);
  else unlockAxis("h");
  el.scrollTo({ left: i * el.clientWidth, behavior: mode });
}

/* 纵向滚到天花板(top=0) / 病房(top=一屏)。
   天花板被 CSS order:-1 排在滚动区最上面，所以抬头是"往上滚"：
   scrollTop 从一屏高 → 0，视线抬起，天花板从屏幕顶端压下来。 */
function scrollVertical(lookingUp, behavior) {
  const el = dom.scrollContainer;
  if (!el) return;
  const mode = behavior || (prefersReducedMotion() ? "auto" : "smooth");
  if (mode === "smooth") lockAxis("v", 700);
  else unlockAxis("v");
  el.scrollTo({
    top: lookingUp ? 0 : el.clientHeight,
    behavior: mode
  });
}

/* 只更新界面类与按钮状态，绝不回写滚动位置。
   按钮点击与 scroll 事件都走它，两边状态永远一致。 */
function updateViewUI() {
  const name = state.lookingUp ? "up" : H_VIEWS[state.hIndex];
  dom.body.classList.remove("view-left", "view-center", "view-right", "view-up");
  dom.body.classList.add("view-" + name);
  dom.body.classList.toggle("is-looking-up", state.lookingUp);

  /* 左右按钮：到边就灰掉（抬头时水平已归中，所以不会灰） */
  dom.navLeft.disabled = state.hIndex === 0;
  dom.navRight.disabled = state.hIndex === H_VIEWS.length - 1;

  /* 中间那颗：抬头时翻成向下的三角。
     三角形是 CSS 画的（.triangle + .tri-up），这里只切 .is-up 类，
     绝不能再写 textContent —— 一写就会把按钮里的 <span> 整个替换成
     ▼ / ▲ 字符，三个按钮的图标立刻又回到"大小不一"的老样子。 */
  dom.navUp.title = state.lookingUp ? "向下看（回到病床）" : "向上看（天花板）";
  dom.navUp.setAttribute("aria-label", dom.navUp.title);
  dom.navUp.setAttribute("aria-pressed", state.lookingUp ? "true" : "false");
  dom.navUp.classList.toggle("is-up", state.lookingUp);
}

/* 原子视角入口：一次算好 X/Y 目标，一次性写入状态与两条滚动轴。
   旧写法"先 setHorizontal 归中、再 lookUp"会更新两次 class；
   而 Y 轴 smooth scroll 途中又被 scroll 事件回读覆盖，产生回弹。
   现在两条轴由各自的原生滚动容器独立平移，状态只在这里写一次，
   不存在"水平复位到一半、纵向已经开始"的中间态。 */
function updateViewTarget(hIndex, isLookingUp, behavior) {
  const raw = Number.isInteger(hIndex) ? hIndex : state.hIndex;
  /* 看天花板时水平强制锁在中间，避免斜着拉扯；
     这是纯状态赋值，不是"先复位再抬头"的两次动画。 */
  const targetH = isLookingUp
    ? CENTER_H
    : Math.max(0, Math.min(H_VIEWS.length - 1, raw));

  state.hIndex = targetH;
  state.lookingUp = !!isLookingUp;

  scrollHorizontal(targetH, behavior);
  scrollVertical(state.lookingUp, behavior);
  updateViewUI();
}

/* 统一入口：把当前状态同步到两条原生滚动轴。
   传 "auto" 用于启动 / resize，避免加载时播一段平滑滚动。 */
function updateView(behavior) {
  updateViewTarget(state.hIndex, state.lookingUp, behavior);
}

/* scroll → 状态回读：手指滑动、触控板、滚轮都从这里同步按钮和问卷。
   rAF 合并同一帧里的多个 scroll 事件，不做任何反向 scrollTo。
   程序化滚动期间对应轴被锁，状态完全由 updateViewTarget 说了算。 */
let scrollSyncFrame = 0;

function syncHorizontal() {
  const h = dom.horizontalScroll;
  if (!h || !h.clientWidth || isAxisLocked("h")) return;
  const idx = Math.max(0, Math.min(
    H_VIEWS.length - 1,
    Math.round(h.scrollLeft / h.clientWidth)
  ));
  if (idx !== state.hIndex) {
    state.hIndex = idx;
    updateViewUI();
  }
}

function syncVertical() {
  const v = dom.scrollContainer;
  if (!v || !v.clientHeight || isAxisLocked("v")) return;
  /* 天花板在 top=0，病房在一屏高：
     滚到最上面才算抬头，其余位置都算在病房。 */
  const up = Math.round(v.scrollTop / v.clientHeight) === 0;
  if (up !== state.lookingUp) {
    state.lookingUp = up;
    updateViewUI();
  }
}

function syncFromScroll() {
  scrollSyncFrame = 0;
  syncHorizontal();
  syncVertical();
}
function onScrollSync() {
  if (scrollSyncFrame) return;
  scrollSyncFrame = window.requestAnimationFrame(syncFromScroll);
}
if (dom.horizontalScroll) {
  dom.horizontalScroll.addEventListener("scroll", onScrollSync, { passive: true });
  /* 该轴滚动结束才解锁，并按最终位置回读一次（不反向 scrollTo）。
     只回读这一轴：另一轴还在滚时不会被误判成"落回病房"。 */
  dom.horizontalScroll.addEventListener("scrollend", () => {
    unlockAxis("h");
    syncHorizontal();
  }, { passive: true });
}
if (dom.scrollContainer) {
  dom.scrollContainer.addEventListener("scroll", onScrollSync, { passive: true });
  dom.scrollContainer.addEventListener("scrollend", () => {
    unlockAxis("v");
    syncVertical();
  }, { passive: true });
}
/* 视口变了，屏宽/屏高也变了：瞬间重新对齐，不播动画 */
window.addEventListener("resize", () => updateView("auto"));

/* 水平定位：setHorizontal(0 | 1 | 2)，顺带取消抬头 */
function setHorizontal(index) {
  updateViewTarget(index, false);
}

/* 手动打断强制转头：清计时 + 解锁 + 撤掉动画冻结标记，
   否则玩家一点方向键，锁就永远留在 isForcedLooking = true。 */
function cancelForceLook() {
  window.clearTimeout(state.forceTimer);
  state.forceTimer = 0;
  isForcedLooking = false;
  dom.body.classList.remove("is-forced-look");
}

/* 抬头：水平目标与纵向目标一次写入，不做"先归中、再抬头"两步 */
function lookUp() {
  cancelForceLook();
  if (state.lookingUp && state.hIndex === CENTER_H) return;
  updateViewTarget(CENTER_H, true);
}

/* 落回：滚回中间的病床，X 轴保持当前水平位置不动 */
function lookDown() {
  cancelForceLook();
  if (!state.lookingUp) return;
  updateViewTarget(state.hIndex, false);
}

/* 手动平移锁：滚动途中忽略连点，画面只滑一次，不会抽搐也不会排队。
   锁只用来计时解锁，不驱动任何动画。 */
let isSwitching = false;

function cancelViewSwitch() {
  window.clearTimeout(state.switchTimer);
  state.switchTimer = 0;
  isSwitching = false;
  dom.body.classList.remove("is-switching");
}

/* 相对移动：switchView("left") / switchView("right") / 或传 -1 / +1
   抬着头点左右 = 先落回水平面，再往那一侧走 */
function switchView(direction) {
  if (isSwitching) return;

  let delta = 0;
  if (direction === "left" || direction === -1) delta = -1;
  else if (direction === "right" || direction === 1) delta = 1;
  else return;

  const next = state.hIndex + delta;
  if (next < 0 || next > H_VIEWS.length - 1) return;

  isSwitching = true;
  /* 冻结窗帘/挂钟/灯绳的高频动画，原生滚动结束后自动恢复 */
  dom.body.classList.add("is-switching");
  cancelForceLook(); // 手动操作取消强制视角并解锁
  updateViewTarget(next, false);

  window.clearTimeout(state.switchTimer);
  state.switchTimer = window.setTimeout(() => {
    isSwitching = false;
    state.switchTimer = 0;
    dom.body.classList.remove("is-switching");
  }, CONFIG.viewSwitchMs);
}

/* 绝对定位：lookAt("up") / lookAt("center") / lookAt(2)
   数字沿用旧索引：0 左 / 1 中 / 2 上 / 3 右 */
function lookAt(target) {
  if (typeof target === "number") {
    if (target === 2) {
      lookUp();
      return;
    }
    const map = [0, 1, 3]; // 旧索引 → 水平位置
    if (!Number.isInteger(target) || target < 0 || target > 3) {
      console.warn("[view] 无效视角：", target);
      return;
    }
    setHorizontal(map[target] === undefined ? CENTER_H : map[target]);
    return;
  }

  const name = String(target).toLowerCase();

  if (name === "up") {
    lookUp();
    return;
  }
  if (name === "down" || name === "center") {
    setHorizontal(CENTER_H);
    return;
  }

  const i = H_VIEWS.indexOf(name);
  if (i < 0) {
    console.warn("[view] 无效视角：", target);
    return;
  }
  setHorizontal(i);
}

/* 强制转头（惊吓专用）：转过去 → 到位后亮异象 → 停留 → 回原位 → 解锁。
   isForcedLooking 是硬锁：一次惊吓没走完，第二次不插队。
   三段计时只控制"什么时候表演下一步"，转头本身是原生平滑滚动；
   手动 switchView / lookUp / lookDown 会 clearTimeout 打断并解锁。 */
let isForcedLooking = false;

function forceLook(direction, holdDuration = CONFIG.forceLookDuration, onArrive = null) {
  if (isForcedLooking) return false;

  /* 减少动态时原生滚动直接到位，等待时间也跟着缩短 */
  const turnMs = prefersReducedMotion() ? 120 : CONFIG.forceTurnMs;

  /* 记录来处：抬头时水平已归中，回来仍回中间的水平面 */
  const wasLookingUp = state.lookingUp;
  const originalIndex = wasLookingUp ? CENTER_H : state.hIndex;

  isForcedLooking = true;
  dom.body.classList.add("is-forced-look");

  /* 1. 转过头去。lookAt 对 "up" 会走 lookUp() → cancelForceLook()，
     把锁一起撤掉，所以这里要重新接管一次。 */
  lookAt(direction);
  isForcedLooking = true;
  dom.body.classList.add("is-forced-look");

  /* 2. 等转头动画真正播完，再亮异象并开始停留 */
  state.forceTimer = window.setTimeout(() => {
    if (typeof onArrive === "function") onArrive();

    /* 3. 停留够久，给玩家时间看清 */
    state.forceTimer = window.setTimeout(() => {
      state.lookingUp = false;
      setHorizontal(originalIndex);

      /* 4. 等回程动画播完才解锁，防止中途被第二次惊吓打断 */
      state.forceTimer = window.setTimeout(() => {
        isForcedLooking = false;
        dom.body.classList.remove("is-forced-look");
        state.forceTimer = 0;
      }, turnMs);
    }, holdDuration);
  }, turnMs);

  return true;
}

/* =========================================================
   5. 全局灯光（拉线灯）
   ---------------------------------------------------------
   只改 body 上的一个类，四屏同时变暗；
   平板在 #world-wrapper 之外，所以它不会跟着暗下去。
   ========================================================= */
function setLights(off) {
  state.lightsOff = !!off;
  dom.body.classList.toggle("lights-off", state.lightsOff);

  if (dom.pullCord) {
    dom.pullCord.setAttribute(
      "aria-label",
      state.lightsOff ? "拉一下灯绳：开灯" : "拉一下灯绳：关灯"
    );
  }
}

function toggleLights() {
  setLights(!state.lightsOff);
}

/* 拉绳动作：先做下拉回弹，等到底了再切灯（有物理感） */
function pullCord() {
  const cord = dom.pullCord;
  if (!cord) return;

  /* 上一次还没落地就又拉了一把：以最后一次为准，免得灯闪两下 */
  state.pullTimers.forEach((t) => window.clearTimeout(t));
  state.pullTimers = [];

  cord.classList.remove("is-pulling");
  void cord.offsetWidth;          // 强制重排，动画才能重播
  cord.classList.add("is-pulling");

  window.clearTimeout(state.pullAnimTimer);
  state.pullAnimTimer = window.setTimeout(() => {
    cord.classList.remove("is-pulling");
  }, CONFIG.pullAnim + 80);

  playUiTick("switch");
  playLightClick();

  const timer = window.setTimeout(() => {
    toggleLights();
  }, CONFIG.pullDelay);

  state.pullTimers.push(timer);
}

/* =========================================================
   6. 惊吓事件系统（脚本化小品）
   ---------------------------------------------------------
   ⚠️ 这一节现在只剩两类东西：
     ① 兼容别名 —— 只为了"lights_off / lights-off"这类历史写法
        在调试口还能用，正常流程一个都碰不到；
     ② 一张 scares 表 —— 每个函数只负责"演一下"，
        由 triggerScare(name) 做白名单校验后调用。
   题目里已经不再写 scare / trigger / 字符串 effect：
   "这一题演什么"由 6.5 节的调度器统一决定。
   ========================================================= */

/* 特效名的兼容别名：
   调试口写 lights_off / lights-off 也认，统一归一到 lights_out。 */
const SCARE_ALIASES = {
  lights_off: "lights_out",
  "lights-off": "lights_out",
  "lights-out": "lights_out"
};

function normalizeScareName(name) {
  if (!name || typeof name !== "string") return "";
  const key = name.trim();
  return SCARE_ALIASES[key] || key;
}

const scares = {
  /* 左侧异响：左声道的两声闷响 + 窗玻璃轻颤 + 窗外走过一道影 */
  left_sound() {
    playKnock(-0.9);
    playSound("knockGlass", { volume: 0.42, duration: 0.85 });

    dom.windowEl.classList.remove("is-rattling");
    void dom.windowEl.offsetWidth;
    dom.windowEl.classList.add("is-rattling");

    scareLater(() => {
      dom.windowEl.classList.remove("is-rattling");
    }, 1000);
  },

  /* 右侧鬼影：敲击 → 黑影在右墙亮一下。
     不再 forceLook 自动转头 —— 玩家必须自己转过去才看得见。 */
  right_ghost() {
    playKnock(0.85, 0.02);
    playSound("knockMetal", { volume: 0.32, duration: 1.5 });

    dom.ghost.classList.remove("is-on");
    void dom.ghost.offsetWidth;
    dom.ghost.classList.add("is-on");

    scareLater(() => {
      dom.ghost.classList.remove("is-on");
    }, CONFIG.ghostDuration);
  },

  /* 门轴声：门缓缓打开（不会自动关回去） */
  door_creak() {
    dom.door.classList.add("is-ajar");
    playCreak(0.7);
    playSound("doorCreak", { volume: 0.36 });
  },

  /* 灯自己闪一下：不用手拉，灯绳却在动 */
  light_flicker() {
    if (state.lightsOff) return;

    dom.body.classList.add("lights-off");
    playLightClick();

    scareLater(() => {
      if (!state.lightsOff) dom.body.classList.remove("lights-off");
    }, 260);
  },

  /* 灯光突然熄灭：不自动恢复 —— 玩家得自己拉灯绳，或者等到换天。
     这是一个"状态型"特效：灯灭之后，后面每一题都还在黑里，
     直到 cleanSlate()（换天 / 重开）把世界线推回"灯是亮的"。 */
  lights_out() {
    /* 已经黑着就直接返回：收尾题会同步调一次、延迟调度再兜一次，
       重复执行不该产生第二次过渡。 */
    if (state.lightsOff && dom.body && dom.body.classList.contains("lights-off")) {
      return;
    }
    setLights(true);
  },

  /* 左侧敲玻璃：Day 3 题 9 三阶合窗帘，Day 4 题 6 / Day 6 题 5 三阶人影贴玻璃。
     两种类型分开传，视觉和音效各自查自己的表；内置 5/10/15 秒三档逼近。 */
  knock_left_curtain() {
    startAnomalySequence("left", "glass_curtain");
  },
  knock_left() {
    startAnomalySequence("left", "glass");
  },
  /* 右侧敲柜门 / 门缝渗血：同样按题目分类型。 */
  knock_right() {
    startAnomalySequence("right", "locker");
  },
  door_blood() {
    startAnomalySequence("right", "door");
  },

  /* 时钟异象：钟声变大、倒转、剧烈震动、坠落。
     挂钟在中屏上方，按剧本归入"中间"视角的三档逼近。 */
  clock_odd() {
    startAnomalySequence("center", "clock");
  },

  /* 平板黑影：不走 5/10/15 秒，点完立刻出现，3 秒内不眨眼就昏迷。 */
  tablet_shadow() {
    startTabletShadowSequence();
  }
};

/* ---------------------------------------------------------
   当天"允许表演"的特效清单
   ---------------------------------------------------------
   题目不再挂特效之后，这张表只做一件事：挡住不该响的那一天里
   任何迟到的 triggerScare 调用（比如昨天残留的定时器）。
   熄灯的入口只有 Day 4~6；Day 1~3 连白名单都没有，
   哪怕昨天残留的 lights_out 定时器也点不亮。
   --------------------------------------------------------- */
const dayScareCache = new WeakMap();

function allowedScaresForDay(day) {
  if (!day) return new Set();

  const cached = dayScareCache.get(day);
  if (cached) return cached;

  const set = new Set();
  /* 只用天数范围，不用当天抽签结果：抽到 0 次的那天也应该允许
     调试口手动 triggerScare("lights_out")，但正常流程无人调用。 */
  if (day.day >= 4 && day.day <= 6) set.add("lights_out");

  dayScareCache.set(day, set);
  return set;
}

/* force:true 只给调试口用（HORROR.triggerScare），正常流程一律走白名单 */
function triggerScare(type, options = {}) {
  /* 别名归一放在最前：之后所有查表、白名单、警告都用同一个真名 */
  type = normalizeScareName(type);
  const scare = scares[type];

  if (typeof scare !== "function") {
    console.warn("[scare] 未注册的惊吓类型：" + type);
    return;
  }

  if (!options.force) {
    const day = currentDay();

    if (!day) {
      console.warn("[scare] 还没进入任何一天，已拦截：" + type);
      return;
    }

    /* Day 1~3 的白名单是空的：任何随机特效都放不出去。 */
    if (!allowedScaresForDay(day).has(type)) {
      console.warn("[scare] 第 " + day.day + " 天的数据里没有登记 " + type + "，已拦截");
      return;
    }
  }

  try {
    scare();
  } catch (err) {
    console.warn("[scare] 执行失败：", err);
  }
}

function registerScare(name, handler) {
  if (typeof handler !== "function") {
    console.warn("[scare] registerScare 需要传入函数");
    return;
  }
  scares[name] = handler;
}

/* ---------- 声音：全部用 Web Audio 合成，无需外部文件 ---------- */
function getAudioContext() {
  if (state.audio) return state.audio;

  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;

  try {
    state.audio = new AC();
  } catch (err) {
    return null;
  }
  return state.audio;
}

/* 两声闷响，pan -1（左）~ 1（右） */
function playKnock(pan = 0, delay = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;

  if (ctx.state === "suspended") ctx.resume();
  knockOnce(ctx, pan, delay);
  knockOnce(ctx, pan, delay + 0.21);
}

function knockOnce(ctx, pan, offset) {
  const t = ctx.currentTime + offset;
  const dur = 0.26;

  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 5);
  }

  const src = createTrackedBufferSource(ctx);
  src.buffer = buffer;

  const bandpass = ctx.createBiquadFilter();
  bandpass.type = "bandpass";
  bandpass.frequency.value = 340;
  bandpass.Q.value = 1.1;

  const gain = ctx.createGain();
  gain.gain.value = 0.5;

  src.connect(bandpass);
  bandpass.connect(gain);
  connectPanned(ctx, gain, pan);
  src.start(t);

  // 低频撞击，给一点“墙后有人”的重量
  const osc = createTrackedOsc(ctx);
  const oscGain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(96, t);
  osc.frequency.exponentialRampToValueAtTime(44, t + 0.2);
  oscGain.gain.setValueAtTime(0.0001, t);
  oscGain.gain.exponentialRampToValueAtTime(0.28, t + 0.012);
  oscGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);

  osc.connect(oscGain);
  connectPanned(ctx, oscGain, pan);
  osc.start(t);
  osc.stop(t + 0.34);
}

/* 门轴摩擦声 */
function playCreak(pan = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();

  const t = ctx.currentTime;
  const osc = createTrackedOsc(ctx);
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(150, t);
  osc.frequency.linearRampToValueAtTime(88, t + 1.8);

  const bandpass = ctx.createBiquadFilter();
  bandpass.type = "bandpass";
  bandpass.frequency.value = 880;
  bandpass.Q.value = 7;

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(0.05, t + 0.6);
  gain.gain.linearRampToValueAtTime(0.0001, t + 2.3);

  osc.connect(bandpass);
  bandpass.connect(gain);
  connectPanned(ctx, gain, pan);
  osc.start(t);
  osc.stop(t + 2.4);
}

/* 灯绳的"嗒"：一声短促的塑料开关声 */
/* =========================================================
   UI 反馈音：现场合成，不借任何素材文件
   ---------------------------------------------------------
   tap   = 选中一个选项（很轻的一下电声，答题用）
   switch= 拉动灯绳（塑料开关的"嗒"，不是门轴）
   之前这两下分别借了 knock_metal.mp3 和 knock_door_creak.mp3，
   玩家听到的就是"有人敲柜子 / 有人推门"。
   这两个文件现在只属于 left_sound / right_ghost / door_creak 三个惊吓。
   ========================================================= */
function playUiTick(kind) {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();

  const isTap = kind === "tap";
  const t = ctx.currentTime;

  const osc = createTrackedOsc(ctx);
  osc.type = "square";
  osc.frequency.setValueAtTime(isTap ? 1650 : 880, t);
  osc.frequency.exponentialRampToValueAtTime(isTap ? 620 : 260, t + (isTap ? 0.035 : 0.06));

  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 460;

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(isTap ? 0.03 : 0.045, t + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + (isTap ? 0.06 : 0.1));

  osc.connect(filter);
  filter.connect(gain);
  connectPanned(ctx, gain, 0);
  osc.start(t);
  osc.stop(t + 0.12);
}

function playLightClick() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();
  const t = ctx.currentTime;

  const osc = createTrackedOsc(ctx);
  osc.type = "square";
  osc.frequency.setValueAtTime(1180, t);
  osc.frequency.exponentialRampToValueAtTime(420, t + 0.05);

  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = 320;

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.055, t + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);

  osc.connect(highpass);
  highpass.connect(gain);
  connectPanned(ctx, gain, 0);
  osc.start(t);
  osc.stop(t + 0.12);

  /* 灯丝在断电时轻微"叮"一下 */
  const ping = createTrackedOsc(ctx);
  const pingGain = ctx.createGain();
  ping.type = "sine";
  ping.frequency.setValueAtTime(2400, t + 0.14);
  ping.frequency.exponentialRampToValueAtTime(1500, t + 0.9);
  pingGain.gain.setValueAtTime(0.0001, t + 0.14);
  pingGain.gain.exponentialRampToValueAtTime(0.016, t + 0.18);
  pingGain.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);

  ping.connect(pingGain);
  connectPanned(ctx, pingGain, 0);
  ping.start(t + 0.14);
  ping.stop(t + 1.05);
}

/* 统一接上声像（不支持 StereoPanner 就直连） */
function connectPanned(ctx, node, pan) {
  if (ctx.createStereoPanner) {
    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    node.connect(panner);
    panner.connect(ctx.destination);
  } else {
    node.connect(ctx.destination);
  }
}

/* =========================================================
   7. 章节流程：交班 → 答题 → 日间过渡 → 下一天
   ---------------------------------------------------------
   phase 是这一套流程的状态机：
     boot      刚加载，还没开始
     briefing  护士在说话（平板待机、点不动）
     answering 正在答题
     interlude 黑屏过场，2 秒后自动进下一天
     ending    结局，等"重新开始"
   ========================================================= */
const pad2 = (n) => (n < 10 ? "0" + n : String(n));

function currentDay() {
  return days[state.dayIndex] || null;
}

function currentQuestions() {
  const day = currentDay();
  return day ? day.questions : [];
}

/* 统一登记"会被章节切换打断"的定时器 */
function later(fn, ms) {
  const timer = window.setTimeout(() => {
    state.flowTimers = state.flowTimers.filter((t) => t !== timer);
    fn();
  }, ms);
  state.flowTimers.push(timer);
  return timer;
}

function clearFlowTimers() {
  state.flowTimers.forEach((t) => window.clearTimeout(t));
  state.flowTimers = [];
}

/* =========================================================
   心电图对话引擎（rAF 打字机 + 玩家点击推进）
   ---------------------------------------------------------
   一条一条来：打字 → 按钮出现 → 玩家点继续 → 下一条 →
   最后一条点继续才淡出关屏。没有自动间隔、没有自动关屏。
   打字仍用 requestAnimationFrame + performance.now() 按真实时间推进，
   掉帧时一帧补多个字，速度恒定也不吞字。
   resetDialog() 的令牌保留：换天 / 结局 / 重开时掐断 rAF，
   不让悬挂的 await 把新一天的界面改掉。
   ========================================================= */
/* 把聊天区滚到底，让最新一行始终露在可视区里。
   mode = "instant"：打字过程中每出一字立刻贴底（不排队，最新字始终可见）；
   mode = "smooth" ：整条消息打完 / 新气泡进场时缓缓滑下，视觉更顺。
   容器 CSS 已设 scroll-behavior:smooth，这里用显式 behavior 覆盖，
   保证逐字阶段不会被平滑动画拖在后面。 */
function scrollChatToEnd(mode) {
  const el = dom.chatContainer;
  if (!el) return;

  const top = el.scrollHeight;

  if (mode === "smooth") {
    if (typeof el.scrollTo === "function") {
      try {
        el.scrollTo({ top: top, behavior: "smooth" });
        return;
      } catch (err) {
        /* 极老的浏览器不认 options 对象，退回直接赋值 */
      }
    }
    el.scrollTop = top;
    return;
  }

  /* 逐字阶段必须瞬时贴底。
     旧写法 behavior:"instant" 在部分 Safari / iPad 上既不报错也不滚动，
     打字会滞留在按钮上方；CSS 的 scroll-behavior 已改为 auto，
     这里直接赋值 scrollTop 就是各版本都认的瞬时滚动。 */
  el.scrollTop = top;
}

/* 取消令牌：换天 / 进结局 / 重开时，让正在 await 的打字立刻停下 */
function cancelDialogRun() {
  const run = state.dialogRun;
  state.dialogRun = null;
  if (!run) return;

  run.cancelled = true;
  if (run.cancelTyping) run.cancelTyping();
  state.dialogTimer = 0;
}

/* rAF 打字机：按时间戳推进，掉帧时一帧补多个字，速度恒定也不吞字。
   字符统一写进 .typed-text 的 textContent，不再逐字新建文本节点。 */
/* options（结局复用时传）：
     ending:true  —— 不占用对话的 dialogTyping 标志；
     scroll:false —— 结局层不是聊天区，别去滚 #chat-container；
     sound: {...} —— 保留同一记打字声，只把音量压低一点。
   护士对话仍用默认参数，视觉与节奏完全不变。 */
function typeWriter(element, text, speed, run, options = {}) {
  const noScroll = options.scroll === false;
  const clickSound = options.sound || { volume: 0.26, rate: 1.12, duration: 0.075 };

  return new Promise((resolve) => {
    if (run.cancelled) {
      resolve(false);
      return;
    }

    const typed = document.createElement("span");
    typed.className = "typed-text";
    const cursor = document.createElement("span");
    cursor.className = "cursor";
    element.replaceChildren(typed, cursor);

    if (!options.ending) state.dialogTyping = true;
    let i = 0;
    let last = 0;
    let raf = 0;

    const finish = (ok) => {
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
      cursor.remove();
      if (!options.ending) state.dialogTyping = false;
      run.cancelTyping = null;
      /* 跳过只对当前这一条生效：这里立刻复位，
         否则 run.skipping 一直为 true，后面每条台词都会瞬间铺满，
         整段交班再也没有打字机。 */
      run.skipping = false;
      resolve(ok && !run.cancelled);
    };

    run.cancelTyping = () => finish(false);

    const step = (now) => {
      if (run.cancelled) {
        finish(false);
        return;
      }

      // 跳过：把这一条剩余的字一次铺满
      if (run.skipping) {
        i = text.length;
        typed.textContent = text;
        /* 跳过时整条一次铺满，用平滑下滑让人看清它落到按钮上方 */
        if (!noScroll) scrollChatToEnd("smooth");
        finish(true);
        return;
      }

      if (!last) last = now;
      const elapsed = now - last;
      if (elapsed >= speed) {
        // 取模校正：丢掉不足一个字间隔的余量，节拍不会越走越偏
        const steps = Math.floor(elapsed / speed);
        last = now - (elapsed % speed);
        i = Math.min(i + steps, text.length);
        typed.textContent = text.slice(0, i);
        /* 每吐出一个字敲一下；playSound 内部按 45ms 节流 + 5 实例轮询，
           一帧补多字时也只响一次，不会叠成一片糊声。 */
        if (steps > 0) playSound("type", clickSound);
        /* 每吐出一批字立刻贴底：最新一行永远紧贴按钮上方，
           不会被挤出可视区，也不会因为平滑动画而落后半屏 */
        if (!noScroll) scrollChatToEnd("instant");
      }

      if (i >= text.length) {
        finish(true);
        return;
      }
      raf = window.requestAnimationFrame(step);
    };

    raf = window.requestAnimationFrame(step);
  });
}

/* 纯文本聊天记录：名字独占一行，内容另起一行。
   没有时间戳、没有冒号分隔符、没有任何角色配色。
   nurse / me 显示名字；narrator 是旁白，不建名字节点，
   正文仍走同一个打字机，只是头顶没有那一行。 */
function makeChatBubble(line) {
  const role = line.role === "me" ? "me" : line.role === "narrator" ? "narrator" : "nurse";

  const msgDiv = document.createElement("div");
  msgDiv.className = "chat-msg " + role;

  if (role !== "narrator") {
    const nameDiv = document.createElement("div");
    nameDiv.className = "chat-name";
    nameDiv.textContent = role === "nurse" ? "护士" : "我";
    msgDiv.appendChild(nameDiv);
  }

  const textDiv = document.createElement("div");
  textDiv.className = "chat-text";

  msgDiv.appendChild(textDiv);
  dom.chatContainer.appendChild(msgDiv);
  /* 新节点进场：平滑滑到底，让上一行自然向上让位 */
  scrollChatToEnd("smooth");

  return textDiv;
}

/* 打字完成后才做局部标红：逐字阶段只写 textContent，
   完成后把 emphasis 指定的字串包进 span，不打断打字机。
   第 4 天护士那句「7楼」就靠这个字段标红。 */
function highlightEmphasis(container, emphasis) {
  const typed = container.querySelector(".typed-text");
  if (!typed || !emphasis) return;

  const full = typed.textContent;
  const at = full.indexOf(emphasis);
  if (at < 0) return;

  typed.textContent = "";
  typed.appendChild(document.createTextNode(full.slice(0, at)));

  const marked = document.createElement("span");
  marked.style.color = "#c0392b";
  marked.textContent = emphasis;
  typed.appendChild(marked);
  typed.appendChild(document.createTextNode(full.slice(at + emphasis.length)));
}

/* 打字结束才亮按钮：把 typed-text 收尾并露出"继续" */
function showDialogNext() {
  state.dialogDone = true;
  dom.btnDialogNext.style.display = "block";
}

/* 强行复位：换天、进结局、重开都走这里，不播淡出也不跑回调 */
function resetDialog() {
  cancelDialogRun();
  state.dialogOpen = false;
  state.dialogScript = [];
  state.dialogIndex = 0;
  state.dialogDone = false;
  state.dialogTyping = false;
  state.dialogOnDone = null;
  dom.btnDialogNext.style.display = "none";
  dom.dialogScreen.classList.remove("show");
}

/* 只负责初始化状态，然后渲染第一条；推进完全交给玩家的"继续"。
   返回一个 Promise：只有玩家在最后一条点「继续」、关屏淡出后才 resolve。
   onComplete 回调保留给不 await 的旧调用方，二者走同一个出口，不会提前。 */
function playDialog(script, onComplete) {
  resetDialog();

  const lines = Array.isArray(script) ? script : [];
  const run = {
    cancelled: false,
    skipping: false,
    cancelTyping: null
  };

  state.dialogRun = run;
  state.dialogScript = lines.map((line) => Object.assign({}, line));
  state.dialogIndex = 0;
  state.dialogOpen = true;

  /* dialogOnDone 是整条链路唯一的完成出口，只在 closeDialog(true) 里触发，
     而 closeDialog(true) 只由玩家在最后一条点「继续」时调用。
     resetDialog / cancelDialogRun 被打断时会清空它，Promise 保持 pending，
     绝不会在打字中途、被换天打断时误触发过场。 */
  let settle = null;
  const finished = new Promise((resolve) => { settle = resolve; });
  state.dialogOnDone = function () {
    if (typeof settle === "function") {
      const done = settle;
      settle = null;          // 只 resolve 一次
      done(true);
    }
    if (typeof onComplete === "function") onComplete();
  };

  dom.chatContainer.innerHTML = "";
  dom.dialogScreen.classList.add("show");
  scrollChatToEnd();

  renderNextMessage();
  return finished;
}

/* 渲染当前这一条：打字途中按钮始终隐藏，打完才显示。
   这里是整条链路唯一的打字入口，点击"继续"才会再次调用。 */
async function renderNextMessage() {
  const run = state.dialogRun;
  if (!run || run.cancelled || !state.dialogOpen) return;

  /* 每出现一条新台词之前，先确认上一段场景声已经死透：
     敲玻璃 / 门轴 / 钟声不该压在护士的台词底下。
     打字机的 type 与心电图 BGM 不在清理范围内。 */
  stopSceneAudio();

  const lines = state.dialogScript;
  if (state.dialogIndex >= lines.length) {
    /* 兜底：索引越界时直接关屏，正常流程由 continueDialog 走 */
    closeDialog(true);
    return;
  }

  const line = lines[state.dialogIndex];
  const textDiv = makeChatBubble(line);

  state.dialogTyping = true;
  state.dialogDone = false;
  dom.btnDialogNext.style.display = "none";

  const typed = await typeWriter(
    textDiv,
    String(line.text || ""),
    CONFIG.dialogCharMs,
    run
  );
  if (!typed || run.cancelled || state.dialogRun !== run) return;

  state.dialogTyping = false;
  if (line.emphasis) highlightEmphasis(textDiv, line.emphasis);
  showDialogNext();
  /* 一条打完、按钮亮起后，再平滑贴一次底，
     确保整句最后一行完整停在按钮上方而不是被压住 */
  scrollChatToEnd("smooth");
}

/* 跳过：只把当前这条剩余的字一次铺满，按钮随之出现；
   不再自动推进、更不会自动关屏。 */
function skipDialog() {
  if (!state.dialogOpen || state.dialogDone) return;
  const run = state.dialogRun;
  if (!run || run.cancelled) return;

  run.skipping = true;
}

/* 关屏：只由玩家在最后一条点"继续"触发，或外部强行复位。
   runDone = true 时，淡出结束再回调（正常交班流程）。 */
function closeDialog(runDone) {
  if (!dom.dialogScreen.classList.contains("show")) {
    if (runDone && state.dialogOnDone) {
      const now = state.dialogOnDone;
      state.dialogOnDone = null;
      now();
    }
    return;
  }

  const cb = runDone ? state.dialogOnDone : null;
  cancelDialogRun();
  state.dialogOpen = false;
  state.dialogDone = false;
  state.dialogTyping = false;
  state.dialogOnDone = null;
  dom.btnDialogNext.style.display = "none";
  dom.dialogScreen.classList.remove("show");

  if (cb) later(cb, CONFIG.dialogFadeMs);
}

/* 点"继续"、按 Enter / 空格：打字中一律不响应。
   还有下一条就渲染下一条；已经是最后一条才关屏。 */
function continueDialog() {
  if (!state.dialogOpen) return;
  if (state.dialogTyping || !state.dialogDone) return;

  if (state.dialogIndex >= state.dialogScript.length - 1) {
    closeDialog(true);
    return;
  }

  state.dialogIndex += 1;
  renderNextMessage();
}

/* ---------- 环境 ---------- */
function applyDayEnv(day) {
  Array.prototype.slice.call(dom.body.classList).forEach((name) => {
    if (/^day-\d+$/.test(name)) dom.body.classList.remove(name);
  });
  if (day.envClass) dom.body.classList.add(day.envClass);
  dom.body.dataset.day = String(day.day);
}

function updateDayBadge(day) {
  dom.dayBadge.textContent = "DAY " + pad2(day.day);
  dom.dayBadge.title = "第 " + day.day + " 天 · " + day.title;
}

/* ---------- 一天的开头 ---------- */
function startDay(index, options = {}) {
  const day = days[Math.max(0, Math.min(days.length - 1, index))];
  if (!day) return;

  /* 换天 = 世界线重启：定时器 / 音频 / 异象视觉 / 遮罩 / 切题残留，
     一次清到底。cleanSlate 里连"没登记的 setTimeout"都会一起清，
     所以上一天任何一根迟到的表都活不到今天。 */
  cleanSlate();
  /* 收摊状态只属于"上一天的黑幕"：新的一天必须把问卷层放回来，
     否则 iPad 会一直是 opacity:0，玩家永远看不到题 */
  dom.body.classList.remove("is-day-closing");
  /* 上一次的对话可能还开着：换天时立刻收掉，不播淡出、不跑回调 */
  resetDialog();
  /* 结局 BGM 不归 cleanSlate 管（见 hardStopAllAudio 的说明），
     所以进新的一天要在这里显式收掉：从结局重开 / 调试跳天都不能带着它 */
  stopEndingBgm();
  /* 切题的淡出可能被过场/结局掐在半路：新的一天内容必须从"看得见"开始。
     ⚠️ 清的是内层内容，不是 iPad 外壳 —— 外壳本来就没淡出过。 */
  if (dom.questionContent) dom.questionContent.classList.remove("is-question-out");
  dom.options.classList.remove("is-locked");

  /* 从结局直接跳天（调试或重开）时，结局层必须先让开 */
  dom.ending.classList.remove("is-open");
  dom.ending.style.display = "none";
  dom.body.classList.remove("is-ending");

  state.dayIndex = days.indexOf(day);
  /* 读档恢复用 startIndex 指定当天题号；正常切天仍是第一题 */
  state.index = Number.isInteger(options.startIndex)
    ? Math.max(0, Math.min(day.questions.length, options.startIndex))
    : 0;
  state.busy = false;
  /* 天数推进就存档：对话中途刷新也能回到这一天的问卷 */
  saveGame();

  /* 当天的演出配额：几桩异象、会不会熄灯。
     必须紧跟在 cleanSlate 之后、第一题渲染之前定下来 ——
     checkAnomalyTrigger 从第一题结束就开始问它要配额了。 */
  initDayDirector(day);

  applyDayEnv(day);
  startBgmForDay(day.day);
  /* 常驻心电图：进病房就起，对话 / 问卷全程垫底。
     它不受 BGM_BY_DAY 影响 —— 第 1、2 天"没有底噪"指的是钟表声，
     心电图属于病房本身的环境音，从第一天就在。 */
  playEcgBgm(day.day);
  /* 钟表底噪：Day 1/2 只有心电图，Day 3 起叠加极微弱的滴答。
     这里必须显式 stop 低天数 —— cleanSlate 虽然已经停过一次，
     但从 Day 6 直接跳回 Day 1 时不能留任何“应该响”的意愿。 */
  if (day.day >= 3) playClockBgm();
  else stopClockBgm();
  updateDayBadge(day);
  hideInterlude();
  setHorizontal(CENTER_H);

  /* 新的一天：眼皮复位、异象倒计时清干净、按天数决定眼睛出不出来 */
  resetBlink();
  clearAnomaly();
  updateBlinkButton();

  /* 每天醒来灯都是亮的；想摸黑可以自己拉灯绳 */
  setLights(false);

  if (options.skipNurse) {
    state.phase = "answering";
    dom.body.classList.remove("is-briefing");
    renderQuestion();
    playEntryScare(day);
    return;
  }

  state.phase = "briefing";
  dom.body.classList.add("is-briefing");
  /* 顶栏只留天数代号，不再拼 "· 睡眠与梦" 这类副标题 */
  dom.dialogDay.textContent = "DAY " + pad2(day.day);
  dom.dialogScreen.setAttribute("aria-label", "第 " + day.day + " 天 · 值班护士交班记录");
  playDialog(dialogForDay(day), dismissNurse);
}

/* 对话淡出后回到病房：这一天正式开始答题 */
function dismissNurse() {
  if (state.phase !== "briefing") return;

  state.phase = "answering";
  state.busy = false;

  renderQuestion();
  dom.body.classList.remove("is-briefing");

  playEntryScare(currentDay());
  /* 异象不再在交班结束时自己冒出来：
     它只在"答完一题"这个节点由调度器决定要不要起（见 checkAnomalyTrigger）。
     这样玩家翻开问卷的第一秒永远是干净的，真要有东西，
     也是在读完一道题、视线离开平板之后才出现。 */
}

/* 当天的"环境惊吓"：曾经由数据里的 entryScare 在交班后自动触发。
   现在数据里不再有这个字段，异象统一由 6.5 节的调度器在答题循环里发放，
   这里保留一个空实现，只是为了不打断那些仍按老签名调用的地方。 */
function playEntryScare(day) {
  /* day.entryScare 已废弃；留着形参，调用点不用改。 */
  void day;
}

/* =========================================================
   7.1 当天题目渲染
   ---------------------------------------------------------
   切题不再重建 DOM。
   原先是 options.innerHTML = "" 再 append 一批新按钮：每次切题都在
   同一帧里做「拆 3 个节点 + 建 3 个节点 + 重新排版」，Performance 面板
   上就是一块又高又宽的绿色 Recalculate Style / Layout —— 玩家感觉到的
   那一下"卡"，就是这一帧。
   现在按钮建一次放进 optionPool，之后只改 textContent 与显隐，
   切题只剩几次文本替换，重排面积小到几乎看不见。
   ========================================================= */
function optionLabel(option, i) {
  return option.label || "ABCDEF"[i] || String(i + 1);
}

/* 选项按钮复用池：下标 = 选项序号，一旦建好就跟着页面活到底，
   既不 innerHTML = "" 也不 removeChild。 */
const optionPool = [];

function createOptionButton() {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "option";

  const label = document.createElement("span");
  label.className = "option-label";

  const text = document.createElement("span");
  text.className = "option-text";

  btn.appendChild(label);
  btn.appendChild(text);
  return btn;
}

/* 只换文字：题干、选项文字、显隐、选中态。
   一个节点都不新建、不销毁，浏览器只需要重排文字。 */
function fillQuestion(question) {
  dom.questionText.textContent = question.text;

  /* 复用节点会把上一次的焦点一起带过来：换题前先摘掉。
     否则按住回车 / 空格，焦点还停在"上一题的 A"上，
     新题一出现就被同一个键顺手答掉。 */
  const focused = document.activeElement;
  if (focused && focused.classList && focused.classList.contains("option")) {
    focused.blur();
  }

  const count = question.options.length;

  for (let i = 0; i < count; i += 1) {
    const option = question.options[i];
    let btn = optionPool[i];

    if (!btn) {
      btn = createOptionButton();
      dom.options.appendChild(btn);
      optionPool.push(btn);
    }

    /* dataset.index 是"我是第几个选项"的唯一来源：
       不再用 indexOf(children) 反查，被 hidden 打乱的顺序也不会错位 */
    btn.dataset.index = String(i);
    btn.hidden = false;
    btn.disabled = false;
    /* 后加载的 typography.css 用 .card .option{display:flex} 盖掉了
       style.css 的 .option[hidden]{display:none}；复用池里的旧按钮
       即使带 hidden 也会继续显示。用内联样式兜底，确保只有本题的
       选项可见（不依赖 CSS 文件的加载顺序）。 */
    btn.style.display = "";
    btn.classList.remove("is-chosen");

    /* 两个 span 的顺序恒定（label 在前、text 在后），直接按下标取 */
    btn.children[0].textContent = optionLabel(option, i);
    btn.children[1].textContent = option.text;
    btn.setAttribute(
      "aria-label",
      optionLabel(option, i) + "，" + option.text
    );
  }

  /* 上一题选项比这题多：多出来的按钮藏起来（不销毁，下一题还要用） */
  for (let i = count; i < optionPool.length; i += 1) {
    const btn = optionPool[i];
    btn.hidden = true;
    btn.disabled = true;
    btn.style.display = "none";
    btn.classList.remove("is-chosen");
  }
}

/* keepHidden = true：切题专用。
   内容换好之后先别摘 #question-content 上的 .is-question-out，
   让调用方强制结算一次布局再淡入，否则新题的高度差会在淡入的同一帧里
   被看见（文字"跳"一下）。外壳 .card 全程不受这个类影响。 */
function renderQuestion(options = {}) {
  const day = currentDay();
  if (!day) return;

  if (state.index >= day.questions.length) {
    finishDay();
    return;
  }

  /* 跨题清场放在最前：上一题的敲击 / 耳鸣 / 异象逼近 / 眨眼黑幕
     必须先死透，再写新题的文字。
     ⚠️ 这里不清 flowTimers：正在执行的就是换题那根 later()。 */
  cleanQuestionSlate();

  const question = day.questions[state.index];

  /* 第 7 天翻开题目时心跳就开始；离开这一天立刻收掉。
     increaseDay7Tension 用题号反推、可重复调用：读档回到第 N 题时，
     常驻心电图也要和心跳一样立刻追到第 N 档，不能等玩家再答一题。 */
  if (day.day === 7) {
    startHeartbeat(state.index + 1);
    increaseDay7Tension(state.index + 1);
  } else stopHeartbeat();

  fillQuestion(question);
  updateProgress(state.index + 1, day.questions.length);

  /* Day2 最后一题：题目刚写进 DOM 这一帧就熄灯。
     放在 cleanQuestionSlate() 之后、淡入之前 —— 玩家第一眼看到的就是
     一间已经沉黑的病房，而不是"读完题、点了选项才灭灯"。
     同一天只演一次；换天时 initDayDirector() 会把标记重置。 */
  forceDay2FinalLightsOff();

  dom.options.classList.remove("is-locked");
  if (!options.keepHidden && dom.questionContent) {
    dom.questionContent.classList.remove("is-question-out");
  }
}

/* 选项点击走事件委托：按钮是复用的，不给每个按钮绑闭包 ——
   闭包会把第一次渲染时的 option 对象抓死，复用后就成了错题。 */
function onOptionsClick(event) {
  const btn =
    event.target && event.target.closest ? event.target.closest(".option") : null;
  if (!btn || !dom.options.contains(btn)) return;

  /* 被藏起来的兄弟按钮会接住键盘 1/2/3 的 .click()，必须挡掉 */
  if (btn.hidden || btn.disabled) return;

  const day = currentDay();
  const question = day && day.questions[state.index];
  if (!question) return;

  const option = question.options[Number(btn.dataset.index)];
  if (!option) return;

  handleOption(option, btn);
}

function updateProgress(step, total) {
  dom.progressText.textContent = pad2(step) + " / " + pad2(total);
  dom.progressFill.style.width = (step / total) * 100 + "%";
}

/* ---------- 作答 ---------- */
function handleOption(option, btn) {
  if (state.busy || state.phase !== "answering") return;
  /* 只有在"中间 + 没抬头"时才算填答：平板得在正前方 */
  if (state.hIndex !== CENTER_H || state.lookingUp) return;

  state.busy = true;
  playUiTick("tap");

  const day = currentDay();
  const index = Number(btn.dataset.index) || 0;

  state.answers.push({
    day: day.day,
    index: state.index,
    label: optionLabel(option, index),
    text: option.text,
    score: optionScore(option)
  });

  applyScore(optionScore(option));
  btn.classList.add("is-chosen");
  /* 交卷即锁：过渡期间所有选项都不再接收事件。
     配合 #question-content.is-question-out 的 pointer-events:none，
     双重保险，快速连点也绝对点不到下一题。外壳不参与锁定。 */
  dom.options.classList.add("is-locked");

  /* 熄灯：与异象平行的一条线，由调度器当场决定要不要用掉今天那一次。
     ⚠️ 必须在点击的这一帧同步落地（setLights 直接改类名），不能排定时器：
        当天最后一题会在同一次点击里 cutToBlack()，那层纯黑会盖住
        "房间慢慢暗下去"的 0.45 秒 —— 玩家永远看不到灯灭，
        body 上也查不到 lights-off，特效等于没触发。

     Day2 最后一题例外：剧本熄灯已经在 renderQuestion() 里、
     题目刚出现时就演过了。这里只读标记，不再调 forceDay2FinalLightsOff()
     重复灭灯或记数；它只负责把 cutToBlack 推迟到 swapAt（2.2 秒后），
     让那段已经黑着的病房有时间留在屏幕上。 */
  /* 只有"题目出现时那次熄灯还生效"才沿用 2.2 秒剧本节奏。
     玩家若在这道题展示期间自己拉绳开了灯，旗标虽已记过，
     房间现在是亮的，就不该再干等 2.2 秒才拍黑幕。 */
  const forcedDay2LightsOff =
    anomalyDirector.day2FinalLightsOffFired &&
    isDay2FinalLightsOffQuestion(day, state.index) &&
    state.lightsOff;
  const lightsOffNow = forcedDay2LightsOff || checkLightsOffTrigger();

  /* 第 7 天：每答一题，心跳与常驻心电图一起加档，旁观者也多站一个。
     顺序不能反：先把这一题的等级算出来，再拿它去推 ECG 音量。 */
  if (day.day === 7) {
    setHeartbeatLevel(state.index + 1);
    increaseDay7Tension(state.index + 1);
    spawnWatcher();
    /* 终极惊吓：不看概率，每次作答必起一桩黑影。
       放在换题前 —— 眼皮还没合上，房间先多出/换掉一个人；
       cleanQuestionSlate() 会放过 Day7 的强制异象，所以它能跨过
       0.42 秒的淡出淡入继续贴在玩家眼前。 */
    forceDay7Anomaly();
  }

  /* action 是通关标记：第七天的最后一题靠它直接分叉 */
  const action = option.action;

  /* 这一下房间里"演不演"：现在只有熄灯会在点击瞬间发生。
     异象不在这里 —— 它要等新题写进 DOM 之后，由调度器决定
     （见下方 swap 回调里的 checkAnomalyTrigger）。
     有演出就把换题延时拉长，让玩家先看清房间暗下去。 */
  const hasSceneEffect = lightsOffNow;

  /* 是不是当天最后一题（且不会直接分叉到结局）。
     是的话 —— 就在这次点击的同步代码里把黑幕拍下去。
     注意必须在这里、而不是等 renderQuestion / finishDay：
     那两处最早也要到 swapAt（420ms 后），中间这段就是"闪屏"。
     此刻 pages 还没重绘，浏览器下一次 paint 看到的就是纯黑。 */
  const isLastQuestion = state.index + 1 >= day.questions.length;
  const endsDayHere = isLastQuestion && !action;
  /* Day2 末题要先让熄灯演完 2.2 秒，再拍下黑幕；
     其他天仍是点击当帧落黑，原节奏不变。 */
  if (endsDayHere && !forcedDay2LightsOff) cutToBlack();

  /* 记账和存档必须在点击这一帧就落定。
     以前 index += 1 / saveGame() 排在 420ms 后的换题回调里；
     若这窗口里异象倒计时正好走到昏迷，clearFlowTimers() 会把换题回调
     掐掉，而昏迷存档里是"旧题号 + 已计入本次答案"，刷新再答一次就重复计分。
     这里只推进题号并存档，不渲染、不解锁 busy —— 换题动画仍按原节奏走。
     有 action（第 7 天终局选项）时不写档：结局自己会清档。 */
  if (!action) {
    state.index += 1;
    saveGame();
  }

  /* 换内容的时刻 */
  const swapAt = forcedDay2LightsOff
    ? CONFIG.day2FinalLightsOffHoldMs
    : hasSceneEffect ? CONFIG.answerDelay : CONFIG.quizHoldMs;
  /* 淡出的时刻：安排在换内容前刚好一个动画时长，
     淡出结束 → 换字 → 淡入，中间没有"整块屏消失着等人"的空窗 */
  const fadeAt = Math.max(0, swapAt - CONFIG.quizFadeOutMs);

  /* ① 淡出：只给内层内容加类，opacity 0，合成器一个图层搞定。
     ⚠️ 绝不能加到 dom.questionCard —— 那会让整块 iPad 连边框一起消失。
     外壳不需要位移：它钉在原处，只有屏幕里的字与选项在换。 */
  later(() => {
    if (dom.questionContent) dom.questionContent.classList.add("is-question-out");
  }, fadeAt);

  /* ② 换内容 + ③ 淡入 */
  later(() => {
    if (action) {
      if (action === "escape") triggerEndingEscape();
      else if (action === "stay") triggerEndingStay();
      else showEnding(action);
      return;
    }

    /* index 与存档已在点击那一帧同步推进（见上方 handleOption）；
       这里只解除交卷锁，让淡入后的新题可以再答。 */
    state.busy = false;

    /* 新题写进 DOM 时内层内容 opacity 还是 0 —— 所有高度差、换行变化
       都发生在"看不见的那一刻"；iPad 外壳一直是 1，从没消失过。 */
    renderQuestion({ keepHidden: true });

    /* 强制结算一次布局：让新内容在隐形状态下就位，
       淡入时才不会看到文字从旧位置滑到新位置 */
    if (dom.questionContent) void dom.questionContent.offsetHeight;

    /* 见底（当天最后一题）时 finishDay 已经接管画面，
       内容就保持透明，别让旧题再淡回来一次 */
    if (state.phase === "answering" && dom.questionContent) {
      /* 摘掉淡出类：只有屏幕内容从 0 淡回 1，外壳纹丝不动 */
      dom.questionContent.classList.remove("is-question-out");
    }

    /* 新题已经就位、卡片正在淡回来：这时候才问调度器"要不要来一桩"。
       放在换题之后而不是点击瞬间，是为了让玩家先看见新题、
       再听见/看见房间里的东西 —— 否则异象会跟换题动画撞在一起，
       既看不清也来不及转头。 */
    checkAnomalyTrigger();
  }, swapAt);
}

/* =========================================================
   评分：只记账，不演任何东西
   ---------------------------------------------------------
   选项上的 score 是纯数值（{ sanity, guilt }），累加进 state.stats，
   结局页拿它显示"愧疚 / 清醒"。它不触发任何音效或视觉 ——
   "演什么"由调度器决定，这两件事从这一版起彻底分开。
   ⚠️ 兼容：老数据里叫 effect，读的时候兜一下，写新题请用 score。
   ========================================================= */
function optionScore(option) {
  if (!option || typeof option !== "object") return null;
  const raw = option.score || option.effect;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw;
}

function applyScore(score) {
  if (!score) return;

  Object.keys(score).forEach((key) => {
    const value = Number(score[key]);
    if (!Number.isFinite(value)) return;
    state.stats[key] = (state.stats[key] || 0) + value;
  });
}

/* 惊吓内部的"收尾"定时器（撤掉 is-rattling、把灯恢复…）也必须进登记表：
   它们原来直接写 window.setTimeout，换天时掐不掉，
   于是"昨天的灯闪还没恢复"会带到今天，甚至在今天的黑屏里把灯点亮。 */
function scareLater(fn, ms) {
  const timer = window.setTimeout(function () {
    state.scareTimers = state.scareTimers.filter((t) => t !== timer);
    fn();
  }, ms);
  state.scareTimers.push(timer);
  return timer;
}

/* 换天 / 重开时把还没响的惊吓定时器一次性掐掉：
   否则上一题排在 260ms 后的敲击声，会在"第 X 天"黑屏里响出来。 */
function clearScareTimers() {
  state.scareTimers.forEach(function (timer) {
    window.clearTimeout(timer);
  });
  state.scareTimers = [];
}

/* 换天 / 开新局 / 进结局的统一清场：所有"会自己动"的东西一次清干净。
   以前每处只清自己知道的那几个数组，漏掉的那个定时器
   就成了"昨天的东西今天响"的来源。 */
function clearAllGameTimers() {
  clearFlowTimers();
  clearComaTimers();
  clearScareTimers();
  clearAnomalyTimers();
  clearDayTransition();
  stopHeartbeat();

  window.clearTimeout(interludeHideTimer);
  interludeHideTimer = 0;

  window.clearTimeout(state.pullAnimTimer);
  state.pullAnimTimer = 0;
  state.pullTimers.forEach((timer) => window.clearTimeout(timer));
  state.pullTimers = [];

  window.clearTimeout(state.blinkNoteTimer);
  state.blinkNoteTimer = 0;
  state.blinkTimers.forEach((timer) => window.clearTimeout(timer));
  state.blinkTimers = [];

  window.clearTimeout(state.dialogTimer);
  state.dialogTimer = 0;

  Object.keys(audioCutTimer).forEach((key) => {
    window.clearTimeout(audioCutTimer[key]);
    delete audioCutTimer[key];
  });
}

/* =========================================================
   7.05 cleanSlate ——「世界线重启」
   ---------------------------------------------------------
   一条硬规则：跨天、跨题、进结局的那一瞬间，旧世界必须不存在。
   不是"音量调小"，不是"淡出"，是：
     ① 定时器：liveTimers 全清（连没登记的也清，因为登记是自动的）
     ② 音频：Audio 池 pause + currentTime=0 + rate=1；合成节点 stop(0)；
             BGM 直接 pause（不走淡出），pending 清空
     ③ 视觉：anomaly-* / visual-* / stage / level 类、震窗、鬼影、
             拉绳、强制转头、眨眼黑幕、异象 cue 的 data 属性，全部摘掉
     ④ 遮罩：天数过场 / 「第 X 天 结束」/ 昏迷层，一律 display:none
   还顺手把各个定时器数组清空：id 虽然已经死了，但留着会让
   "我到底还有几根表没停"永远说不清。

   两个入口，别混用：
     cleanSlate()         换天 / 重开 / 进结局（全量）
     cleanQuestionSlate() 换题（只清场景，保留剧情结果与打字机）
   区别只有一处：换题时门还开着、灯还没开，那是剧情，不是残留。
   ========================================================= */

/* 这些类属于"这一帧正在演的东西"，任何边界都要摘 */
const SCENE_TRANSIENT_CLASSES = [
  "is-rattling",        // 窗框被敲得发抖
  "is-pulling",         // 灯绳下拉
  "is-forced-look",     // 被强制转头
  "anomaly-stage-1",
  "anomaly-stage-2",
  "anomaly-stage-3",
  "anomaly-level-1",
  "anomaly-level-2",
  "anomaly-level-3"
];

/* 这些类属于"剧情已经发生的结果"，只有换天 / 重开才允许抹掉 */
const SCENE_STORY_CLASSES = [
  "lights-off",         // 灯被关了
  "is-ajar"             // 门被推开了
];

/* 摘掉场景上的所有视觉痕迹。
   keepStory = true：保留 lights-off / is-ajar（换题时用） */
function stripSceneClasses(keepStory) {
  if (dom.body) {
    SCENE_TRANSIENT_CLASSES.forEach((name) => dom.body.classList.remove(name));
    ANOMALY_POOL.forEach((name) => dom.body.classList.remove("anomaly-" + name));
    ANOMALY_VISUAL_TOKENS.forEach((token) => {
      dom.body.classList.remove("visual-" + token);
    });
    delete dom.body.dataset.anomalyDir;
    delete dom.body.dataset.anomalyType;
    delete dom.body.dataset.anomalyStage;
  }

  if (dom.windowEl) dom.windowEl.classList.remove("is-rattling");
  if (dom.ghost) dom.ghost.classList.remove("is-on");
  if (dom.pullCord) dom.pullCord.classList.remove("is-pulling");

  clearGhostFigures();
  /* 换题 / 换天：人影跟着一起归零，不许它靠 0.22 秒淡出慢慢走 */
  resetWindowGhost();
  /* 门底血泊同理：3 秒的缩回过渡在清场时必须当场掐断 */
  resetDoorBlood();

  if (dom.anomalyCue) {
    dom.anomalyCue.className = "anomaly-cue";
    dom.anomalyCue.removeAttribute("data-dir");
    dom.anomalyCue.removeAttribute("data-anomaly-type");
    dom.anomalyCue.removeAttribute("data-anomaly-stage");
    dom.anomalyCue.removeAttribute("data-visual");
  }

  if (keepStory) return;

  SCENE_STORY_CLASSES.forEach((name) => dom.body.classList.remove(name));
  if (dom.door) dom.door.classList.remove("is-ajar");
  /* 灯的状态同步回"亮"，否则 state.lightsOff 会跟 DOM 说两套话 */
  if (state.lightsOff) setLights(false);
}

/* 黑幕接力标记：
   答完当天最后一题时，黑屏必须"立刻"落下来（cutToBlack）。
   接下来「第 X 天 结束」→「第 X+1 天」这两块黑是同一口气，
   中间不许把黑摘掉再重新淡入 —— 否则那一秒就是"病房闪一下"。
   这个标记只在换天链里为 true，showDayTransition 取走即消费。 */
let blackCurtainDown = false;

/* 遮罩层退场：必须 display:none，不能只摘 .show / .is-open。
   只摘类的话，那一层 opacity:0 的黑还挂在 z-index:100000 上，
   任何一次合成层抖动都会让玩家看到"黑屏压在新一天的病房上"。 */
function hideAllSceneOverlays() {
  if (dom.dayTransition) {
    dom.dayTransition.classList.remove("show", "is-cut");
    dom.dayTransition.setAttribute("aria-hidden", "true");
    dom.dayTransition.style.display = "none";
  }

  if (dom.interlude) {
    dom.interlude.classList.remove("is-open", "is-cut");
    dom.interlude.setAttribute("aria-hidden", "true");
    dom.interlude.classList.add("is-hidden");
    dom.interlude.style.display = "none";
  }
  if (dom.body) dom.body.classList.remove("is-sleeping");

  if (dom.comaScreen) {
    dom.comaScreen.classList.remove("is-open");
    dom.comaScreen.setAttribute("aria-hidden", "true");
  }

  /* 眨眼黑幕：上一题闭到一半被打断时，is-closed 会一直盖着新题 */
  if (dom.blinkOverlay) dom.blinkOverlay.classList.remove("is-closed", "is-open");
}

/* 所有定时器数组归零。id 已经在 clearLiveTimers() 里死掉了，
   这里只是把登记表本身擦干净，避免"数组里还躺着 7 根表"的错觉。 */
function resetTimerBuckets() {
  state.flowTimers = [];
  state.scareTimers = [];
  state.comaTimers = [];
  state.blinkTimers = [];
  state.pullTimers = [];

  state.forceTimer = 0;
  state.switchTimer = 0;
  state.pullAnimTimer = 0;
  state.dialogTimer = 0;
  state.blinkNoteTimer = 0;
  state.heartbeatTimer = 0;
  interludeHideTimer = 0;
  dayTransitionTimers = [];

  Object.keys(audioCutTimer).forEach((key) => {
    delete audioCutTimer[key];
  });
}

function cleanSlate() {
  /* ① 定时器：连"忘了登记"的那些一起清 */
  clearLiveTimers();
  resetTimerBuckets();
  /* 令牌 +1：万一上一次过场的 Promise 还挂在 await 上，
     它接下来的每一步 DOM 写入都会因为"令牌不是最新"而作废 */
  dayTransitionToken += 1;

  /* ② 音频：真停，不是调小 */
  hardStopAllAudio();

  /* 物件字幕的 3 秒消失定时器也在 clearLiveTimers() 里被清掉了；
     不清 class 的话，旧台词会以最高层级挂在过场 / 结局上不走。 */
  hideSubtitle();

  /* ③ 异象状态与视觉 */
  isAnomalyActive = false;
  activeAnomalySide = null;
  activeAnomalyType = null;
  anomalyView = null;
  anomalyLevel = 0;
  anomalyStage = 0;
  /* Day7 专属压迫状态：换天 / 重开 / 进结局一律归零 */
  day7ForcedAnomaly = false;
  day7BlinkEscalation = 0;
  stripSceneClasses(false);
  /* 旁观者只属于第 7 天这一局：换天 / 重开 / 进结局一律撤干净 */
  clearWatchers();

  /* ④ 遮罩 */
  hideAllSceneOverlays();
  /* 黑幕接力标记也要归零：cleanSlate 是"世界线重启"，
     重启之后不该再有人以为屏幕是黑的（showDayTransition 会先取走再调它） */
  blackCurtainDown = false;

  /* ⑤ 切题残留：换天必须从"看得见、点得动"开始。
     只复位内层内容，外壳 .card 永远可见，不需要复位。 */
  if (dom.questionContent) dom.questionContent.classList.remove("is-question-out");
  if (dom.options) dom.options.classList.remove("is-locked");

  state.blinking = false;
  if (dom.blinkBtn) dom.blinkBtn.classList.remove("is-shut", "is-failing");
  if (dom.blinkNote) dom.blinkNote.classList.remove("is-on");
}

/* 换题专用：只清"正在演"的东西，不碰剧情结果（门开着 / 灯还没开），
   也不清 flowTimers —— 换题的那根 later() 正在执行，
   在这里把 flow 表清掉会把"下一题"直接掐死。
   真正要清的定时器是：惊吓收尾、眨眼、以及还没响的敲击。

   ⚠️ 异象不属于"换题要清的东西"：它只能被眨眼、昏迷、换天或结局消掉。
   以前这里无条件 clearAnomalyTimers() + stripSceneClasses(true)，
   玩家答一题就等于免费擦掉异象，眨眼机制形同虚设。
   现在只在没有未处理异象时才整桩清场；有异象时状态、视觉与
   5 / 10 / 15 秒倒计时原样带去下一题。 */
function cleanQuestionSlate() {
  clearScareTimers();

  const keepAnomaly = isAnomalyActive;

  /* 没有异象才清残留 cue / token / 人影 / 血泊；
     有异象时连 anomalyTimers 一起留着，倒计时照常推进。 */
  if (!keepAnomaly) clearAnomalyTimers();

  window.clearTimeout(state.blinkNoteTimer);
  state.blinkNoteTimer = 0;
  resetBlink();
  state.blinking = false;

  /* 场景声立刻停：敲玻璃 / 敲金属 / 门轴 / 钟，
     以及第 3 阶段那根会拖 5 秒的耳鸣振荡器。
     异象还在时不能停 —— 那是这一桩异象自己的声音，停了就变成
     "人影还贴着、房间却哑了"。其他惊吓的定时器已在上面清掉，
     不会在换题后补响。 */
  if (!keepAnomaly) stopSceneAudio();

  /* 只清视觉，保留 is-ajar / lights-off；
     异象还在时 stage / token / 黑影 / 血泊一并留着。 */
  if (!keepAnomaly) stripSceneClasses(true);

  state.forceTimer = 0;
  state.switchTimer = 0;
  if (dom.body) dom.body.classList.remove("is-forced-look");
}

/* =========================================================
   7.15 眨眼
   ---------------------------------------------------------
   第 3 天起，导航右边多出一只眼睛。闭上再睁开，能把"不该在
   那儿的东西"擦掉 —— 但不是一直有效：

     3-4 天：擦干净，一点不剩。
     5-6 天：擦掉了，0.3 秒后它换个样子回来（55%）。
     7 天：  擦不掉。答题必定长出一个，每次眨眼反而把它推到
             Stage 3 并再贴脸一档；按钮会红一下、耳鸣一响。

   三档的差别写在 resolveBlink() / resolveDay7Blink() 里，
   是这套机制唯一"做决定"的地方；其余都只是动画与骰子。
   Day7 的强制异象不排倒计时，也不被 cleanQuestionSlate() 清掉。
   ========================================================= */
function dayNumber() {
  const day = currentDay();
  return day ? day.day : 0;
}

function blinkReady() {
  return dayNumber() >= CONFIG.blinkMinDay;
}

function updateBlinkButton() {
  const ready = blinkReady();
  dom.body.classList.toggle("can-blink", ready);
  if (!ready) dom.blinkBtn.classList.remove("is-shut", "is-failing");
}

/* ---------- 异象 ---------- */
const ANOMALY_POOL = ["ghost", "blood"];

function activeAnomalies() {
  return ANOMALY_POOL.filter(function (type) {
    return dom.body.classList.contains("anomaly-" + type);
  });
}

/* 旧版的全屏异象类保留：关灯后的血色、黑影还靠它撑氛围。
   新机制的方位提示走独立的 #anomaly-cue 层，两者不会打架。 */
function spawnAnomaly(type) {
  const free = ANOMALY_POOL.filter(function (item) {
    return !dom.body.classList.contains("anomaly-" + item);
  });
  let next = type;

  if (ANOMALY_POOL.indexOf(next) === -1) {
    const source = free.length ? free : ANOMALY_POOL;
    next = source[Math.floor(Math.random() * source.length)];
  }

  dom.body.classList.add("anomaly-" + next);
  return next;
}

function clearAnomalies() {
  ANOMALY_POOL.forEach(function (type) {
    dom.body.classList.remove("anomaly-" + type);
  });
}

/* 动态建层：不需要改 index.html，也不会占用 body 的 ::before / ::after
   （那两个伪元素已经被旧版血色与黑影用了）。
   除提示层 / 昏迷层外，这里同时建好三阶剧本要用的实体图形：
   门缝血、iPad 背后的黑影。它们默认全隐藏，只由
   applyAnomalyVisuals() 写进 body 的 visual-* 类点亮。 */
function ensureAnomalyLayers() {
  if (!document.getElementById("anomaly-cue")) {
    const cue = document.createElement("div");
    cue.id = "anomaly-cue";
    cue.className = "anomaly-cue";
    cue.setAttribute("aria-hidden", "true");
    cue.innerHTML =
      '<span class="cue-edge"></span>' +
      '<span class="cue-shape"></span>' +
      '<span class="cue-dark"></span>';
    document.body.appendChild(cue);
  }
  dom.anomalyCue = document.getElementById("anomaly-cue");

  if (!document.getElementById("coma-screen")) {
    const coma = document.createElement("div");
    coma.id = "coma-screen";
    coma.className = "coma-screen";
    coma.setAttribute("aria-hidden", "true");
    coma.innerHTML =
      '<p class="coma-text">失 去 了 意 识</p>' +
      '<p class="coma-sub">……有人在很远的地方叫你的名字</p>';
    document.body.appendChild(coma);
  }
  dom.comaScreen = document.getElementById("coma-screen");

  /* 右屏：门底血泊。
     ⚠️ 挂在 .doorway（门洞外层）而不是 .door 里：.door-slot 有
     overflow:hidden（门转开时要把框外的部分裁掉），血泊摊到地板上
     会被它切掉。挂在外层，门缝血和地上血泊才都能露出来。 */
  const doorway = document.querySelector("#view-right .doorway");
  if (doorway && !document.getElementById("door-blood")) {
    const blood = document.createElement("div");
    blood.id = "door-blood";
    blood.className = "door-blood";
    blood.setAttribute("aria-hidden", "true");
    blood.innerHTML =
      '<div class="blood-drip"></div>' +
      '<div class="blood-pool">' +
        '<span class="blood-lobe blood-lobe--a"></span>' +
        '<span class="blood-lobe blood-lobe--b"></span>' +
        '<span class="blood-lobe blood-lobe--c"></span>' +
        '<span class="blood-lobe blood-lobe--d"></span>' +
        '<span class="blood-lobe blood-lobe--e"></span>' +
      '</div>';
    doorway.appendChild(blood);
  }

  /* 中屏：iPad 背后的黑影（必须排在 .card 前面，才能被平板挡住中间） */
  const questionnaire = document.getElementById("questionnaire");
  if (questionnaire && !document.getElementById("tablet-shadow")) {
    const shadow = document.createElement("div");
    shadow.id = "tablet-shadow";
    shadow.className = "tablet-shadow";
    shadow.setAttribute("aria-hidden", "true");
    questionnaire.insertBefore(shadow, questionnaire.firstChild);
  }
}

/* 纯 CSS 小人：把"头 / 躯干 / 两条胳膊 / 两条腿"挂进对应视角。
   同一方位升级只改等级类，不重建 DOM —— 否则每升一级都会重新淡入一次。
   换方位或首次出现才清旧建新，强制重排后再加 .show 触发淡入。 */
function showGhost(direction, level) {
  const dir = ANOMALY_VIEWS.indexOf(direction) >= 0 ? direction : null;
  if (!dir) return null;

  const lv = Math.max(0, Math.min(3, Number(level) || 0));
  const targetView = document.getElementById("view-" + dir);
  if (!targetView) return null;

  const base = "ghost-figure ghost-pos-" + dir + (lv > 0 ? " level-" + lv : "");
  const existing = targetView.querySelector(".ghost-figure");
  if (existing) {
    existing.className = base + " show";
    existing.dataset.level = String(lv);
    return existing;
  }

  clearGhostFigures();

  const ghost = document.createElement("div");
  ghost.className = base;
  ghost.setAttribute("aria-hidden", "true");
  ghost.dataset.dir = dir;
  ghost.dataset.level = String(lv);
  ghost.innerHTML =
    '<div class="ghost-head"></div>' +
    '<div class="ghost-body">' +
      '<div class="ghost-torso"></div>' +
      '<div class="ghost-arm-left"></div>' +
      '<div class="ghost-arm-right"></div>' +
      '<div class="ghost-leg-left"></div>' +
      '<div class="ghost-leg-right"></div>' +
    '</div>';

  targetView.appendChild(ghost);
  void ghost.offsetWidth;
  ghost.classList.add("show");
  return ghost;
}

/* 异象被眨眼消掉、昏迷清场、换天时都要把小人摘干净 */
function clearGhostFigures() {
  document.querySelectorAll(".ghost-figure").forEach(function (el) {
    el.remove();
  });
}

/* ---------- 左窗人影的"物理复位" ----------
   CSS 那套（visual-window-ghost + body.anomaly-stage-N）已经能让人影归零，
   但那条退场过渡有 0.22 秒。眨眼成功时玩家正死盯着玻璃，
   0.22 秒的淡出足够被看见 —— 所以这里再补一记"当场断电"：
     ① 摘掉 visual-window-ghost 与三个阶段类（人影的"在场"开关）
     ② 内联钉死 opacity:0 / blur / 缩回原位，并把 transition 设成 none
        （内联优先级最高，任何阶段类都盖不住）
     ③ 强制一次重排，让浏览器真的认下 opacity:0 这一帧
     ④ 撤掉内联 —— 三个数刚好等于 CSS 里的基础态，不会反弹也不会补一段过渡
   下一次异象重新挂 token 时，transition-duration 又读到 2.2 秒，
   该慢的地方还是慢的。 */
function resetWindowGhost() {
  if (dom.body) {
    dom.body.classList.remove("visual-window-ghost");
    dom.body.classList.remove("anomaly-stage-1", "anomaly-stage-2", "anomaly-stage-3");
    dom.body.classList.remove("anomaly-level-1", "anomaly-level-2", "anomaly-level-3");
  }

  const ghost = dom.windowGhost;
  if (!ghost) return;

  ghost.style.transition = "none";
  ghost.style.opacity = "0";
  ghost.style.filter = "blur(14px)";
  ghost.style.transform = "translateX(-50%) translateY(24px) scale(0.72)";
  void ghost.offsetWidth;

  ghost.style.transition = "";
  ghost.style.opacity = "";
  ghost.style.filter = "";
  ghost.style.transform = "";
}

/* ---------- 门底血泊的"物理复位" ----------
   血泊的入场过渡是 3 秒，眨眼成功后玩家正盯着门缝看 ——
   如果只摘 visual-door-blood / anomaly-stage-N，那摊血会慢慢缩回去，
   看着像"眨眼没消干净"。所以跟左窗人影一样补一记当场断电：
     ① 内联钉死 opacity:0 + 缩回 0 + transition:none
     ② 强制一次重排，让浏览器真认下这一帧
     ③ 撤掉内联，回到 CSS 基础态（本来就是全隐藏）
   下一次异象挂上 token 时，transition-duration 重新读到 2s/3s。 */
function resetDoorBlood() {
  const root = document.getElementById("door-blood");
  if (!root) return;

  const drip = root.querySelector(".blood-drip");
  const pool = root.querySelector(".blood-pool");
  const parts = [];

  if (drip) parts.push({ el: drip, isPool: false });
  if (pool) parts.push({ el: pool, isPool: true });

  parts.forEach(function (part) {
    const el = part.el;
    el.style.transition = "none";
    el.style.opacity = "0";
    if (part.isPool) {
      el.style.width = "120px";
      el.style.height = "40px";
      el.style.bottom = "-12px";
      el.style.transform = "translateX(-50%) scale(0)";
    } else {
      el.style.height = "0px";
    }
  });

  void root.offsetWidth;

  parts.forEach(function (part) {
    const style = part.el.style;
    style.transition = "";
    style.opacity = "";
    style.width = "";
    style.height = "";
    style.bottom = "";
    style.transform = "";
  });
}

/* 视觉专属函数：只读 ANOMALY_VISUALS，只写 DOM / CSS 类，绝不播声音。
   阶段类 anomaly-stage-1/2/3 与 visual-* token 都是素材钩子：
   后续要接"窗内人影""时钟震动"等新图形，只改 ANOMALY_VISUALS 即可。 */
function applyAnomalyVisuals() {
  if (!dom.anomalyCue) return;
  const cue = dom.anomalyCue;

  /* 清场：无论有没有在演异象，先把上一档的所有痕迹抹干净 */
  dom.body.classList.remove("anomaly-stage-1", "anomaly-stage-2", "anomaly-stage-3");
  dom.body.classList.remove("anomaly-level-1", "anomaly-level-2", "anomaly-level-3");
  ANOMALY_VISUAL_TOKENS.forEach(function (token) {
    dom.body.classList.remove("visual-" + token);
  });
  delete dom.body.dataset.anomalyDir;
  delete dom.body.dataset.anomalyType;
  delete dom.body.dataset.anomalyStage;

  if (!isAnomalyActive || !activeAnomalySide || !activeAnomalyType) {
    cue.className = "anomaly-cue";
    cue.removeAttribute("data-dir");
    cue.removeAttribute("data-anomaly-type");
    cue.removeAttribute("data-anomaly-stage");
    cue.removeAttribute("data-visual");
    clearGhostFigures();
    return;
  }

  const table = ANOMALY_VISUALS[activeAnomalyType];
  const visual = table[anomalyStage] || table[1];
  const tokenClasses = visual.tokens.map(function (token) {
    return "visual-" + token;
  }).join(" ");

  cue.className = "anomaly-cue is-lv" + anomalyStage + " " + tokenClasses;
  cue.dataset.dir = activeAnomalySide;
  cue.dataset.anomalyType = activeAnomalyType;
  cue.dataset.anomalyStage = String(anomalyStage);
  cue.dataset.visual = visual.tokens.join(" ");

  /* 小人也是视觉的一部分：要不要出场、出多大，全由视觉表决定。
     剧本专属异象的档位全是 0，不会盖掉窗帘 / 人影 / 钟坠落。 */
  const ghostTable = ANOMALY_GHOST_STAGES[activeAnomalyType] || [];
  const ghostLevel = ghostTable[anomalyStage - 1] || 0;
  if (ghostLevel) showGhost(activeAnomalySide, ghostLevel);
  else clearGhostFigures();

  dom.body.dataset.anomalyDir = activeAnomalySide;
  dom.body.dataset.anomalyType = activeAnomalyType;
  dom.body.dataset.anomalyStage = String(anomalyStage);
  dom.body.classList.add("anomaly-stage-" + anomalyStage);
  dom.body.classList.add("anomaly-level-" + anomalyStage);
  visual.tokens.forEach(function (token) {
    dom.body.classList.add("visual-" + token);
  });
}

/* ---------- 异象声音：只读 ANOMALY_SOUNDS，绝不碰 DOM ---------- */
function playAnomalySound(type, stage) {
  const kind = ANOMALY_SOUNDS[type] ? type : "glass";
  const lv = Math.max(1, Math.min(3, Number(stage) || 1));
  const spec = ANOMALY_SOUNDS[kind][lv] || ANOMALY_SOUNDS[kind][1];

  /* 素材层：以后换 knock_glass.mp3 等素材，只改 ANOMALY_SOUNDS */
  playSound(spec.key, {
    volume: spec.volume,
    rate: spec.rate,
    duration: spec.duration
  });

  /* 合成层：同样只出声，不碰任何界面状态 */
  const ctx = getAudioContext();
  if (!ctx) return spec.key;
  if (ctx.state === "suspended") ctx.resume();

  let side = activeAnomalySide;
  if (side !== "center" && ANOMALY_VIEWS.indexOf(side) === -1) {
    side = "left";
    Object.keys(ANOMALY_DEFAULT_TYPE).forEach(function (key) {
      if (ANOMALY_DEFAULT_TYPE[key] === kind) side = key;
    });
  }

  const t = ctx.currentTime;
  const pan = side === "left" ? -0.85 : side === "right" ? 0.85 : 0;

  if (lv === 1) {
    /* 一阶段：低通白噪像墙里有人挪动，垫一记闷跳给"那边有东西"重量 */
    const dur = 1.6;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2);
    }

    const src = createTrackedBufferSource(ctx);
    src.buffer = buffer;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 180;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.22, t + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(lowpass);
    lowpass.connect(gain);
    connectPanned(ctx, gain, pan);
    src.start(t);

    const osc = createTrackedOsc(ctx);
    const oscGain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(72, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.5);
    oscGain.gain.setValueAtTime(0.0001, t);
    oscGain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
    osc.connect(oscGain);
    connectPanned(ctx, oscGain, pan);
    osc.start(t);
    osc.stop(t + 0.85);
    return spec.key;
  }

  if (lv === 3) {
    /* 三阶段：剧烈耳鸣一直拖到强制昏迷 */
    const osc = createTrackedOsc(ctx);
    const lfo = createTrackedOsc(ctx);
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();
    const tail = (CONFIG.anomalyComaMs - CONFIG.anomalyStepMs * 2) / 1000
      + CONFIG.comaDelayMs / 1000 + 0.4;

    osc.type = "sine";
    osc.frequency.value = 4200;
    lfo.type = "sine";
    lfo.frequency.value = 19;
    lfoGain.gain.value = 900;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.09, t + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + tail);

    osc.connect(gain);
    connectPanned(ctx, gain, pan);
    osc.start(t);
    lfo.start(t);
    osc.stop(t + tail + 0.05);
    lfo.stop(t + tail + 0.05);
    return spec.key;
  }

  /* 二阶段：背景变闷 */
  const base = 64;
  const dur = 1.5;
  const osc = createTrackedOsc(ctx);
  const lowpass = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(base, t);
  osc.frequency.exponentialRampToValueAtTime(base * 0.55, t + dur);
  lowpass.type = "lowpass";
  lowpass.frequency.value = 170;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.1, t + 0.18);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

  osc.connect(lowpass);
  lowpass.connect(gain);
  connectPanned(ctx, gain, pan);
  osc.start(t);
  osc.stop(t + dur + 0.05);
  return spec.key;
}

/* 旧调试口：仍可按方向 / 等级单独试听，内部统一走 ANOMALY_SOUNDS */
function playAnomalyCue(dir) {
  const view = ANOMALY_VIEWS.indexOf(dir) >= 0 ? dir : "left";
  const kind = activeAnomalyType && activeAnomalySide === view
    ? activeAnomalyType
    : ANOMALY_DEFAULT_TYPE[view];
  return playAnomalySound(kind, 1);
}

function playAnomalyStep(level, dir) {
  const view = ANOMALY_VIEWS.indexOf(dir) >= 0 ? dir : "left";
  const kind = activeAnomalyType && activeAnomalySide === view
    ? activeAnomalyType
    : ANOMALY_DEFAULT_TYPE[view];
  return playAnomalySound(kind, level);
}

/* 昏迷：一切声音往下沉，最后只剩一条直线 */
function playComaSound() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();

  playSound("clockCrash", { volume: 0.3, rate: 0.85 });
  const t = ctx.currentTime;
  const osc = createTrackedOsc(ctx);
  const lowpass = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(140, t);
  osc.frequency.exponentialRampToValueAtTime(28, t + 1.6);
  lowpass.type = "lowpass";
  lowpass.frequency.setValueAtTime(600, t);
  lowpass.frequency.exponentialRampToValueAtTime(90, t + 1.6);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.16, t + 0.08);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);

  osc.connect(lowpass);
  lowpass.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 1.85);
}

/* ---------- 第 7 天：背景心电心跳 ----------
   第 n 题时音量 = 0.02 + n×0.028（原来 n×0.016 太轻，被 ECG 底噪盖住），
   间隔从 1060ms 缩到 620ms。
   playHeartbeatSound() 是"这一下"的一声双跳；startHeartbeat() 让它在
   第 7 天循环，setHeartbeatLevel() 每答一题把它调大调急；
   increaseDay7Tension() 同时拧大常驻的 ecg_beep.mp3。 */
function clampHeartbeatLevel(level) {
  const n = Number(level);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(10, Math.round(n)));
}

function heartbeatInterval(level) {
  return Math.max(
    CONFIG.heartbeatMinMs,
    CONFIG.heartbeatBaseMs - (clampHeartbeatLevel(level) - 1) * 49
  );
}

function heartbeatThump(ctx, at, volume, freq) {
  const osc = createTrackedOsc(ctx);
  const lowpass = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, at);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * 0.55), at + 0.13);
  lowpass.type = "lowpass";
  lowpass.frequency.value = 180;

  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.17);

  osc.connect(lowpass);
  lowpass.connect(gain);
  gain.connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.2);
}

function playHeartbeatSound(level = state.heartbeatLevel || 1) {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();

  const n = clampHeartbeatLevel(level);
  const volume = Math.min(0.32, 0.02 + n * 0.028);
  const t = ctx.currentTime;
  heartbeatThump(ctx, t, volume, 72 + n * 1.5);
  heartbeatThump(ctx, t + 0.19, volume * 0.68, 64 + n);
}

function startHeartbeat(level = state.heartbeatLevel || 1) {
  const day = currentDay();
  if (!day || day.day !== 7 || state.phase === "ending") return;

  state.heartbeatLevel = clampHeartbeatLevel(level);
  if (state.heartbeatTimer) return;

  playHeartbeatSound(state.heartbeatLevel);
  state.heartbeatTimer = window.setInterval(() => {
    const now = currentDay();
    if (!now || now.day !== 7 || state.phase === "ending") {
      stopHeartbeat();
      return;
    }
    playHeartbeatSound(state.heartbeatLevel);
  }, heartbeatInterval(state.heartbeatLevel));
}

function setHeartbeatLevel(level) {
  const next = clampHeartbeatLevel(level);
  if (!state.heartbeatTimer) return;

  window.clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = 0;
  startHeartbeat(next);
}

function stopHeartbeat() {
  if (state.heartbeatTimer) {
    window.clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = 0;
  }
  state.heartbeatLevel = 0;
}

/* ---------- 第 7 天：旁观者巨物压迫（三视角） ----------
   每答一题，病房里多站一个黑影，最多七个。
   队列按题数铺开：中 3 → 左 2 → 右 2。
   中视角是 iPad 背后的巨影 + 两侧巨型；左右视角各两只
   .w-left-side / .w-right-side，玩家转头看窗户或门时同样被贴脸巨影填满。
   z-index 最高 5，问卷(30)永远在上；人影仍是纯 CSS，不挡点击。 */
const watcherConfigs = [
  { view: "center", cls: "w-center-back" },
  { view: "left", cls: "w-left-side" },
  { view: "right", cls: "w-right-side" },
  { view: "center", cls: "w-left-big" },
  { view: "center", cls: "w-right-big" },
  { view: "left", cls: "w-left-side" },
  { view: "right", cls: "w-right-side" }
];
let watcherIndex = 0;

function clearWatchers() {
  document.querySelectorAll(".watcher").forEach(function (el) {
    el.remove();
  });
  watcherIndex = 0;
}

function spawnWatcher() {
  const day = currentDay();
  if (!day || day.day !== 7) return null;
  if (watcherIndex >= Math.min(CONFIG.watcherMax, watcherConfigs.length)) return null;

  const config = watcherConfigs[watcherIndex];
  const sceneView = document.getElementById("view-" + config.view) || document.querySelector(".room-world");
  if (!sceneView) return null;

  const viewer = document.createElement("div");
  viewer.className = "watcher " + config.cls;
  viewer.setAttribute("aria-hidden", "true");
  sceneView.appendChild(viewer);

  /* 先落 DOM 并强制重排，再让 opacity 从 0 过渡到目标值；
     否则浏览器会把"插入 + 显示"合成一帧，3 秒的浮现就没了。
     var() 交给 CSS 决定最终透明度：远处那只保留 0.8。 */
  void viewer.offsetWidth;
  viewer.style.opacity = "var(--w-opacity, 0.95)";
  viewer.classList.add("is-visible");
  watcherIndex += 1;
  return viewer;
}

function getWatcherState() {
  return {
    spawned: watcherIndex,
    poolSize: watcherConfigs.length,
    inDom: document.querySelectorAll(".watcher").length,
    visible: document.querySelectorAll(".watcher.is-visible").length
  };
}

/* 脑死亡：监护仪从心跳变成极长的一声"滴——" */
function playBraindeadBeep() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();

  const t = ctx.currentTime;
  const osc = createTrackedOsc(ctx);
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(1040, t);
  osc.frequency.linearRampToValueAtTime(880, t + 4.2);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.12, t + 0.06);
  gain.gain.setValueAtTime(0.12, t + 3.4);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 4.6);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 4.7);
}

/* ---------- 异象触发 / 逼近 / 消除 ----------
   三档时间线全部由 anomalyTimers 数组持有：
     0s   阶段 1     5s   阶段 2     10s  阶段 3     15s  强制昏迷
   眨眼成功 / 昏迷 / 换天时 clearAnomalyTimers() 一次性 clearTimeout。 */

/* 只清定时器数组，不动状态：看错方向重排时间线时用 */
function clearAnomalyTimerList() {
  anomalyTimers.forEach(function (timer) {
    window.clearTimeout(timer);
  });
  anomalyTimers = [];
}

/* 彻底清场：定时器 + 状态 + 所有视觉类名 / data 属性 */
function clearAnomalyTimers() {
  clearAnomalyTimerList();
  isAnomalyActive = false;
  activeAnomalySide = null;
  activeAnomalyType = null;
  anomalyView = null;
  anomalyLevel = 0;
  anomalyStage = 0;
  clearAnomalies();
  clearGhostFigures();
  /* 玻璃里那个人影也必须回到隐身态：摘掉 visual-window-ghost，
     再走一次"当场断电"，眨眼成功时它才是"啪"一下没的。 */
  resetWindowGhost();
  applyAnomalyVisuals();
  /* 放在 applyAnomalyVisuals 之后：先把阶段类摘干净，再钉死血泊的
     内联隐藏值，否则刚撤内联的阶段类会让血迹闪回一帧。 */
  resetDoorBlood();

  /* 视觉没了，声音也不能留。
     眨眼成功走的是 clearAnomaly() → 这里；以前只清定时器，
     素材层最长 2.2 秒、Stage3 合成耳鸣最长约 5.4 秒会继续响，
     玩家会以为异象没擦掉。统一在这里真停，重复调用是空操作。 */
  stopSceneAudio();
}

/* 方位 / 类型归一化。旧调试口 triggerAnomaly("ghost" | "blood") 仍能工作。 */
function normalizeAnomalySide(value) {
  let view = String(value || "").toLowerCase();
  if (view === "ghost") view = "right";
  else if (view === "blood") view = "left";

  /* 时钟挂在中间病床上方的墙上：它属于中间视角，不是抬头看的天花板。
     tablet 黑影也走 center，两者都不参与随机方位池。 */
  if (view === "center") return "center";

  if (ANOMALY_VIEWS.indexOf(view) === -1) {
    view = ANOMALY_VIEWS[Math.floor(Math.random() * ANOMALY_VIEWS.length)];
  }
  return view;
}

function normalizeAnomalyType(value, view) {
  const key = String(value || "").toLowerCase();
  if (ANOMALY_VISUALS[key] && ANOMALY_SOUNDS[key]) return key;
  if (key === "knock_left_curtain" || key === "curtain") return "glass_curtain";
  if (key === "knock_left" || key === "knockglass" || key === "window") return "glass";
  if (key === "knock_right" || key === "knockmetal" || key === "locker") return "locker";
  if (key === "door_blood" || key === "door" || key === "knockdoor") return "door";
  if (key === "clock" || key === "tick") return "clock";
  if (key === "tablet_shadow" || key === "tablet" || key === "ipad") return "tablet";
  return ANOMALY_DEFAULT_TYPE[view] || "glass";
}

/* 进入某一阶段：只刷新视觉与音效，不负责排下一个定时器 */
function setAnomalyStage(stage) {
  if (!isAnomalyActive) return;

  anomalyStage = Math.max(1, Math.min(3, Number(stage) || 1));
  anomalyLevel = anomalyStage;
  applyAnomalyVisuals();
  playAnomalySound(activeAnomalyType, anomalyStage);
}

/* 按 5 / 10 / 15 秒排三根定时器，每根都进数组 */
function scheduleAnomalyTimeline() {
  anomalyTimers.push(window.setTimeout(function () {
    setAnomalyStage(2);
  }, CONFIG.anomalyStepMs));

  anomalyTimers.push(window.setTimeout(function () {
    setAnomalyStage(3);
  }, CONFIG.anomalyStepMs * 2));

  anomalyTimers.push(window.setTimeout(function () {
    if (!isAnomalyActive) return;
    triggerComa();
  }, CONFIG.anomalyComaMs));
}

/* 入口：startAnomalySequence("left", "glass") 可在控制台直接调。
   side 与 type 分开传：视觉查 ANOMALY_VISUALS，音效查 ANOMALY_SOUNDS。
   options.noTimeline：不排 5/10/15 秒倒计时（Day7 的强制异象用）；
   options.startStage：起手就是第几阶，默认 1。老调用不传参数，行为不变。 */
function startAnomalySequence(side, type, options) {
  if (state.phase === "ending" || state.phase === "interlude") return false;
  if (!dom.anomalyCue) return false;
  if (isAnomalyActive) return false;

  /* 上一桩异象可能还没响完（3 级耳鸣会拖 5 秒）：先硬停、再摘层。
     不这么做的话，两次异象叠在一起，玩家听到的是两套敲击。 */
  stopSceneAudio();
  stripSceneClasses(true);
  clearAnomalyTimers();

  const view = normalizeAnomalySide(side);
  const kind = normalizeAnomalyType(type, view);
  const opts = options || {};
  const startStage = Math.max(1, Math.min(3, Number(opts.startStage) || 1));

  isAnomalyActive = true;
  activeAnomalySide = view;
  activeAnomalyType = kind;
  anomalyView = view;
  anomalyStage = startStage;
  anomalyLevel = startStage;

  applyAnomalyVisuals();
  playAnomalySound(kind, startStage);
  sayBlinkNote("……哪里不对。");

  /* Day7 的强制异象没有昏迷倒计时：不是把表调长，是根本不排。 */
  if (!opts.noTimeline) scheduleAnomalyTimeline();
  return view;
}

/* =========================================================
   Day 7 · 终极惊吓：答题必起 + 眨眼反噬
   ---------------------------------------------------------
   普通日子：异象靠调度器抽签，眨眼看对方向就能擦掉。
   最后一天：每次作答都从 left / right / up 里抽一个方向，
   确定性地起一桩 ghost，且不排 15 秒昏迷表 —— 它不靠倒计时
   吓人，靠"一直在"吓人。眨眼也不是解药：眼皮合上的那一瞬
   它反而被推到 Stage 3，并借内联样式继续放大 / 往镜头贴。
   只有 cleanSlate()（换天 / 重开 / 进结局）能真正清掉。
   ========================================================= */

/* 把黑影再推近一点：CSS 的 level-3 只到 scale(2)，
   这里用内联样式叠加 Day7 的累计眨眼次数，放大并往画面中心挪。
   只作用于 Day7 当前这一只 .ghost-figure.show，不碰别的图层。 */
function applyDay7GhostEscalation() {
  if (dayNumber() !== 7 || !isAnomalyActive) return;

  const ghost = document.querySelector(".ghost-figure.show");
  if (!ghost) return;

  const n = Math.min(5, day7BlinkEscalation);
  const base = anomalyStage >= 3 ? 2 : 1.2 + anomalyStage * 0.3;
  const scale = base + n * 0.28;
  const blurPx = Math.min(4, 1 + n * 0.6);
  const edge = Math.max(0.5, 5 - n * 0.9);

  ghost.style.transformOrigin = ghost.classList.contains("ghost-pos-up")
    ? "50% 50%"
    : "50% 100%";
  ghost.style.filter = "blur(" + blurPx.toFixed(1) + "px)";

  if (ghost.classList.contains("ghost-pos-up")) {
    ghost.style.top = Math.max(2, 10 - n * 1.3).toFixed(1) + "vh";
    ghost.style.left = "50%";
    ghost.style.right = "";
    ghost.style.bottom = "";
    ghost.style.transform =
      "translateX(-50%) rotate(180deg) scale(" + scale.toFixed(2) + ")";
  } else if (ghost.classList.contains("ghost-pos-left")) {
    ghost.style.left = edge.toFixed(1) + "vw";
    ghost.style.right = "";
    ghost.style.top = "";
    ghost.style.bottom = "30%";
    ghost.style.transform = "scale(" + scale.toFixed(2) + ")";
  } else {
    ghost.style.right = edge.toFixed(1) + "vw";
    ghost.style.left = "";
    ghost.style.top = "";
    ghost.style.bottom = "30%";
    ghost.style.transform = "scale(" + scale.toFixed(2) + ")";
  }
}

/* 换题重抽前撤掉上一只的内联位移，免得 transform / left 串到新方向 */
function resetDay7GhostEscalation() {
  document.querySelectorAll(".ghost-figure").forEach(function (ghost) {
    ["transform", "filter", "top", "right", "bottom", "left", "transformOrigin"]
      .forEach(function (name) {
        ghost.style[name] = "";
      });
  });
}

/* 每次作答调用一次：方向随机，触发本身是必然的。
   不经过 checkAnomalyTrigger —— 那条线有配额和 5 秒闸门，
   留给 Day3~6 用；Day7 不走概率。 */
function forceDay7Anomaly() {
  if (dayNumber() !== 7) return false;
  if (state.phase === "ending" || state.phase === "interlude" || state.phase === "boot") return false;
  if (!dom.anomalyCue) return false;

  const sides = ["left", "right", "up"];
  const side = sides[Math.floor(Math.random() * sides.length)];
  /* 眨过眼之后，新题里出现的第一眼就已经是更高的阶 */
  const startStage = Math.min(3, 1 + day7BlinkEscalation);

  resetDay7GhostEscalation();
  clearAnomalyTimers();

  const started = startAnomalySequence(side, "ghost", {
    noTimeline: true,
    startStage: startStage
  });
  if (!started) return false;

  day7ForcedAnomaly = true;
  applyDay7GhostEscalation();
  return true;
}

/* 眨眼那一下的耳鸣：短促、高频，和长尾的异象音错开音色。
   节点走 createTrackedOsc，换题 / 换天时 stopSceneAudio() 会真停。 */
function playDay7BlinkTinnitus() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") ctx.resume();

  const t = ctx.currentTime;
  const osc = createTrackedOsc(ctx);
  const lfo = createTrackedOsc(ctx);
  const lfoGain = ctx.createGain();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(4200, t);
  osc.frequency.exponentialRampToValueAtTime(2600, t + 1.2);
  lfo.type = "sine";
  lfo.frequency.value = 27;
  lfoGain.gain.value = 700;
  lfo.connect(lfoGain);
  lfoGain.connect(osc.frequency);

  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.08, t + 0.04);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);

  osc.connect(gain);
  connectPanned(ctx, gain, 0);
  osc.start(t);
  lfo.start(t);
  osc.stop(t + 1.25);
  lfo.stop(t + 1.25);
}

/* Day 5 题 10：平板背后的黑影。
   不排 5/10/15 秒三档，只留一根 3 秒定时器；这根表同样挂在
   anomalyTimers 上，所以眨眼成功 / 昏迷 / 换天时会被一次清干净。 */
function startTabletShadowSequence() {
  if (state.phase === "ending" || state.phase === "interlude") return false;
  if (!dom.anomalyCue || isAnomalyActive) return false;

  stopSceneAudio();
  stripSceneClasses(true);
  clearAnomalyTimers();

  isAnomalyActive = true;
  activeAnomalySide = "center";
  activeAnomalyType = "tablet";
  anomalyView = "center";
  anomalyStage = 1;
  anomalyLevel = 1;

  applyAnomalyVisuals();
  playAnomalySound("tablet", 1);
  sayBlinkNote("……屏幕后面有东西。快眨眼。");

  anomalyTimers.push(window.setTimeout(function () {
    if (!isAnomalyActive || activeAnomalyType !== "tablet") return;
    triggerComa();
  }, CONFIG.tabletShadowMs));
  return true;
}

/* 旧入口：triggerAnomaly("left" | "right" | "up" | "ghost" | "blood") */
function triggerAnomaly(dir) {
  const raw = String(dir || "").toLowerCase();
  const legacyType = raw === "ghost" || raw === "blood" ? raw : null;
  return startAnomalySequence(raw, legacyType);
}

/* =========================================================
   6.5 异象调度器（Anomaly Director）
   ---------------------------------------------------------
   一句话：题目只负责"问"，这里负责"什么时候吓"。

   为什么要独立出来：
     以前"哪一题演什么"写死在 gameData 的 scare 字段里。
     改剧本 = 改数据，加一天 = 给十道题挨个编特效，而且
     "第 2 天必熄一次灯""第 3 天掀窗帘"这种关键节拍，
     一改题号就全错位，还会出现同一道题里两桩异象抢图层。
     现在数据是纯文本，演出由这里的"配额 + 闸门"决定。

   三条规则：
     ① 每天不重复：启动时从 4 种里无放回抽 count 个，抽完为止；
     ② 至少隔 5 秒：lastAnomalyAt 是硬闸门，不是概率；
     ③ 配额兜底：剩余题数不够时强制触发，保证一天真能演满
        （第 6 天要 4 桩，单靠 40% 的骰子会漏）。
   ========================================================= */

/* 四种异象：kind 是调度器内部的名字，(side, type) 是演出参数。
   window → 左边的窗；locker / door 都在右墙；clock 挂在正前方墙上。
   做成数据表的好处：加第五种只要在表里加一行，再在
   ANOMALY_VISUALS / ANOMALY_SOUNDS 里补三阶，别处不用动。 */
const ANOMALY_KINDS = {
  window: { side: "left", type: "glass", label: "窗户" },
  locker: { side: "right", type: "locker", label: "储物柜" },
  door: { side: "right", type: "door", label: "门" },
  clock: { side: "center", type: "clock", label: "时钟" }
};

/* 抽签池：只定义"有哪几种"，每次启动都会打乱后抽 */
const ANOMALY_KIND_POOL = ["window", "locker", "door", "clock"];

/* 每天的演出配额
     anomalies : 当天最多演几桩（0 = 这天一桩都不演）
     lightsOff : 当天熄灯次数的上限（rollLightsOffCount 在 0~上限之间抽）
   Day 1~3 一律 0：开场三天绝不随机熄灯，屏幕只按剧本变色。
   Day 4~6 上限 2：每天抽 0 / 1 / 2 次，玩家把灯拉回来后还能再灭。
   Day 7 不给配额：那天全程是剧本，不能被随机异象打断。 */
const DAY_EFFECT_PLAN = {
  1: { anomalies: 0, lightsOff: 0 },
  2: { anomalies: 0, lightsOff: 0 },
  3: { anomalies: 1, lightsOff: 0 },
  4: { anomalies: 2, lightsOff: 2 },
  5: { anomalies: 3, lightsOff: 2 },
  6: { anomalies: 4, lightsOff: 2 },
  7: { anomalies: 0, lightsOff: 0 }
};

/* 当天到底熄几次灯：只有 Day 4~6 参与抽签，结果必然是 0 / 1 / 2。
   用 plans 里的上限而不是写死 3，是为了以后调档只改表、不改算法。
   Day 1~3 直接返回 0 —— 不是"概率低"，是根本没有这个入口。 */
function rollLightsOffCount(dayNumber, plan) {
  const number = Number(dayNumber);
  if (!(number >= 4 && number <= 6)) return 0;
  const cap = plan && Number.isFinite(plan.lightsOff) ? plan.lightsOff : 2;
  return Math.floor(Math.random() * (cap + 1));
}

/* 调度器状态：全部集中在一个对象里，换天时整块重置。
   pending 只存"还没演的种类"；fired 只用于调试口与测试断言。 */
const anomalyDirector = {
  day: 0,
  pending: [],
  fired: [],
  lightsOffCount: 0,   // 今天随机额度抽到几次（0 / 1 / 2）
  lightsOffLeft: 0,    // 还没用掉的随机额度
  lightsOffAt: [],     // 只记随机额度用掉的时刻
  /* Day2 末题的剧本熄灯单独记账：它不抽签、不扣 lightsOffLeft，
     混进 lightsOffAt 会让"次数"和"时间戳条数"永远对不上。 */
  scriptedLightsOffAt: [],
  /* Day2 末题剧本熄灯：与上面的随机额度完全分开记账，
     换天重置；一次作答只会记一次。 */
  day2FinalLightsOffFired: false,
  lastAnomalyAt: -Infinity
};

/* 洗牌：Fisher–Yates，不用 sort(() => Math.random() - 0.5)。
   后者在 V8 上的分布并不均匀，抽 4 取 2 时"窗户"的命中率会明显偏低，
   玩家连着几天看不到同一类异象，很难判断是不是坏了。 */
function shuffleKinds(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/* 进某一天时调用一次（startDay 里，cleanSlate 之后）。
   只做三件事：抽异象配额、定熄灯次数、把闸门重置。
   lastAnomalyAt 置 -Infinity 而不是 now：
   新的一天第一题就该允许触发，不必等满 5 秒。 */
function initDayDirector(day) {
  const number = day && day.day ? day.day : 0;
  const plan = DAY_EFFECT_PLAN[number] || { anomalies: 0, lightsOff: 0 };

  anomalyDirector.day = number;
  /* Day3 只有一桩，剧本指定必须是窗户（左视图人影）：
     不洗牌、不抽签，pending 里只放 window。
     其他天仍走原来的 Fisher–Yates 洗牌 + 配额截取，逻辑不变。 */
  anomalyDirector.pending =
    number === 3 ? ["window"] : shuffleKinds(ANOMALY_KIND_POOL).slice(0, plan.anomalies);
  anomalyDirector.fired = [];
  anomalyDirector.lightsOffCount = rollLightsOffCount(number, plan);
  anomalyDirector.lightsOffLeft = anomalyDirector.lightsOffCount;
  anomalyDirector.lightsOffAt = [];
  anomalyDirector.scriptedLightsOffAt = [];
  anomalyDirector.day2FinalLightsOffFired = false;
  anomalyDirector.lastAnomalyAt = -Infinity;

  return getDirectorState();
}

/* 调试口 / 测试断言：一次读全（都是拷贝，外部改不动内部状态） */
function getDirectorState() {
  return {
    day: anomalyDirector.day,
    pending: anomalyDirector.pending.slice(),
    fired: anomalyDirector.fired.slice(),
    lightsOffCount: anomalyDirector.lightsOffCount,
    lightsOffLeft: anomalyDirector.lightsOffLeft,
    lightsOffAt: anomalyDirector.lightsOffAt.slice(),
    scriptedLightsOffAt: anomalyDirector.scriptedLightsOffAt.slice(),
    day2FinalLightsOffFired: anomalyDirector.day2FinalLightsOffFired,
    lastAnomalyAt:
      anomalyDirector.lastAnomalyAt === -Infinity
        ? null
        : Math.round(anomalyDirector.lastAnomalyAt),
    gapMs: CONFIG.anomalyMinGapMs
  };
}

/* 当前题之后还剩几题（不含当前题）。
   调度器的两个"兜底"都靠它判断：还剩几口气，够不够演完配额。 */
function questionsLeftAfterCurrent() {
  const day = currentDay();
  if (!day) return 0;
  return Math.max(0, day.questions.length - state.index - 1);
}

/* 闸门：距离上一桩满 5 秒才放行。
   用 performance.now() 而不是 Date.now()：系统时间被改、
   或者页面被挂起后恢复，Date.now() 会一次跳过几十秒，
   闸门就形同虚设。 */
function anomalyGapOpen(now) {
  return now - anomalyDirector.lastAnomalyAt >= CONFIG.anomalyMinGapMs;
}

/* 配额告急时补的一根表：到闸门打开的那一刻再问一次调度器。
   为什么需要它 —— 闸门只认时间，不认题号。玩家如果答得飞快
   （每题 1 秒），第 6 天要演的 4 桩会被"5 秒冷却"卡掉一半，
   走到最后一题时配额还没用完。有了这根表，冷却一结束就补发，
   既不会破坏 5 秒间隔，也不要求玩家停下来等。
   表本身走 window.setTimeout（顶部已接管），换天时会被一次清掉。 */
function armDirectorRecheck(delayMs, attempt) {
  if (state.phase !== "answering") return;
  const wait = Math.max(160, Math.round(delayMs));
  const tried = Number(attempt) || 0;
  window.setTimeout(function () {
    if (state.phase !== "answering") return;
    const fired = checkAnomalyTrigger();
    /* 到点时若正好卡在 busy / 冷却里，配额不能就这么丢了；
       再补最多两次，仍失败就留给下一次作答（避免无限排表）。 */
    if (!fired && tried < 2 && !isAnomalyActive && anomalyDirector.pending.length) {
      armDirectorRecheck(CONFIG.anomalyMinGapMs, tried + 1);
    }
  }, wait);
}

/* 答题循环每推进一步调用一次（见 handleOption 换题后的回调）。
   返回 true 表示这一下真的起了一桩，方便调试口与测试用。 */
function checkAnomalyTrigger() {
  if (!anomalyDirector.pending.length) return false;
  if (state.phase !== "answering") return false;
  if (state.busy) return false;             // 换题那 0.4 秒不插
  if (isAnomalyActive) return false;        // 上一桩还没被眨眼处理掉

  /* 配额兜底：剩下的题不够把 pending 演完，就别再掷骰子，直接演。
     例：第 6 天 4 桩，走到第 8 题只剩 2 题 → 必须开始强制。 */
  const mustFire =
    questionsLeftAfterCurrent() <= anomalyDirector.pending.length;

  const now = performance.now();
  if (!anomalyGapOpen(now)) {
    /* 冷却里：如果已经"等不起"了，就等到点自动补发，
       而不是干等玩家再答一题 */
    if (mustFire) {
      armDirectorRecheck(anomalyDirector.lastAnomalyAt + CONFIG.anomalyMinGapMs - now);
    }
    return false;
  }

  if (!mustFire && Math.random() > CONFIG.anomalyChancePerAnswer) return false;

  const kind = anomalyDirector.pending[0];
  const spec = ANOMALY_KINDS[kind];

  /* 表里没有的脏数据：丢掉，别让它堵住整个队列 */
  if (!spec) {
    console.warn("[anomaly] 未知种类，已丢弃：" + kind);
    anomalyDirector.pending.shift();
    return false;
  }

  /* 起不来（正在结局 / 过场 / 图层缺失）就不消耗配额，下一次再来 */
  const started = startAnomalySequence(spec.side, spec.type);
  if (!started) return false;

  anomalyDirector.pending.shift();
  anomalyDirector.lastAnomalyAt = now;
  anomalyDirector.fired.push({
    kind,
    side: spec.side,
    type: spec.type,
    at: Math.round(now)
  });
  return true;
}

/* Day 2 最后一题的剧本熄灯。
   ---------------------------------------------------------
   这是唯一不受调度器配额约束的熄灯：只看三件事——
   ① 当前是第 2 天；② state.index 指向当天最后一题；
   ③ 题干精确等于剧本里的那句（防止以后加题/换题误触发）。
   触发点在 renderQuestion()：题目刚写进 DOM 的那一帧就 setLights(true)，
   玩家第一眼看到的就是黑掉的病房，不必先答一道题。
   已手动关灯时只记一次"演过了"，不重复扣状态。 */
const DAY2_FINAL_LIGHTS_OFF_TEXT = "如果提前知道会梦到那个人，您还会入睡吗？";

function isDay2FinalLightsOffQuestion(day, index) {
  if (!day || day.day !== 2) return false;
  if (!Array.isArray(day.questions) || index !== day.questions.length - 1) return false;
  const question = day.questions[index];
  return !!question && question.text === DAY2_FINAL_LIGHTS_OFF_TEXT;
}

function forceDay2FinalLightsOff() {
  const day = currentDay();
  if (!isDay2FinalLightsOffQuestion(day, state.index)) return false;
  if (state.phase !== "answering") return false;
  if (anomalyDirector.day2FinalLightsOffFired) return false;

  /* 无论灯现在是不是黑的，这一幕都算演过了：
     手动关灯后答末题，不能再叠第二次，也不能提前拍黑幕。 */
  anomalyDirector.day2FinalLightsOffFired = true;
  if (!state.lightsOff) {
    setLights(true);
    anomalyDirector.scriptedLightsOffAt.push(Math.round(performance.now()));
  }
  return true;
}

/* 熄灯：与异象平行的另一条线，互不占用配额。
     Day 1~3 一次都不抽（永不随机熄灯）；
     Day 4~6 每天抽 0 / 1 / 2 次额度，玩家拉灯绳开灯后还能再灭一次；
     Day 7 剧本日，永不。
   ⚠️ 必须"同步"生效（setLights 直接改类名），不能排 setTimeout：
      当天最后一题会在点击的同一帧落下黑幕，延后 200ms 再灭灯，
      玩家只会看到一片黑，等于没演。
   ⚠️ 也不走 triggerScare：那套是"演一下"，而熄灯是"改状态"，
      要一直黑到玩家自己拉灯绳。 */
function checkLightsOffTrigger() {
  if (anomalyDirector.lightsOffLeft <= 0) return false;
  if (state.lightsOff) return false;        // 已经黑着，不重复计数
  if (state.phase !== "answering") return false;

  /* 最后一题不点灯：那一刻 cutToBlack 已经接管画面，
     灭了也看不见，白白浪费当天额度里的一次机会。 */
  const left = questionsLeftAfterCurrent();
  if (left <= 0) return false;

  /* 兜底：额度快过期了就别再掷骰子（例：抽到 2 次、只剩两题可用）→ 必定用掉。
     灯已经黑着时上面直接 return，不会在这里白白扣额度。 */
  const mustFire = left <= anomalyDirector.lightsOffLeft;
  if (!mustFire && Math.random() > CONFIG.lightsOffChancePerAnswer) return false;

  setLights(true);
  anomalyDirector.lightsOffLeft -= 1;
  anomalyDirector.lightsOffAt.push(Math.round(performance.now()));
  return true;
}

/* 看错方向 / 第 7 天：立刻跳一级，并把剩余倒计时整体重排（加速惩罚）。
   旧定时器先全部 clearTimeout，绝不留下上一轮的三根表。 */
function accelerateAnomaly() {
  if (!isAnomalyActive) return;

  clearAnomalyTimerList();
  const next = Math.min(3, anomalyStage + 1);
  setAnomalyStage(next);

  if (next < 3) {
    anomalyTimers.push(window.setTimeout(function () {
      setAnomalyStage(3);
    }, Math.round(CONFIG.anomalyStepMs / 2)));
  }

  anomalyTimers.push(window.setTimeout(function () {
    if (!isAnomalyActive) return;
    triggerComa();
  }, CONFIG.anomalyStepMs));
}

/* 消除：停表、清层、归零。眨眼成功与换天清场都走这里。 */
function clearAnomaly() {
  clearAnomalyTimers();
}

/* ---------- 昏迷 ---------- */
function clearComaTimers() {
  state.comaTimers.forEach(function (timer) {
    window.clearTimeout(timer);
  });
  state.comaTimers = [];
  if (dom.comaScreen) {
    dom.comaScreen.classList.remove("is-open");
    dom.comaScreen.setAttribute("aria-hidden", "true");
  }
}

/* 异象拖到 3 级没人处理，或看错方向把它逼到 3 级：主角昏迷。
   清场 → 黑屏 → comaCount++ → 3 次进脑死亡，否则直接进下一天。 */
function triggerComa() {
  if (state.phase === "ending") return;

  /* 昏迷也走同一套数组清场：三根定时器一根都不留 */
  clearAnomalyTimers();
  resetBlink();
  dom.body.classList.remove("can-blink");

  comaCount += 1;
  saveGame();

  /* 第三次昏迷：不再走黑屏过场，立刻进入脑死亡结局 */
  if (comaCount >= 3) {
    clearComaTimers();
    clearFlowTimers();
    triggerEndingComa();
    return;
  }

  /* phase 先切到 interlude：过场期间方向键、答题、新异象全部停摆 */
  state.phase = "interlude";
  state.busy = true;
  clearComaTimers();
  clearFlowTimers();

  const screen = dom.comaScreen;
  screen.classList.add("is-open");
  screen.setAttribute("aria-hidden", "false");
  playComaSound();

  /* 0.5s 淡入 → 停 1.1s → 0.5s 淡出，总时长 comaScreenMs */
  state.comaTimers.push(
    window.setTimeout(function () {
      screen.classList.remove("is-open");
      screen.setAttribute("aria-hidden", "true");
    }, CONFIG.comaScreenMs - 500)
  );

  state.comaTimers.push(
    window.setTimeout(function () {
      if (comaCount >= 3) {
        triggerEndingComa();
        return;
      }

      /* 还没到 3 次：直接进下一天，护士会按 comaCount 换交班台词。
         第 7 天没有"下一天"，就重开当天，仍留走到结局的机会。 */
      const next = state.dayIndex + 1;
      startDay(next >= days.length ? state.dayIndex : next);
    }, CONFIG.comaScreenMs)
  );
}

/* ---------- 眨眼动画 ---------- */
function clearBlinkTimers() {
  state.blinkTimers.forEach(function (timer) {
    window.clearTimeout(timer);
  });
  state.blinkTimers = [];
}

function resetBlink() {
  clearBlinkTimers();
  window.clearTimeout(state.blinkNoteTimer);

  state.blinking = false;
  dom.blinkBtn.classList.remove("is-shut", "is-failing");
  dom.blinkOverlay.classList.remove("is-closed", "is-open");
  dom.blinkNote.classList.remove("is-on");
  dom.blinkNote.textContent = "";
}

function sayBlinkNote(text) {
  dom.blinkNote.textContent = text;
  dom.blinkNote.classList.add("is-on");

  window.clearTimeout(state.blinkNoteTimer);
  state.blinkNoteTimer = window.setTimeout(function () {
    dom.blinkNote.classList.remove("is-on");
  }, CONFIG.blinkNoteMs);
}

/* 眼皮落到底那一瞬做的判断。
   Day 1~6：先看方位，看对了才 clearAnomalyTimers；看错就逼近一级。
   Day 7：完全反过来 —— 没有"看对方向"这个解，也不调用任何清除函数。
          眼皮合上时若眼前还没有异象，房间自己长出一个；
          已有的则直接推到 Stage 3，黑影再放大、再贴脸。 */
function resolveBlink() {
  const day = dayNumber();

  /* 天数分界放在最前面：Day7 永远走不到下面的清除分支。 */
  if (day >= 7) return resolveDay7Blink();

  if (!isAnomalyActive) return "none";

  /* 平板黑影只考"3 秒内眨眼"，不考方向：玩家本来就该看着 iPad。 */
  if (activeAnomalyType === "tablet") {
    clearAnomaly();
    return "clean";
  }

  const view = state.lookingUp ? "up" : H_VIEWS[state.hIndex];

  /* 看错方向：立刻跳一级，并把剩下的倒计时整体重排 */
  if (view !== activeAnomalySide) {
    accelerateAnomaly();
    return "wrong";
  }

  /* 看对方向：clearAnomalyTimers 一次性清掉 5 / 10 / 15 秒三根表。
     blinkRecurMs 默认 0 —— 眨眼后绝不再有任何后续反应；
     想恢复第 5-6 天"换个方位回来"，把它设成 320 即可。 */
  clearAnomaly();

  if (CONFIG.blinkRecurMs > 0 && day >= 5 && Math.random() < 0.55) {
    state.blinkTimers.push(
      window.setTimeout(function () {
        if (state.phase === "ending" || state.phase === "interlude") return;
        if (!isAnomalyActive) triggerAnomaly();
      }, CONFIG.blinkRecurMs)
    );
    return "partial";
  }
  return "clean";
}

/* Day7 专用判定：眨眼只会加重，绝不清场。 */
function resolveDay7Blink() {
  day7BlinkEscalation += 1;

  /* 没有异象也不安全：眼皮合拢时房间自己长出一个 */
  if (!isAnomalyActive) forceDay7Anomaly();

  if (isAnomalyActive) {
    /* 兜底：万一有迟到的倒计时表，只清表，不清 isAnomalyActive / 视觉。 */
    clearAnomalyTimerList();

    /* 强制 Stage 3：不调 accelerateAnomaly（它会重排倒计时），
       也不调 clearAnomalyTimers（那会把整桩异象抹掉）。 */
    anomalyStage = 3;
    anomalyLevel = 3;
    applyAnomalyVisuals();
    playDay7BlinkTinnitus();
    applyDay7GhostEscalation();
  }
  return "failed";
}

function blink() {
  if (state.blinking) return;
  if (!blinkReady()) return;
  if (state.phase === "ending" || state.phase === "interlude" || state.phase === "boot") return;

  /* 有没有异象，只决定"眼皮落下时判不判"，不再决定"要不要眨"。
     以前没有未处理的异象就整段 return，按钮点下去一点反应都没有，
     玩家会以为按钮坏了。现在每一次点击都播完整的眼皮开合：
     有异象 → 闭眼那一瞬结算；没异象 → 就只是眨了一下眼。 */
  /* Day7 即使眼前没有异象也要判定：眨眼本身会把它叫出来。
     Day1~6 完全照旧 —— 没异象就只是单纯眨了一下眼。 */
  const judging = dayNumber() >= 7 || isAnomalyActive;

  state.blinking = true;
  clearBlinkTimers();

  dom.blinkBtn.classList.add("is-shut");
  dom.blinkOverlay.classList.remove("is-open");
  /* 读一次布局，让这一帧一定从"睁"开始；
     否则上一轮残留的类会让 transition 被浏览器合并掉 */
  void dom.blinkOverlay.offsetWidth;
  dom.blinkOverlay.classList.add("is-closed");

  /* 全黑 = 处理异象的时机。落地 → 停 blinkHoldMs → 睁眼 */
  state.blinkTimers.push(
    window.setTimeout(function () {
      const result = judging ? resolveBlink() : "none";

      state.blinkTimers.push(
        window.setTimeout(function () {
          dom.blinkOverlay.classList.remove("is-closed");
          dom.blinkOverlay.classList.add("is-open");

          if (result === "failed") {
            dom.blinkBtn.classList.add("is-failing");
            sayBlinkNote("……它们没有走。");
            state.blinkTimers.push(
              window.setTimeout(function () {
                dom.blinkBtn.classList.remove("is-failing");
              }, 900)
            );
          } else if (result === "wrong") {
            dom.blinkBtn.classList.add("is-failing");
            sayBlinkNote("……不对。不是那边。");
            state.blinkTimers.push(
              window.setTimeout(function () {
                dom.blinkBtn.classList.remove("is-failing");
              }, 900)
            );
          } else if (result === "partial") {
            sayBlinkNote("……有什么东西留下来了。");
          } else if (result === "clean") {
            sayBlinkNote("……它不见了。");
          }
          /* result === "none"：只是眨了一下眼，不判定、不说话 */
        }, CONFIG.blinkHoldMs)
      );
    }, CONFIG.blinkCloseMs)
  );

  /* 睁完才解锁：0.5 秒之内连点无效 */
  state.blinkTimers.push(
    window.setTimeout(function () {
      state.blinking = false;
      dom.blinkBtn.classList.remove("is-shut");
      dom.blinkOverlay.classList.remove("is-open");
    }, CONFIG.blinkCloseMs + CONFIG.blinkHoldMs + CONFIG.blinkOpenMs + 50)
  );
}

/* =========================================================
   7.2 天数过场：全黑 → 居中「第 X 天」→ 淡出 → 进当天交班
   ---------------------------------------------------------
   showDayTransition 只负责"那一屏"，返回 Promise；
   beginDay 是"过场 + 真正开始那一天"的统一入口。
   读档 / 调试跳天传 skipTransition:true 可跳过 3 秒等待。
   ---------------------------------------------------------
   ⚠️ 黑屏必须"彻底退场"，不能只把 .show 摘掉：
      只摘类的话元素还是 opacity:0 地挂在 z-index:100000 那一层，
      任何一次合成层抖动、或某个浏览器的透明度取整，
      都会让玩家看到"黑屏压在新一天的病房上"。
      所以淡出结束后统一 display:none，并且等 DOM 全部写完
      才 resolve —— 后续 startDay 接手时，屏幕上不可能还有黑。
   ========================================================= */
let dayTransitionTimers = [];
let dayTransitionToken = 0;
/* 正在等这一次过场结束的 Promise 收尾函数。
   clearSlate 会掐掉过场的定时器，但不 release 的话
   `await beginDay()` 会永远挂着，state.busy 一直是 true（卡死）。
   所以这里留一个引用，硬复位时必须把它兑现。 */
let dayTransitionSettle = null;

/* 硬复位：换天被别的流程打断（重开 / 结局）时调用 */
function clearDayTransition() {
  dayTransitionTimers.forEach((timer) => window.clearTimeout(timer));
  dayTransitionTimers = [];
  dayTransitionToken += 1;

  /* 先摘引用再兑现：兑现里还会再判一次，不会重复 resolve */
  const settle = dayTransitionSettle;
  dayTransitionSettle = null;

  /* 黑幕接力标记一起作废：这次换天已经不成立了 */
  blackCurtainDown = false;

  const overlay = dom.dayTransition;
  if (overlay) {
    overlay.classList.remove("show", "is-cut");
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.display = "none";
  }

  /* overlay 缺失也要兑现，否则 await beginDay 会永久挂起 */
  if (typeof settle === "function") settle();
}

function showDayTransition(dayNumber) {
  /* 心电图/结局曲必须在这里真停；钟表声不在此列 ——
     「黑屏过场里钟还在走」是用户明确要保留的演出效果，见 0.215。 */
  const overlay = dom.dayTransition;
  if (!overlay) return Promise.resolve(dayNumber);

  /* 上一屏是不是"档期内的那块黑"（答完最后一题 → DAY XX 结束）。
     是的话，这一层「第 X 天」必须直接接在黑上，不能再淡入一次：
     1s 的 opacity 0→1 会让病房在下面明明白白露一秒，正是闪屏。
     取走即消费，cleanSlate 随后会把标记归零。 */
  const fromBlackout = blackCurtainDown;

  /* ⓪ 黑屏的第一毫秒就要死寂：心电图是常驻 loop，
        不能等 cleanSlate 走完流程，这里先单独掐一次。
        必须是真停（pause + currentTime=0），不是把音量拧小。
        结局 BGM 同理 —— 它不归 cleanSlate 管，这里必须点名。 */
  stopEcgBgm();
  stopEndingBgm();

  /* ① 旧世界先归零：上一次过场没走完的定时器、上一题还在响的敲击、
        没撤干净的异象层、任何还排着队的 setTimeout / setInterval，
        全部在"第 X 天"亮起来之前死掉。
        cleanSlate 里的 clearDayTransition 会把令牌 +1，
        所以新令牌必须在它之后取，否则这一段永远等不到 display:none。 */
  cleanSlate();
  state.busy = true;
  state.phase = "interlude";

  const token = ++dayTransitionToken;

  return new Promise((resolve) => {
    const text = dom.dayTransitionText;
    const day = days.find((item) => item.day === dayNumber);
    const label = (day && day.dayTitle) || "第 " + dayNumber + " 天";

    /* 这一次过场的唯一收尾口：正常淡出走它，
       被 cleanSlate / clearDayTransition 打断也走它（见那个函数）。
       没有它，一次被掐断的过场会让 await beginDay 永远等下去。 */
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (dayTransitionSettle === settle) dayTransitionSettle = null;
      resolve(dayNumber);
    };
    dayTransitionSettle = settle;

    text.textContent = label;

    /* 先把 display 打开再改 opacity：
       display:none 的元素不参与过渡，直接加 .show 会一帧跳到全黑。 */
    overlay.style.display = "flex";
    overlay.setAttribute("aria-hidden", "false");
    overlay.classList.remove("show");

    /* 接力态：不淡入，直接全黑（.is-cut = transition:none + opacity:1）。
       与上一帧的「DAY XX 结束」是同一块黑，玩家看不到任何接缝。 */
    if (fromBlackout) {
      overlay.classList.add("is-cut");
      void overlay.offsetWidth;
      overlay.classList.add("show");
    } else {
      overlay.classList.remove("is-cut");
      /* 强制回读一帧：连续两次过场时淡入能从头播，不会直接停在终态 */
      void overlay.offsetWidth;
      overlay.classList.add("show");
    }

    const holdTimer = window.setTimeout(() => {
      /* 退场前必须摘掉 .is-cut：它是 transition:none，
         不摘的话下面的 opacity:0 会"啪"地跳成黑→亮，不是淡出。
         摘掉后 .show 仍在，opacity 还是 1，所以这一帧不会闪。 */
      overlay.classList.remove("is-cut");
      void overlay.offsetWidth;
      overlay.classList.remove("show");

      const fadeTimer = window.setTimeout(() => {
        /* 只认最后一次过场：被打断的那一次不许再动 DOM */
        if (token === dayTransitionToken) {
          overlay.setAttribute("aria-hidden", "true");
          overlay.style.display = "none";
          overlay.classList.remove("show");
          /* 顺手把其它遮罩也确认一遍：过场结束这一刻，
             屏幕上除了病房不该有任何一层黑 */
          hideAllSceneOverlays();
        }
        /* 自己的 Promise 一定收尾，不能把 await beginDay 吊死 */
        settle();
      }, CONFIG.dayTransitionFadeMs);

      dayTransitionTimers.push(fadeTimer);
    }, CONFIG.dayTransitionHoldMs);

    dayTransitionTimers.push(holdTimer);
  });
}

async function beginDay(dayNumber, options = {}) {
  const index = Number(dayNumber) - 1;
  if (index < 0 || index >= days.length) return;
  if (!options.skipTransition) await showDayTransition(dayNumber);
  startDay(index, options);
}

/* =========================================================
   7.3 日间过渡：当天问卷答完 → 「第 X 天 结束」黑屏 2 秒
   ========================================================= */
function finishDay() {
  const day = currentDay();
  if (!day) return;
  if (state.phase === "interlude" || state.phase === "ending") return;

  /* 最后一天没写 action 的兜底：默认留下 */
  if (state.dayIndex >= days.length - 1) {
    showEnding("stay");
    return;
  }

  state.phase = "interlude";
  state.busy = true;
  showInterlude(day);

  /* 先放"第 X 天 结束"，再走下一天的"第 X+1 天"过场。
     state.dayIndex 是 0 基，明天 = dayIndex + 2（1 基天数）。 */
  later(() => beginDay(state.dayIndex + 2), CONFIG.interludeMs);
}

let interludeHideTimer = 0;

/* =========================================================
   7.25 「瞬间黑屏」cutToBlack()
   ---------------------------------------------------------
   玩家点下当天最后一题的那一刻，同步调用。
   之前这里有个"闪屏"：卡片先淡出 240ms，房间还亮着；
   等 finishDay 再让 .interlude 用 0.6s 淡入 —— 前前后后近 0.8 秒
   病房明明白白露在玩家眼前，然后才黑。这就是断层。

   现在改成：点击的同一帧，直接把黑幕以"无过渡"的方式拍上去
   （CSS 的 .is-cut = transition:none + opacity:1），
   浏览器渲染这一帧时屏幕已经是纯黑，中间不存在"亮着的一帧"。
   文字随后由 showInterlude() 写在这块黑上，不再重复淡入。
   ========================================================= */
function cutToBlack() {
  const el = dom.interlude;
  if (!el) return;

  /* 这一天到此为止：底噪、结局曲真停。
     这里不碰 stopSceneAudio —— 玩家刚点下选项，那记 tap 还在响，
     顺手把 WebAudio 全停会把点击音一起掐掉。
     房间里的敲击交给 showInterlude()（420ms 后）统一收。 */
  stopEcgBgm();
  stopEndingBgm();
  /* 钟表声刻意不在黑屏这一帧停：它会一路滴答着垫过
     「第 X 天 结束」和「DAY XX」，这是用户指定的过场演出。 */
  window.clearTimeout(interludeHideTimer);
  interludeHideTimer = 0;

  /* 文字必须和黑幕同一帧写好：
     这一层上一轮用完后文字还留着的（第 2 天结束时写着"第 1 天 结束"），
     不重写就会出现"黑是新的、字是旧的"那 0.4 秒。 */
  const day = currentDay();
  if (day) {
    dom.interludeNum.textContent = "DAY " + pad2(day.day) + " / " + pad2(days.length);
    dom.interludeText.textContent = "第 " + day.day + " 天 结束";
  }

  el.classList.remove("is-hidden");
  el.style.display = "flex";
  /* 关键：先挂 .is-cut（无过渡），再挂 .is-open，
     顺序不能反 —— 反了这一帧就会从 opacity:0 开始算过渡 */
  el.classList.add("is-cut");
  el.setAttribute("aria-hidden", "false");
  void el.offsetWidth;
  el.classList.add("is-open");
  dom.body.classList.add("is-sleeping");
  /* 黑幕之下顺手"收摊"：iPad 淡出到 0（玩家看不见这一步），
     这样过场淡出时露出来的是空病房，而不是上一题还亮着的问卷 */
  dom.body.classList.add("is-day-closing");

  /* 告诉 showDayTransition：接下来那块「第 X 天」要直接接在这块黑上，
     不许再淡入一次 */
  blackCurtainDown = true;
}

function showInterlude(day) {
  /* 「DAY XX 结束」也是一块黑屏：心电图一样要立刻停，
     否则这一天结束的两秒里还有"滴——滴——"垫在黑底下。 */
  stopEcgBgm();
  /* 钟声照常走：过场留滴答是刻意演出，不要在黑屏里停它 */
  /* 黑屏过场期间不许异象继续逼近，否则玩家在看不见的地方昏迷 */
  clearAnomaly();
  /* 最后一题可能还排着一记 260ms 后的敲击：黑屏一落就该没了 */
  clearScareTimers();
  /* 房间声（敲玻璃 / 钟 / 门轴）也在这里收干净：
     放在这一帧而不是点击那一帧，是为了不掐掉玩家刚听到的点击音 */
  stopSceneAudio();
  window.clearTimeout(interludeHideTimer);

  dom.interludeNum.textContent = "DAY " + pad2(day.day) + " / " + pad2(days.length);
  dom.interludeText.textContent = "第 " + day.day + " 天 结束";

  dom.interlude.classList.remove("is-hidden");
  dom.interlude.style.display = "flex";
  /* 同样是硬切：这一层要么已经被 cutToBlack 拍黑（is-cut 已在），
     要么是读档 / 调试直接跳进来的 —— 两种都必须"立刻黑"，
     不能先亮 0.6 秒病房再慢慢暗下去。 */
  dom.interlude.classList.add("is-cut");
  dom.interlude.setAttribute("aria-hidden", "false");
  void dom.interlude.offsetWidth;
  dom.interlude.classList.add("is-open");
  dom.body.classList.add("is-sleeping");

  blackCurtainDown = true;
}

/* 退场分两步：先摘 .is-open 让它淡出，等 0.6s 淡完再彻底 display:none。
   只摘类的话，这一层黑还挂在 z-index:55 上，
   新一天的病房刚出来时会被它压一下 —— 正是"过场黑屏盖在 Day 2"。

   ⚠️ 如果 cleanSlate 已经把它强制关掉了（换天时一定会），
      这里只做收尾、不再把它点亮：否则新一天的病房前面会多闪一层黑。 */
function hideInterlude() {
  const el = dom.interlude;
  if (!el) return;

  const wasVisible =
    el.style.display !== "none" && !el.classList.contains("is-hidden");

  el.classList.remove("is-open", "is-cut");
  el.setAttribute("aria-hidden", "true");
  dom.body.classList.remove("is-sleeping");

  window.clearTimeout(interludeHideTimer);
  interludeHideTimer = 0;

  if (!wasVisible) {
    el.classList.add("is-hidden");
    el.style.display = "none";
    return;
  }

  interludeHideTimer = window.setTimeout(() => {
    el.classList.add("is-hidden");
    el.style.display = "none";
    interludeHideTimer = 0;
  }, CONFIG.interludeFadeMs);
}

/* =========================================================
   8. 结局：过场 → 黑底 → 逐行打字机
   ---------------------------------------------------------
   三个结局各自有独立入口：
     triggerEndingEscape()   A · 无尽悔恨（推门白光）
     triggerEndingStay()     B · 轮回梦魇（画面渐红）
     triggerEndingComa()     昏迷 3 次 · 脑死亡（长"滴——"）
   它们都调用 showEnding(type)，由 data.intro 决定过场。
   ========================================================= */
function ensureEndingFlash() {
  let flash = document.getElementById("ending-flash");
  if (flash) return flash;

  flash = document.createElement("div");
  flash.id = "ending-flash";
  flash.className = "ending-flash";
  flash.setAttribute("aria-hidden", "true");
  document.body.appendChild(flash);
  return flash;
}

function cancelEndingTyping() {
  const run = state.endingRun;
  state.endingRun = null;
  state.endingTyping = false;
  if (!run) return;

  run.cancelled = true;
  if (typeof run.cancelTyping === "function") run.cancelTyping();
}

/* 结局的每一行都走护士对话那台 typeWriter —— 同一套 .typed-text /
   .cursor 节点、同一记敲击声、同一套掉帧补字逻辑，保证视觉一致。
   只是把速度从对话的 45ms 放到 CONFIG.endingCharMs(80ms)，
   并且不滚聊天区、不占用 dialogTyping。 */
function typeEndingLine(element, text, run) {
  return typeWriter(element, text, CONFIG.endingCharMs, run, {
    ending: true,
    scroll: false,
    sound: { volume: 0.2, rate: 1.06, duration: 0.07 }
  });
}

/* 行间停顿也要能被"重新开始"立刻掐断 */
function endingWait(ms, run) {
  return new Promise((resolve) => {
    if (run.cancelled) {
      resolve(false);
      return;
    }

    const timer = window.setTimeout(() => {
      run.cancelTyping = null;
      resolve(!run.cancelled);
    }, ms);

    run.cancelTyping = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
  });
}

/* 结局正文里的一条"演出指令"（{ fx: "white" } / { fx: "red" }）。
   它不是一个段落：不建 <p>、不打字、不占行距，只放一次遮罩。 */
function isEndingCue(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  return typeof item.fx === "string" && item.fx !== "";
}

/* 这一条之后还有没有真正的正文？
   结局名必须落在"最后一行字"上，而 fx 指令可能排在它后面，
   所以 is-final 不能用 i === lines.length - 1 判断。 */
function hasLaterEndingLine(lines, index) {
  for (let i = index + 1; i < lines.length; i += 1) {
    if (!isEndingCue(lines[i])) return true;
  }
  return false;
}

/* 放一次结局遮罩（白 / 红），等它演完再继续打字。
   ⚠️ 全程可被"重新开始"打断：cancelTyping 一比一地接管这根
      定时器，取消时立刻 resolve(false)，打字机随之退出。 */
function playEndingCue(kind, run) {
  return new Promise((resolve) => {
    if (run.cancelled || state.endingRun !== run) {
      resolve(false);
      return;
    }

    /* 红：先把结局层自己的底色换成暗红。
       底色在正文之下（::before + z-index:-1），所以遮罩退场以后
       "红"还留在医生和警察那段对话后面 —— 那是回望的颜色，
       不该跟着遮罩一起散掉。 */
    if (kind === "red") {
      dom.ending.classList.add("ending--red");
      void dom.ending.offsetWidth;
      dom.ending.classList.add("is-red-lit");
    }

    const flash = ensureEndingFlash();
    flash.className = "ending-flash ending-flash--" + kind;
    void flash.offsetWidth;
    flash.classList.add("is-visible");
    if (kind === "red") dom.body.classList.add("is-ending-red");

    const holdMs = CONFIG.endingCueHoldMs;
    /* 与 CSS 对齐：白光 0.8s，红光 1.2s 淡出 */
    const fadeMs = kind === "red" ? CONFIG.endingRedFadeMs : CONFIG.endingFlashMs;

    const holdTimer = window.setTimeout(function () {
      run.cancelTyping = null;
      if (run.cancelled || state.endingRun !== run) {
        resolve(false);
        return;
      }

      /* 遮罩退场：白是退干净，红是退到只剩底下那层红底 */
      flash.classList.remove("is-visible");
      if (kind === "red") dom.body.classList.remove("is-ending-red");

      const fadeTimer = window.setTimeout(function () {
        run.cancelTyping = null;
        if (run.cancelled || state.endingRun !== run) {
          resolve(false);
          return;
        }
        /* 白遮罩用完就恢复成空壳，免得留在页面上影响下一次 */
        if (kind !== "red") flash.className = "ending-flash";
        resolve(true);
      }, fadeMs);

      run.cancelTyping = () => {
        window.clearTimeout(fadeTimer);
        resolve(false);
      };
    }, holdMs);

    run.cancelTyping = () => {
      window.clearTimeout(holdTimer);
      resolve(false);
    };
  });
}

/* 结局正文播放器：逐行建 <p class="ending-line">，每行都交给
   聊天的 typeWriter 打出来；打完停 CONFIG.endingLineGapMs(1000ms)
   再进下一行。{fx:"white"|"red"} 仍是独立指令，不打字也不占行距。

   callback 在全部文字打完后执行（显示统计与"重新开始"）。
   任何一步被取消令牌掐断，callback 都不会跑。 */
async function playEndingText(textArray, callback, run) {
  const activeRun = run || state.endingRun;
  if (!activeRun) return;

  const finishUi = callback || function () {
    dom.endingMeta.style.display = "";
    dom.restart.style.display = "";
  };

  state.endingTyping = true;
  dom.endingText.replaceChildren();

  for (let i = 0; i < textArray.length; i += 1) {
    if (activeRun.cancelled || state.endingRun !== activeRun) return;

    const item = textArray[i];

    /* 演出指令：放完遮罩直接进下一条，不建段落、不等待行间距 */
    if (isEndingCue(item)) {
      const played = await playEndingCue(item.fx, activeRun);
      if (!played || activeRun.cancelled || state.endingRun !== activeRun) return;
      continue;
    }

    const text = typeof item === "string" ? item : "";
    if (!text) continue;

    const lineEl = document.createElement("p");
    lineEl.className =
      "ending-line " +
      (hasLaterEndingLine(textArray, i) ? "" : "ending-line--final");
    dom.endingText.appendChild(lineEl);

    const done = await typeEndingLine(lineEl, text, activeRun);
    if (!done || activeRun.cancelled || state.endingRun !== activeRun) return;

    if (hasLaterEndingLine(textArray, i)) {
      const waited = await endingWait(CONFIG.endingLineGapMs, activeRun);
      if (!waited) return;
    }
  }

  state.endingTyping = false;
  finishUi();
}

/* 旧调用点保留：HORROR 里的调试与将来可能的插播都还能用 */
function typeEndingLines(lines, run) {
  return playEndingText(lines, null, run);
}

function showEnding(type = "stay") {
  /* 未知结局标记不再静默拿 stay 的正文、却挂一个不存在的 ending--xxx 类；
     统一收口到 stay，类名 / BGM 分流 / 正文三者才一致。 */
  const safeType = Object.prototype.hasOwnProperty.call(endings, type) ? type : "stay";
  const data = endings[safeType];
  const day = currentDay();
  const intro = data.intro || "black";

  /* 结局的第一件事：常驻心电图立刻停。
     结局有自己的音效（脑死亡那记 0.72 倍速的 ecg 单响），
     底下的 loop 不能跟着一起拖，否则两种心跳叠在一起。 */
  stopEcgBgm();
  /* 钟表声属于白天，结局层里一秒都不留 */
  stopClockBgm();

  /* 结局了就不需要留档：下次刷新是全新的一局 */
  clearSave();
  cancelEndingTyping();

  cancelForceLook();
  cancelViewSwitch();
  /* 结局也是"离开这一天"：走同一套世界线清理，别让过场黑屏、
     上一题的敲击尾巴、还没撤干净的异象留在结局层上面 */
  cleanSlate();

  setHorizontal(CENTER_H);
  /* 结局里没有"眨眼"这回事：按钮收掉，异象已经由 cleanSlate 摘干净 */
  dom.body.classList.remove("can-blink", "is-ending-red");

  hideInterlude();
  resetDialog();
  dom.body.classList.remove("is-briefing");

  state.phase = "ending";
  state.busy = true;

  /* 结局配乐分流：
       A「无尽悔恨」/ B「轮回梦魇」 → 专属 BGM（独立实例，loop）
       C「脑死亡」                  → 绝不播这首，只留心电图长鸣
     cleanSlate 刚刚把三套音频都硬停过，所以这里播放是"干净起播"，
     A/B 也不会带着白天那层 0.05 心跳当底。 */
  if (safeType === "braindead") {
    stopEndingBgm();
  } else {
    playEndingBgm();
  }

  /* 三个结局共用黑底；原有的 --braindead 暗红样式继续生效 */
  dom.ending.className = "ending ending--black ending--typed ending--" + safeType;
  if (safeType === "braindead") dom.ending.classList.add("ending--braindead");

  dom.endingDay.textContent =
    "DAY " +
    pad2(day ? day.day : days.length) +
    (safeType === "braindead" ? " · 意识终止" : " · 问卷结束");
  /* 结局名放在最后一行打字机里，标题位不再重复一遍 */
  dom.endingTitle.textContent = "";
  dom.endingText.replaceChildren();
  dom.endingMeta.textContent = buildMeta();
  dom.endingMeta.style.display = "none";
  dom.restart.textContent = data.btn || "重新开始";
  dom.restart.style.display = "none";

  dom.ending.style.display = "flex";
  void dom.ending.offsetWidth;
  dom.ending.classList.add("is-open");
  dom.body.classList.add("is-ending");

  const run = { cancelled: false, cancelTyping: null };
  state.endingRun = run;

  /* 过场遮罩压在结局层之上；淡出后才露出黑底开始打字 */
  const flash = ensureEndingFlash();
  flash.className = "ending-flash ending-flash--" + intro;
  void flash.offsetWidth;
  flash.classList.add("is-visible");
  if (intro === "red") dom.body.classList.add("is-ending-red");
  if (data.sound) {
    playSound(data.sound, data.sound === "ecg"
      ? { volume: 0.32, rate: 0.72, duration: 4.6 }
      : { volume: 0.38, rate: 0.9 });
  }
  if (safeType === "braindead") playBraindeadBeep();

  const hold = intro === "black"
    ? 1200
    : CONFIG.endingHoldMs + (intro === "white" ? CONFIG.endingFlashMs : 0);

  later(() => {
    if (run.cancelled || state.endingRun !== run) return;

    dom.body.classList.remove("is-ending-red");
    flash.classList.remove("is-visible");
    later(() => {
      /* 只收"开场那一层"的遮罩底。如果这一刻 flash 正被正文里的
         fx 演出（playEndingCue）占着，就不能动它的 class ——
         否则白/红遮罩会在淡入途中被这里一脚踢成透明。 */
      if (flash.classList.contains("is-visible")) return;
      flash.className = "ending-flash";
    }, CONFIG.endingFlashMs);

    later(() => {
      if (!run.cancelled && state.endingRun === run) {
        /* A/B 的结局 BGM 在这里再确认一次。playEndingBgm 对"已经在放"
           是空操作，不会把曲子拽回开头；但它能兜住"玩家点击 unlock
           比过场慢"的情况，确保整段打字都在音乐里走完。
           结局 C 不播这首，只留那记长滴声。 */
        if (safeType !== "braindead") playEndingBgm();

        playEndingText(
          data.lines,
          function () {
            if (run.cancelled || state.endingRun !== run) return;
            dom.endingMeta.style.display = "";
            dom.restart.style.display = "";
          },
          run
        ).catch(function (err) {
          console.warn("[ending] 结局正文播放失败", err);
        });
      }
    }, intro === "black" ? 0 : CONFIG.endingFlashMs);
  }, hold);
}

function triggerEndingEscape() {
  stopClockBgm();
  /* 结局 A：先掐心电图，再起专属 BGM。
     showEnding 里还会再调一次，playEndingBgm 对"已经在放"是空操作，
     所以不会出现重头再来的断点。 */
  stopEcgBgm();
  playEndingBgm();
  showEnding("escape");
}

function triggerEndingStay() {
  stopClockBgm();
  /* 结局 B：同上 */
  stopEcgBgm();
  playEndingBgm();
  showEnding("stay");
}

function triggerEndingComa() {
  /* 守卫必须排在停音频之前：结局 C 正在打字时若被重复调用，
     先 stop 再 return 会把已经起播的结局氛围一刀剪掉。 */
  if (state.phase === "ending" && dom.ending.classList.contains("is-open")) return;

  stopClockBgm();
  /* 结局 C 脑死亡：心电图停、结局 BGM 也确认不播，
     只留 playBraindeadBeep() 那记长鸣 */
  stopEcgBgm();
  stopEndingBgm();
  showEnding("braindead");
}

function buildMeta() {
  const sign = (n) => (n > 0 ? "+" + n : String(n));
  const guilt = Math.round(state.stats.guilt || 0);
  /* 新剧本统一叫 sanity；旧存档里这一项叫 lucidity，这里兼容读取 */
  const lucidity = Math.round(state.stats.sanity ?? state.stats.lucidity ?? 0);

  return (
    "共答 " + state.answers.length + " 题 · 愧疚 " + sign(guilt) + " · 清醒 " + sign(lucidity)
  );
}

function restart() {
  cancelForceLook();
  cancelViewSwitch();
  /* 重开必须比换天更彻底：cleanSlate 会清掉全局定时器、硬停所有音频、
     摘掉所有异象视觉、并把每一层遮罩 display:none */
  cleanSlate();
  /* 结局 BGM 是常驻循环，cleanSlate 已经停了；这里再显式收一次，
     保证"重新开始"回到第 1 天时不会有残留的乐句还在响 */
  stopEndingBgm();
  cancelEndingTyping();
  clearSave();
  comaCount = 0;

  const flash = document.getElementById("ending-flash");
  if (flash) flash.className = "ending-flash";
  dom.body.classList.remove("is-ending-red");
  dom.endingMeta.style.display = "";
  dom.restart.style.display = "";

  resetDialog();
  hideInterlude();
  dom.body.classList.remove("is-briefing");

  /* 数据复位 */
  state.dayIndex = 0;
  state.index = 0;
  state.busy = false;
  state.answers = [];
  state.stats = {};

  setLights(false);
  setHorizontal(CENTER_H);

  /* 结局先淡出（0.6s），白光散掉时人已经躺回第 1 天 */
  dom.ending.classList.remove("is-open");
  dom.body.classList.remove("is-ending");

  state.phase = "ending";

  later(() => {
    dom.ending.style.display = "none";
    dom.ending.className = "ending ending--white";
    startDay(0);
  }, 620);
}

/* =========================================================
   8.6 场景物件独白
   ---------------------------------------------------------
   窗户 / 床头柜 / 挂钟 / 门 / 储物柜 / 病例纸 → 底部一句独白。
   只在能看见病房的阶段响应：对话、过场、结局期间场景不该说话。
   点击只读 data-item 显示一行字，不改答题进度、不改视角、
   不写存档 —— 和原有的拖动视角、iPad 答题完全并行。

   悬停 / 按下反馈全部交给 CSS 的 .clickable-item（:hover / :active），
   这里只做事件转发：绝不写 inline style，也不加动效 class。
   ========================================================= */
const ITEM_LINES = {
  window: "好想看看窗外的风景，可惜护士不让我下床",
  nightstand: "这是医院的柜子，里面装着我的药",
  clock: "这是医院的时钟，从不出错",
  door: "我没必要出去",
  locker: "这是医院的储物柜，里面是空的",
  /* 病例纸：只有前半句陈述。旧版尾巴那句反问已经彻底删除，
     点开病例纸不再自问住院原因，只看一句平铺直叙的话。 */
  paper: "这是我的病例，是护士贴在这里的"
};

let subtitleTimer = null;
let subtitleBox = null;

function hideSubtitle() {
  if (subtitleBox) subtitleBox.classList.remove("show");
  if (subtitleTimer) {
    window.clearTimeout(subtitleTimer);
    subtitleTimer = 0;
  }
}

function showSubtitle(text) {
  if (!subtitleBox) subtitleBox = document.getElementById("subtitle-box");
  if (!subtitleBox) return;

  subtitleBox.textContent = String(text == null ? "" : text);
  subtitleBox.classList.add("show");

  /* 重复点同一物件：重新计 3 秒，不排队、不叠字幕 */
  if (subtitleTimer) window.clearTimeout(subtitleTimer);
  subtitleTimer = window.setTimeout(() => {
    if (subtitleBox) subtitleBox.classList.remove("show");
    subtitleTimer = 0;
  }, CONFIG.subtitleMs);
}

function canShowItemSubtitle() {
  if (state.dialogOpen) return false;
  if (state.phase === "briefing" || state.phase === "interlude" || state.phase === "ending") {
    return false;
  }
  return true;
}

function initItemSubtitles() {
  document.querySelectorAll("[data-item]").forEach((item) => {
    item.addEventListener("click", (event) => {
      /* 阻止冒泡：物件长在场景里，不能把点击漏给上层容器 */
      event.preventDefault();
      event.stopPropagation();
      if (!canShowItemSubtitle()) return;
      const line = ITEM_LINES[item.dataset.item];
      if (line) showSubtitle(line);
    });

    /* 这些物件带 role="button"，键盘也要能触发 */
    item.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
      event.preventDefault();
      event.stopPropagation();
      if (!canShowItemSubtitle()) return;
      const line = ITEM_LINES[item.dataset.item];
      if (line) showSubtitle(line);
    });
  });
}

initItemSubtitles();

/* =========================================================
   9. 交互：按钮 / 灯绳 / 键盘 / 滑动
   ========================================================= */
/* 选项只绑这一次（事件委托）：按钮是复用的，逐题绑闭包会把旧题数据抓死 */
dom.options.addEventListener("click", onOptionsClick);

dom.navLeft.addEventListener("click", () => switchView("left"));
dom.navRight.addEventListener("click", () => switchView("right"));

/* 中间那颗是开关：▲ 抬头，▼ 落回 */
dom.navUp.addEventListener("click", () => {
  if (state.lookingUp) lookDown();
  else lookUp();
});

/* 眨眼：第 3 天起才出现（其余时候 blinkReady() 直接挡掉） */
dom.blinkBtn.addEventListener("click", blink);

dom.restart.addEventListener("click", restart);

/* 心电图对话：跳过逐条浮现 / 播完点继续回病房 */
dom.dialogSkip.addEventListener("click", skipDialog);
dom.btnDialogNext.addEventListener("click", continueDialog);

/* 浏览器自动播放策略：第一次真实交互后才允许音频出声 */
document.addEventListener("pointerdown", unlockAudio, { capture: true, once: true });
document.addEventListener("keydown", unlockAudio, { capture: true, once: true });
document.addEventListener("touchstart", unlockAudio, { capture: true, passive: true, once: true });

/* 灯绳：鼠标 / 触摸 */
dom.pullCord.addEventListener("click", (event) => {
  event.preventDefault();
  pullCord();
});

/* 灯绳：键盘（Enter / 空格），它带 role="button" */
dom.pullCord.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
  event.preventDefault();
  pullCord();
});

document.addEventListener("keydown", (event) => {
  /* R = 清档后门：任何阶段都能用，确认后才 reload。
     Ctrl/Alt/Meta + R 是浏览器刷新，不拦，也不弹确认框。 */
  if (event.key === "r" || event.key === "R") {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (window.confirm("是否清空存档并重新开始？")) resetGame();
    return;
  }

  /* 对话期间只认"继续"：Enter / 空格。
     这条判断放在 phase 之前，控制台直接 playDialog() 时也能锁住场景。 */
  if (state.dialogOpen) {
    if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      continueDialog();
    }
    return;
  }

  /* 淡出那半秒里 phase 还是 briefing，方向键同样不许动病房 */
  if (state.phase === "briefing") return;

  /* 过场与结局期间，方向键、数字键都不该动到场景 */
  if (state.phase === "ending" || state.phase === "interlude") return;

  if (event.key === "ArrowLeft") {
    switchView("left");
    return;
  }
  if (event.key === "ArrowRight") {
    switchView("right");
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    lookUp();
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    lookDown();
    return;
  }

  const num = parseInt(event.key, 10);
  if (Number.isNaN(num) || num < 1) return;

  const btn = dom.options.children[num - 1];
  if (btn) btn.click();
});

/* 鼠标拖动切换视角：桌面浏览器不会原生拖内容，这里补一刀。
   触摸 / 触控板完全交给原生 scroll-snap，JS 不插手，避免"滑两次"。 */
let dragStartX = null;

document.addEventListener("pointerdown", (event) => {
  if (event.pointerType && event.pointerType !== "mouse") return;
  if (state.dialogOpen) return;
  if (state.phase === "ending" || state.phase === "interlude" || state.phase === "briefing") return;

  const target = event.target;
  if (
    target &&
    target.closest &&
    target.closest(
      ".card, .nav-arrows, .ending, .ceiling-light, #dialog-screen, .interlude, [data-item]"
    )
  ) {
    return;
  }
  dragStartX = event.clientX;
});

document.addEventListener("pointerup", (event) => {
  if (dragStartX === null) return;

  const delta = event.clientX - dragStartX;
  dragStartX = null;

  if (Math.abs(delta) < 60) return;
  switchView(delta < 0 ? "right" : "left");
});

/* =========================================================
   10. 对外接口
   ========================================================= */
window.HORROR = {
  lookAt,
  lookUp,
  lookDown,
  switchView,
  forceLook,

  /* 场景物件独白（调试口）：HORROR.showSubtitle("一句独白") */
  showSubtitle,
  hideSubtitle,

  toggleLights,
  setLights,
  /* 调试口保留"想放就放"，但必须显式 force：正常流程一律走当天白名单 */
  triggerScare: (type) => triggerScare(type, { force: true }),
  registerScare,

  /* 心电图对话（调试口）：HORROR.playDialog(nurseDialog) */
  playDialog,
  skipDialog,
  continueDialog,
  closeDialog,
  dialogForDay,
  nurseDialog,
  prologue,
  prologueScript,
  dialogs: dialogByDay,
  gameData,
  showDayTransition,
  beginDay,
  /* 切题渲染（调试口）：HORROR.renderQuestion({ keepHidden: true }) */
  renderQuestion,

  /* 眨眼 + 异象 + 昏迷（调试口） */
  blink,
  showGhost,
  clearGhostFigures,
  /* 左窗人影（调试口）：HORROR.resetWindowGhost() 当场把它按回隐身态 */
  resetWindowGhost,
  /* 门底血泊（调试口）：HORROR.resetDoorBlood() 当场把摊血收干净 */
  resetDoorBlood,
  triggerAnomaly,
  startAnomalySequence,
  startTabletShadowSequence,
  /* Day7 终极惊吓（调试口）：forceDay7Anomaly() 手动起一桩，
     applyDay7GhostEscalation() 手动把眼前那只再推近一档。 */
  forceDay7Anomaly,
  applyDay7GhostEscalation,
  clearAnomaly,
  clearAnomalyTimers,
  /* 世界线清理（调试口）：
     cleanSlate()         等价于"换天"级别的全量清场
     cleanQuestionSlate() 等价于"换题"级别的现场清理
     clearLiveTimers()    只掐全局定时器，不动画面与音频 */
  cleanSlate,
  cleanQuestionSlate,
  clearLiveTimers,
  /* 换天清场（调试口）：一次性掐掉所有游戏定时器 / 过场层 */
  clearAllGameTimers,
  clearDayTransition,
  resetAudioPool,
  stopSceneAudio,
  hardStopAllAudio,
  /* 常驻心电图（调试口）：playEcgBgm(2) / stopEcgBgm() / bgmEcg 本体 */
  playEcgBgm,
  stopEcgBgm,
  bgmEcg,
  /* 常驻钟表声（调试口）：playClockBgm() / stopClockBgm() / bgmClock 本体 */
  playClockBgm,
  stopClockBgm,
  bgmClock,
  /* 结局 BGM（调试口）：playEndingBgm() / stopEndingBgm() / bgmEnding 本体 */
  playEndingBgm,
  stopEndingBgm,
  bgmEnding,
  allowedScaresForDay,
  /* ---------------------------------------------------------
     异象调度器（6.5 节）
     HORROR.getDirectorState()      看当天配额 / 已演了哪些 / 熄灯次数
     HORROR.initDayDirector(day)    重新抽一次当天的签（调试用）
     HORROR.checkAnomalyTrigger()   手动催一次（返回是否真的起了一桩）
     HORROR.checkLightsOffTrigger() 手动催一次熄灯
     HORROR.DAY_EFFECT_PLAN         每天的配额表
     HORROR.ANOMALY_KINDS           四种异象 → (side, type) 的映射
     --------------------------------------------------------- */
  getDirectorState,
  initDayDirector,
  checkAnomalyTrigger,
  checkLightsOffTrigger,
  DAY_EFFECT_PLAN,
  ANOMALY_KINDS,
  setAnomalyStage,
  triggerComa,
  activeAnomalies,
  /* 视觉与音效分表：后续绑定素材从这里取，两张表互不引用 */
  anomaly: {
    visuals: ANOMALY_VISUALS,
    sounds: ANOMALY_SOUNDS,
    defaults: ANOMALY_DEFAULT_TYPE,
    ghostStages: ANOMALY_GHOST_STAGES,
    playSound: playAnomalySound,
    applyVisuals: applyAnomalyVisuals
  },
  getAnomalyState: () => ({
    comaCount,
    side: activeAnomalySide,
    type: activeAnomalyType,
    stage: anomalyStage,
    timerCount: anomalyTimers.length,
    view: anomalyView,
    level: anomalyLevel,
    active: isAnomalyActive,
    cueDir: dom.anomalyCue ? dom.anomalyCue.dataset.dir || null : null,
    day7Forced: day7ForcedAnomaly,
    day7Blinks: day7BlinkEscalation
  }),

  /* 章节调试：gotoDay(4) 从第 4 天重新开始（带护士交班） */
  gotoDay: (n) => startDay(Number(n) - 1),
  /* 跳到某一天的第 N 题（1 基），跳过交班 —— 验收单题流程用：
     HORROR.gotoQuestion(2, 8)   → 第 2 天第 8 题 */
  gotoQuestion: (n, q) =>
    startDay(Number(n) - 1, {
      skipNurse: true,
      startIndex: Math.max(0, Number(q) - 1)
    }),
  nextDay: () => startDay(state.dayIndex + 1),
  restartDay: () => startDay(state.dayIndex, { skipNurse: true }),
  finish: (type) => showEnding(type),
  /* 结局逐行播放器（调试口）：HORROR.playEndingText(HORROR.endings.escape.lines) */
  playEndingText,

  /* 终局分支 / 第 7 天心跳（控制台可直接调） */
  triggerEndingEscape,
  triggerEndingStay,
  triggerEndingComa,
  playHeartbeatSound,
  startHeartbeat,
  setHeartbeatLevel,
  stopHeartbeat,
  /* 第 7 天渐进压迫：HORROR.increaseDay7Tension(3) / HORROR.getWatcherState() */
  increaseDay7Tension,
  spawnWatcher,
  clearWatchers,
  getWatcherState,

  /* 音频系统调试口：HORROR.audio.getStatus() / playSound("type") */
  audio: {
    sounds,
    pools: audioPool,
    playSound,
    preloadAudio,
    warmAudio,
    unlockAudio,
    startBgm,
    stopBgm,
    startBgmForDay,
    playAnomalyStep,
    getStatus: getAudioStatus
  },

  getState: () => {
    /* 旧索引（0 左 / 1 中 / 2 上 / 3 右）保留，方便老的调试代码 */
    const legacy = state.lookingUp ? 2 : state.hIndex === 2 ? 3 : state.hIndex;
    const day = currentDay();

    return {
      view: legacy,
      viewName: state.lookingUp ? "up" : H_VIEWS[state.hIndex],
      hIndex: state.hIndex,
      lookingUp: state.lookingUp,
      day: day ? day.day : 0,
      dayIndex: state.dayIndex,
      dayTitle: day ? day.title : "",
      envClass: day ? day.envClass : "",
      phase: state.phase,
      index: state.index,
      total: currentQuestions().length,
      answers: state.answers.slice(),
      stats: Object.assign({}, state.stats),
      lightsOff: state.lightsOff,
      canBlink: blinkReady(),
      blinking: state.blinking,
      anomalies: activeAnomalies(),
      comaCount,
      anomalyView,
      anomalyLevel,
      activeAnomalySide,
      activeAnomalyType,
      anomalyStage,
      anomalyTimerCount: anomalyTimers.length,
      isAnomalyActive,
      heartbeatLevel: state.heartbeatLevel,
      endingTyping: state.endingTyping,
      dialogOpen: state.dialogOpen,
      dialogDone: state.dialogDone,
      dialogTyping: state.dialogTyping,
      dialogIndex: state.dialogIndex,
      dialogTotal: state.dialogScript.length
    };
  },

  /* 随机惊吓已整体移除：现在没有任何"按概率抽一个特效"的入口，
     特效只能由题目数据里的 scare 字段指定。
     这个方法保留为空实现，避免旧控制台脚本调用时报 TypeError。 */
  setScareChance: () => {
    console.warn("[scare] 随机惊吓已移除：请改用题目选项的 scare 字段指定特效。");
  },

  /* 存档调试口：控制台可直接 saveGame() / getSaveData() / resetGame() */
  saveGame,
  loadGame,
  clearSave,
  resetGame,
  getSaveData: () => {
    try {
      return JSON.parse(localStorage.getItem(SAVE_KEY) || "null");
    } catch (e) {
      return null;
    }
  },

  days,
  endings,
  CONFIG
};

/* 调试口：控制台可以直接 startAnomalySequence("left", "glass") */
window.playDialog = playDialog;
window.skipDialog = skipDialog;
window.closeDialog = closeDialog;
window.triggerAnomaly = triggerAnomaly;
window.startAnomalySequence = startAnomalySequence;
window.startTabletShadowSequence = startTabletShadowSequence;
window.forceDay7Anomaly = forceDay7Anomaly;
window.clearAnomaly = clearAnomaly;
window.clearAnomalyTimers = clearAnomalyTimers;
window.resetWindowGhost = resetWindowGhost;
window.resetDoorBlood = resetDoorBlood;
window.clearWatchers = clearWatchers;

/* =========================================================
   11. 启动
   ========================================================= */
/* 方位提示层与昏迷层由脚本动态创建：无需改 index.html，
   也不会和 body 上已有的两个伪元素异象抢位置。 */
ensureAnomalyLayers();
/* 只建空 Audio 池（preload=none，零网络请求）。
   真正的 load() 在玩家第一次交互时由 unlockAudio → warmAudio 触发。 */
preloadAudio();
setLights(false);
state.hIndex = CENTER_H;
state.lookingUp = false;
/* 启动瞬间定位到中屏、病房层；"auto" 保证不播滚动动画 */
updateView("auto");

/* =========================================================
   11.1 读档启动
   ---------------------------------------------------------
   有存档：不重播护士交班，直接把人放回当天的那道问卷题。
   无存档：全新一局，从第 1 天的交班开始。
   ========================================================= */
async function initGame() {
  /* 启动先做一次世界线重启：热重载、或在控制台重跑 initGame 时，
     上一轮留下的打字机 / 答题延时 / 惊吓 / 异象 / 过场定时器一个都不许活着。
     正常刷新页面本来就是新 JS 环境，这一步是给"不刷新重开"兜底。 */
  cleanSlate();

  const hasSave = loadGame();

  /* 上次已经昏迷满三次：读档后不放人回病房，直接接脑死亡 */
  if (comaCount >= 3) {
    clearSave();
    triggerEndingComa();
    return;
  }

  if (hasSave) {
    /* 越界档（例如通关后没清干净的旧档）→ 直接清档重来 */
    if (state.dayIndex < 0 || state.dayIndex >= days.length) {
      resetGame();
      return;
    }
    startDay(state.dayIndex, { skipNurse: true, startIndex: state.index });
    return;
  }

  state.dayIndex = 0;
  state.index = 0;
  state.busy = false;
  comaCount = 0;
  state.stats = {};
  state.answers = [];
  state.phase = "briefing";

  /* 开场属于「第 0 天」：顶栏先写 DAY 00，等过场「第 1 天」结束、
     startDay(0) 接手后才改成 DAY 01。这里显式赋值，保证控制台重播
     prologue 或热重载时也不会残留上一天的天数。 */
  dom.dialogDay.textContent = "DAY 00";
  dom.dialogScreen.setAttribute("aria-label", "开场 · 值班护士记录");

  /* 新游戏：先播完整 Prologue（玩家逐条点「继续」），最后一条点完、
     关屏淡出后 playDialog 才 resolve；再黑屏过「第 1 天」，
     等淡出结束才进第 1 天的护士交班。
     ⚠️ 必须 await：少了这一句，过场会在开场第一句就抢跑。 */
  await playDialog(prologueScript);
  await showDayTransition(1);
  startDay(0);
}

/* 脚本位于 body 末尾，DOM 已就绪；仍等 load 完成再启动，
   等价于 window.onload = initGame，但不会覆盖别人注册的 load 回调。 */
if (document.readyState === "complete") {
  initGame();
} else {
  window.addEventListener("load", initGame, { once: true });
}
