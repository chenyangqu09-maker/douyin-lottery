/* ===== 抽奖工具 =====
   名单 → 转盘开奖 → 记录 → 导出，数据存本地 */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const STORE = 'lottery-v2';
  const MAX_COUNT = 50;
  const MAX_WHEEL = 440;

  const SAMPLE = [
    '小满不满', '阿柚', '夜航船', '甜筒不加冰', '山月不知', '鲤鱼打挺',
    '啵啵茶', '十七', '一颗小白菜', '风里有诗', '橘子汽水', '老猫不睡',
    '追光者', '爆汁番茄', '阿黄不黄', '月亮邮差', '奶茶三分甜', '南风知我意'
  ];

  const state = {
    names: '',
    history: [],
    prize: '一等奖',
    count: 1,
    noRepeat: true,
    duration: 8,
    effects: true,
    sound: true,
    rotation: 0,
    highlight: -1,
    busy: false
  };

  const el = {
    names: $('#namesInput'),
    quickAdd: $('#quickAdd'),
    quickAddBtn: $('#quickAddBtn'),
    nameCount: $('#nameCount'),
    dupHint: $('#dupHint'),
    prize: $('#prizeInput'),
    count: $('#countInput'),
    duration: $('#durationSelect'),
    noRepeat: $('#noRepeat'),
    effects: $('#effectsToggle'),
    soundToggle: $('#soundToggle'),
    banner: $('#banner'),
    bannerPrize: $('#bannerPrize'),
    bannerNames: $('#bannerNames'),
    draw: $('#drawBtn'),
    hub: $('#hubBtn'),
    poolInfo: $('#poolInfo'),
    resultEmpty: $('#resultEmpty'),
    resultBody: $('#resultBody'),
    resultPrize: $('#resultPrize'),
    resultTime: $('#resultTime'),
    resultNames: $('#resultNames'),
    copy: $('#copyBtn'),
    historyList: $('#historyList'),
    historyEmpty: $('#historyEmpty'),
    historyCount: $('#historyCount'),
    stat: $('#stat'),
    toast: $('#toast')
  };

  /* ---------- 基础工具 ---------- */
  const pad2 = (n) => String(n).padStart(2, '0');
  const hhmmss = (ts) => {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  };
  const fullTime = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmmss(ts)}`;
  };
  const mod = (v, m) => ((v % m) + m) % m;

  const randInt = (n) => {
    if (n <= 0) return 0;
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % n;
  };

  // 一行一个，也支持逗号/顿号分隔；去掉行首序号和 @
  function parseNames(text) {
    return text
      .split(/\r?\n/)
      .flatMap((line) => line
        .replace(/^[\s\u200b-\u200d\ufeff]+/, '')
        .replace(/^\d+\s*[.、)）．]\s*/, '')
        .split(/[,，、;；|]+/))
      .map((s) => s.replace(/[\u200b-\u200d\ufeff]/g, '').trim())
      .map((s) => s.replace(/^@+/, '').trim())
      .filter(Boolean);
  }

  function uniq(list) {
    const seen = new Set();
    const out = [];
    for (const n of list) {
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
    return out;
  }

  function wheelNames() {
    return uniq(parseNames(state.names));
  }

  function wonNames() {
    const set = new Set();
    for (const r of state.history) for (const n of r.winners) set.add(n);
    return set;
  }

  function pool() {
    const all = wheelNames();
    if (!state.noRepeat) return all;
    const won = wonNames();
    return all.filter((n) => !won.has(n));
  }

  /* ---------- 存取 ---------- */
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORE, JSON.stringify({
          names: state.names,
          history: state.history,
          prize: state.prize,
          count: state.count,
          noRepeat: state.noRepeat,
          duration: state.duration,
          effects: state.effects,
          sound: state.sound
        }));
      } catch (_) { /* 隐私模式下忽略 */ }
    }, 200);
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORE);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (typeof d.names === 'string') state.names = d.names;
      if (Array.isArray(d.history)) {
        state.history = d.history.filter(
          (r) => r && Array.isArray(r.winners) && r.winners.length && r.time
        ).slice(0, 300);
      }
      if (typeof d.prize === 'string' && d.prize.trim()) state.prize = d.prize;
      if (Number.isFinite(d.count)) state.count = clampCount(d.count);
      if (typeof d.noRepeat === 'boolean') state.noRepeat = d.noRepeat;
      if (Number.isFinite(d.duration)) state.duration = clampDuration(d.duration);
      if (typeof d.effects === 'boolean') state.effects = d.effects;
      if (typeof d.sound === 'boolean') state.sound = d.sound;
    } catch (_) { /* 数据损坏则忽略 */ }
  }

  /* ---------- 音效（WebAudio 合成，无外部文件） ---------- */
  const Sound = (() => {
    let ac = null;
    let master = null;

    function ensure() {
      if (!state.sound) return null;
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try {
          ac = new AC();
          master = ac.createGain();
          master.gain.value = 0.85;
          master.connect(ac.destination);
        } catch (_) {
          ac = null;
          return null;
        }
      }
      if (ac.state === 'suspended') ac.resume().catch(() => {});
      return ac;
    }

    function tone(freq, dur, type, vol, delay = 0, glideTo = 0) {
      const a = ensure();
      if (!a) return;
      const t = a.currentTime + delay;
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g);
      g.connect(master);
      o.start(t);
      o.stop(t + dur + 0.03);
    }

    function sweep(dur, vol) {
      const a = ensure();
      if (!a) return;
      const t = a.currentTime;
      const len = Math.max(1, Math.floor(a.sampleRate * dur));
      const buf = a.createBuffer(1, len, a.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      const src = a.createBufferSource();
      src.buffer = buf;
      const bp = a.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.9;
      bp.frequency.setValueAtTime(420, t);
      bp.frequency.exponentialRampToValueAtTime(2600, t + dur);
      const g = a.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(master);
      src.start(t);
    }

    // 任何一种音效出问题都不能影响抽奖流程
    const safe = (fn) => (...args) => {
      try { return fn(...args); } catch (_) { return undefined; }
    };

    return {
      unlock: safe(() => ensure()),
      // 转盘经过分格的“咔哒”
      tick: safe(() => tone(1500 + Math.random() * 300, 0.035, 'square', 0.055, 0, 1150)),
      // 开转的呼呼声
      whoosh: safe(() => sweep(0.5, 0.06)),
      // 中奖：上行琶音 + 高音闪光
      win: safe(() => {
        [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, i) => {
          tone(f, 0.3, 'triangle', 0.11, i * 0.085);
        });
        tone(1567.98, 0.55, 'sine', 0.05, 0.44);
        tone(2093, 0.9, 'sine', 0.035, 0.5);
      })
    };
  })();

  /* ---------- 转盘 ---------- */
  const canvas = $('#wheel');
  const ctx = canvas.getContext('2d');
  const sprite = document.createElement('canvas');
  const holder = $('#wheelHolder');
  const area = $('#wheelArea');
  let wheelSize = 0;

  function clampCount(v) {
    return Math.min(MAX_COUNT, Math.max(1, Math.floor(Number(v) || 1)));
  }
  function clampDuration(v) {
    return [5, 8, 12, 18, 25].includes(Number(v)) ? Number(v) : 8;
  }

  function layoutWheel() {
    const rect = area.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const size = Math.max(200, Math.min(MAX_WHEEL, Math.round(Math.min(rect.width - 12, rect.height - 12))));
    holder.style.width = `${size}px`;
    holder.style.height = `${size}px`;

    const cssSize = Math.round(canvas.getBoundingClientRect().width);
    if (!cssSize) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cssSize === wheelSize && canvas.width === Math.round(cssSize * dpr)) return;
    wheelSize = cssSize;
    canvas.width = Math.round(cssSize * dpr);
    canvas.height = Math.round(cssSize * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildSprite();
    drawWheel();
  }

  function buildSprite() {
    const size = wheelSize;
    if (!size) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sprite.width = Math.round(size * dpr);
    sprite.height = Math.round(size * dpr);
    const s = sprite.getContext('2d');
    s.setTransform(dpr, 0, 0, dpr, 0, 0);
    s.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const R = size / 2 - 12;
    const names = wheelNames();
    const n = names.length;

    // 空名单：占位盘
    if (!n) {
      const seg = (Math.PI * 2) / 8;
      s.save();
      s.translate(cx, cy);
      for (let i = 0; i < 8; i++) {
        s.beginPath();
        s.moveTo(0, 0);
        s.arc(0, 0, R, -Math.PI / 2 + i * seg, -Math.PI / 2 + (i + 1) * seg);
        s.closePath();
        s.fillStyle = i % 2 ? '#f4f5f7' : '#fafbfc';
        s.fill();
      }
      s.restore();
      drawRim(s, cx, cy, R);
      return;
    }

    const seg = (Math.PI * 2) / n;
    const won = wonNames();

    s.save();
    s.translate(cx, cy);
    for (let i = 0; i < n; i++) {
      const a0 = -Math.PI / 2 + i * seg;
      s.beginPath();
      s.moveTo(0, 0);
      s.arc(0, 0, R, a0, a0 + seg);
      s.closePath();

      const isWin = state.highlight === i;
      const isWon = won.has(names[i]);
      let fill;
      if (isWin) fill = '#fe2c55';
      else if (isWon) fill = '#f2f3f5';
      else fill = i % 2 ? '#fce9ef' : '#ffffff';
      s.fillStyle = fill;
      s.fill();

      s.strokeStyle = '#e1e4ea';
      s.lineWidth = 1;
      s.stroke();
    }

    // 文字（转盘停下时，左半圈自动翻转，避免倒着读）
    if (n <= 34) {
      const arc = (Math.PI * 2 * R * 0.72) / n;
      const fs = Math.min(16, Math.max(10, arc * 0.42));
      s.font = `600 ${fs}px -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif`;
      s.textBaseline = 'middle';
      const maxW = R * 0.54;
      for (let i = 0; i < n; i++) {
        const name = names[i];
        const isWin = state.highlight === i;
        const base = -Math.PI / 2 + i * seg + seg / 2;
        // 只在明显朝左时才翻转，避免正上/正下方出现倒字；中奖格固定朝外
        const flip = !isWin && Math.cos(state.rotation + base) < -0.05;
        s.save();
        s.rotate(base + (flip ? Math.PI : 0));
        s.textAlign = flip ? 'left' : 'right';
        s.fillStyle = isWin ? '#ffffff' : (won.has(name) ? '#c3c8d0' : '#2b3038');
        let label = name;
        if (s.measureText(label).width > maxW) {
          while (label.length > 1 && s.measureText(label + '…').width > maxW) {
            label = label.slice(0, -1);
          }
          label += '…';
        }
        s.fillText(label, flip ? -R * 0.9 : R * 0.9, 0);
        s.restore();
      }
    } else {
      s.fillStyle = '#cfd4da';
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + i * seg + seg / 2;
        s.beginPath();
        s.arc(Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82, 2.2, 0, Math.PI * 2);
        s.fill();
      }
    }
    s.restore();

    drawRim(s, cx, cy, R);
  }

  function drawRim(s, cx, cy, R) {
    s.beginPath();
    s.arc(cx, cy, R + 4, 0, Math.PI * 2);
    s.strokeStyle = '#ffffff';
    s.lineWidth = 8;
    s.stroke();

    s.beginPath();
    s.arc(cx, cy, R + 8, 0, Math.PI * 2);
    s.strokeStyle = '#e6e8ec';
    s.lineWidth = 1;
    s.stroke();
  }

  function drawWheel() {
    if (!wheelSize) return;
    ctx.clearRect(0, 0, wheelSize, wheelSize);
    ctx.save();
    ctx.translate(wheelSize / 2, wheelSize / 2);
    ctx.rotate(state.rotation);
    ctx.drawImage(sprite, -wheelSize / 2, -wheelSize / 2, wheelSize, wheelSize);
    ctx.restore();
  }

  // 名单变了就重画；正在转的话等停下来再画，避免扇区中途变化
  function refreshWheel() {
    if (state.busy) {
      pendingWheelRefresh = true;
      return;
    }
    buildSprite();
    drawWheel();
  }

  // 转速曲线：起步加速 → 匀速 → 长减速，全程有速度感，落点减速到 0
  function spinProgress(t, a = 0.1, b = 0.62) {
    const total = a / 2 + (b - a) + (1 - b) / 2;
    let pos;
    if (t < a) {
      pos = 0.5 * (t - (a / Math.PI) * Math.sin((Math.PI * t) / a));
    } else if (t <= b) {
      pos = a / 2 + (t - a);
    } else {
      const k = (t - b) / (1 - b);
      pos = total - (1 - b) * (0.5 * (1 - k) - Math.sin(Math.PI * k) / (2 * Math.PI));
    }
    return Math.max(0, Math.min(1, pos / total));
  }

  function spin(targetIdx, duration, roster) {
    return new Promise((resolve) => {
      const n = (roster || wheelNames()).length;
      if (!n) { resolve(); return; }
      const seg = (Math.PI * 2) / n;
      const turns = Math.max(5, Math.round(duration / 850)) + randInt(3);
      const jitter = (Math.random() - 0.5) * seg * 0.5;
      const from = state.rotation;
      const delta = turns * Math.PI * 2 + mod(-(targetIdx * seg + seg / 2) + jitter - from, Math.PI * 2);
      const t0 = performance.now();
      let lastSeg = Math.floor(from / seg);
      let lastTick = 0;

      Sound.whoosh();

      const frame = (now) => {
        const t = Math.min(1, (now - t0) / duration);
        state.rotation = from + delta * spinProgress(t);
        drawWheel();

        // 经过分格时咔哒一声，越转越慢
        const cur = Math.floor(state.rotation / seg);
        if (cur !== lastSeg) {
          lastSeg = cur;
          if (now - lastTick > 38) {
            lastTick = now;
            Sound.tick();
          }
        }

        if (t < 1) {
          requestAnimationFrame(frame);
        } else {
          state.rotation = mod(from + delta, Math.PI * 2);
          state.highlight = targetIdx;
          buildSprite();
          drawWheel();
          resolve();
        }
      };
      requestAnimationFrame(frame);
    });
  }

  /* ---------- 中奖特效 ---------- */
  const confettiCanvas = $('#confetti');
  const confettiCtx = confettiCanvas.getContext('2d');
  const CONFETTI_COLORS = ['#fe2c55', '#ff8fa3', '#ffd166', '#25f4ee', '#ffffff', '#ffb3c1'];
  let confettiPieces = [];
  let confettiRAF = 0;
  let confettiBox = { w: 0, h: 0 };

  const reduceMotion = () =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 全屏画布
  function sizeConfetti() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    confettiCanvas.width = Math.round(w * dpr);
    confettiCanvas.height = Math.round(h * dpr);
    confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    confettiBox = { w, h };
  }

  function stopConfetti() {
    if (confettiRAF) cancelAnimationFrame(confettiRAF);
    confettiRAF = 0;
    confettiPieces = [];
    confettiCanvas.style.display = 'none';
    if (confettiBox.w) confettiCtx.clearRect(0, 0, confettiBox.w, confettiBox.h);
  }

  function spawnPieces(count, x, y, spreadX, dir, spread, vmin, vmax) {
    for (let i = 0; i < count; i++) {
      const angle = dir + (Math.random() - 0.5) * spread;
      const speed = vmin + Math.random() * (vmax - vmin);
      confettiPieces.push({
        x: x + (Math.random() - 0.5) * spreadX,
        y: y + (Math.random() - 0.5) * 30,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        w: 4 + Math.random() * 7,
        h: 7 + Math.random() * 9,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.32,
        color: CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0],
        life: 0
      });
    }
  }

  function burstConfetti() {
    if (!state.effects || reduceMotion()) return;
    const wheel = $('#wheelHolder');
    if (!wheel) return;
    const wr = wheel.getBoundingClientRect();
    if (!wr.width) return;

    sizeConfetti();
    confettiCanvas.style.display = 'block';

    const W = window.innerWidth;
    const H = window.innerHeight;
    const cx = wr.left + wr.width / 2;
    const cy = wr.top + wr.height * 0.42;

    // 转盘正上方炸开
    spawnPieces(110, cx, cy, wr.width * 0.5, -Math.PI / 2, 1.2, 5, 12);
    // 左下、右下礼炮斜着打进画面
    spawnPieces(55, -20, H + 10, 30, -Math.PI / 3, 0.45, 13, 21);
    spawnPieces(55, W + 20, H + 10, 30, (-Math.PI * 2) / 3, 0.45, 13, 21);

    if (!confettiRAF) confettiRAF = requestAnimationFrame(stepConfetti);
  }

  function stepConfetti() {
    const { w, h } = confettiBox;
    confettiCtx.clearRect(0, 0, w, h);
    const alive = [];
    for (const p of confettiPieces) {
      p.vy += 0.3;
      p.vx *= 0.992;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      p.life += 1;
      if (p.y < h + 40 && p.x > -80 && p.x < w + 80 && p.life < 320) alive.push(p);

      confettiCtx.save();
      confettiCtx.translate(p.x, p.y);
      confettiCtx.rotate(p.rot);
      confettiCtx.fillStyle = p.color;
      confettiCtx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      confettiCtx.restore();
    }
    confettiPieces = alive;
    if (confettiPieces.length) {
      confettiRAF = requestAnimationFrame(stepConfetti);
    } else {
      confettiRAF = 0;
      confettiCtx.clearRect(0, 0, w, h);
      confettiCanvas.style.display = 'none';
    }
  }

  function clearWinEffect() {
    const box = document.querySelector('.result');
    if (box) box.classList.remove('is-win');
    const holder = $('#wheelHolder');
    if (holder) holder.classList.remove('is-win');
  }

  function playWinEffect(rec) {
    if (!state.effects) return;
    const box = document.querySelector('.result');
    if (box) {
      box.classList.remove('is-win');
      void box.offsetWidth; // 重启动画
      box.classList.add('is-win');
    }
    const holder = $('#wheelHolder');
    if (holder && !reduceMotion()) {
      holder.classList.remove('is-win');
      void holder.offsetWidth;
      holder.classList.add('is-win');
    }
    burstConfetti();
    if (rec) showBanner(rec);
    setTimeout(clearWinEffect, 1400);
  }

  /* ---------- 中奖横幅 ---------- */
  let bannerTimer = 0;

  function showBanner(rec) {
    if (!state.effects || !el.banner) return;
    el.bannerPrize.textContent = rec.prize;
    el.bannerNames.textContent = rec.winners.join('、');
    el.bannerNames.title = rec.winners.join('、');
    el.banner.hidden = false;
    void el.banner.offsetWidth;
    el.banner.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(hideBanner, 3600);
  }

  function hideBanner() {
    clearTimeout(bannerTimer);
    el.banner.classList.remove('show');
    bannerTimer = setTimeout(() => { el.banner.hidden = true; }, 460);
  }

  function resetBanner() {
    clearTimeout(bannerTimer);
    el.banner.classList.remove('show');
    el.banner.hidden = true;
  }

  /* ---------- 渲染 ---------- */
  function renderNames() {
    const all = parseNames(state.names);
    el.nameCount.textContent = `${all.length} 人`;
    const dup = all.length - uniq(all).length;
    el.dupHint.textContent = dup > 0 ? `${dup} 个重名，按 1 人算` : '';
  }

  function renderMeta() {
    el.poolInfo.textContent = `可抽 ${pool().length} 人`;
    el.stat.textContent = `共 ${state.history.length} 轮 · ${state.history.reduce((a, r) => a + r.winners.length, 0)} 人次`;
    el.historyCount.textContent = `${state.history.length} 条`;
  }

  function renderResult(rec, celebrate) {
    if (!rec) {
      el.resultEmpty.hidden = false;
      el.resultBody.hidden = true;
      clearWinEffect();
      return;
    }
    el.resultEmpty.hidden = true;
    el.resultBody.hidden = false;
    el.resultPrize.textContent = rec.prize;
    el.resultTime.textContent = hhmmss(rec.time);
    el.resultNames.innerHTML = '';
    rec.winners.forEach((name, i) => {
      const span = document.createElement('span');
      span.className = 'result-name';
      if (celebrate && state.effects) span.style.animationDelay = `${i * 90}ms`;
      span.textContent = name;
      el.resultNames.appendChild(span);
    });
    if (celebrate) playWinEffect(rec);
  }

  function renderHistory() {
    const list = state.history;
    el.historyEmpty.hidden = list.length > 0;
    el.historyList.hidden = list.length === 0;
    el.historyList.innerHTML = '';
    const frag = document.createDocumentFragment();
    list.forEach((rec, i) => {
      const row = document.createElement('div');
      row.className = 'h-row';
      row.dataset.id = rec.id;

      const no = document.createElement('span');
      no.className = 'h-no';
      no.textContent = String(list.length - i);

      const prize = document.createElement('span');
      prize.className = 'h-prize';
      prize.textContent = rec.prize;
      prize.title = rec.prize;

      const names = document.createElement('span');
      names.className = 'h-names';
      names.textContent = rec.winners.join('、');
      names.title = rec.winners.join('、');

      const time = document.createElement('span');
      time.className = 'h-time';
      time.textContent = hhmmss(rec.time);
      time.title = fullTime(rec.time);

      const del = document.createElement('button');
      del.className = 'h-del';
      del.type = 'button';
      del.textContent = '×';
      del.title = '删除这条记录';
      del.dataset.del = rec.id;

      row.append(no, prize, names, time, del);
      frag.appendChild(row);
    });
    el.historyList.appendChild(frag);
  }

  function renderAll() {
    renderNames();
    renderMeta();
    renderResult(state.history[0] || null);
    renderHistory();
  }

  /* ---------- 抽奖 ---------- */
  let pendingWheelRefresh = false;

  function setBusy(b) {
    state.busy = b;
    el.draw.disabled = b;
    el.hub.disabled = b;
    el.draw.textContent = b ? '抽取中…' : '开始抽奖';
    el.hub.textContent = b ? '…' : '开始';
    // 名单在抽奖过程中保持可编辑，不锁输入框
  }

  async function draw() {
    if (state.busy) return;

    const roster = wheelNames();
    if (!roster.length) {
      toast('先在左边填参与名单');
      el.names.focus();
      return;
    }

    const avail = pool();
    if (!avail.length) {
      toast(state.noRepeat ? '名单里的人都中过奖了，清空记录可重抽' : '没有可抽的人');
      return;
    }

    const want = clampCount(state.count);
    const n = Math.min(want, avail.length);
    if (n < want) toast(`可抽人数只剩 ${avail.length} 人`);

    // 不放回抽取
    const copy = avail.slice();
    const winners = [];
    for (let i = 0; i < n; i++) {
      const k = randInt(copy.length);
      winners.push(copy[k]);
      copy.splice(k, 1);
    }

    const targetIdx = roster.indexOf(winners[0]);
    const duration = state.duration * 1000;

    setBusy(true);
    state.highlight = -1;
    clearWinEffect();
    resetBanner();
    stopConfetti();
    buildSprite();
    drawWheel();

    try {
      // 用开奖前的名单做转盘几何，边转边改名单也不会错位
      await spin(targetIdx >= 0 ? targetIdx : 0, duration, roster);
      Sound.win();
    } catch (err) {
      console.error(err);
    } finally {
      setBusy(false);
    }

    // 转动期间名单被改过：重建转盘，并且不再把红扇区指向旧位置
    if (!sameList(roster, wheelNames())) {
      state.highlight = -1;
      pendingWheelRefresh = false;
      buildSprite();
      drawWheel();
    } else if (pendingWheelRefresh) {
      pendingWheelRefresh = false;
      buildSprite();
      drawWheel();
    }

    const rec = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      prize: (state.prize.trim() || '抽奖').slice(0, 12),
      winners,
      time: Date.now()
    };
    state.history.unshift(rec);
    if (state.history.length > 300) state.history.length = 300;

    save();
    renderResult(rec, true);
    renderHistory();
    renderMeta();
  }

  function sameList(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /* ---------- 记录操作 ---------- */
  el.historyList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    const id = btn.dataset.del;
    state.history = state.history.filter((r) => r.id !== id);
    save();
    renderResult(state.history[0] || null);
    renderHistory();
    renderMeta();
  });

  $('#clearHistoryBtn').addEventListener('click', () => {
    if (!state.history.length) return toast('还没有记录');
    if (!confirm('清空全部中奖记录？名单会保留。')) return;
    state.history = [];
    state.highlight = -1;
    save();
    renderAll();
    refreshWheel();
    toast('记录已清空');
  });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy') ? resolve() : reject(new Error('copy failed'));
      } catch (err) {
        reject(err);
      } finally {
        ta.remove();
      }
    });
  }

  el.copy.addEventListener('click', () => {
    const rec = state.history[0];
    if (!rec) return;
    copyText(`${rec.prize}：${rec.winners.join('、')}`)
      .then(() => toast('已复制'))
      .catch(() => toast('复制失败，请手动选择'));
  });

  /* ---------- 导出 ---------- */
  $('#exportBtn').addEventListener('click', () => {
    if (!state.history.length) return toast('还没有记录可导出');
    const rows = [['轮次', '奖项', '中奖者', '开奖时间']];
    state.history.slice().reverse().forEach((rec, i) => {
      rows.push([String(i + 1), rec.prize, rec.winners.join('、'), fullTime(rec.time)]);
    });
    const csv = '\uFEFF' + rows
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `抽奖记录_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast('已导出 CSV');
  });

  /* ---------- 名单操作 ---------- */
  // 一次可以加多个：有逗号/顿号/分号就按这些切，否则按空格切
  function splitQuickInput(text) {
    const t = String(text || '');
    if (/[,，、;；|]/.test(t)) return t.split(/[,，、;；|]+/);
    return t.split(/\s+/);
  }

  function addNames(raw) {
    const tokens = splitQuickInput(raw)
      .map((s) => s.replace(/[\u200b-\u200d\ufeff]/g, '').trim())
      .map((s) => s.replace(/^@+/, '').trim())
      .map((s) => s.replace(/^\d+\s*[.、)）．]\s*/, '').trim())
      .filter(Boolean);

    const exist = new Set(parseNames(state.names));
    const fresh = [];
    let dup = 0;
    for (const name of tokens) {
      if (exist.has(name)) { dup += 1; continue; }
      exist.add(name);
      fresh.push(name);
    }
    if (!fresh.length) return { added: 0, dup };

    const body = state.names.replace(/[\s\u200b]+$/, '');
    state.names = body ? `${body}\n${fresh.join('\n')}` : fresh.join('\n');
    el.names.value = state.names;
    if (el.names.scrollHeight) el.names.scrollTop = el.names.scrollHeight;
    renderNames();
    renderMeta();
    save();
    refreshWheel();
    return { added: fresh.length, dup };
  }

  function submitQuickAdd() {
    const v = el.quickAdd.value;
    if (!v.trim()) {
      el.quickAdd.value = '';
      el.quickAdd.focus();
      return;
    }
    const { added, dup } = addNames(v);
    if (added) {
      el.quickAdd.value = '';
      toast(dup ? `已添加 ${added} 人，${dup} 个重复跳过` : `已添加 ${added} 人`);
    } else {
      toast(dup ? '这些昵称都已在名单里' : '没识别到有效昵称');
    }
    el.quickAdd.focus();
  }

  el.quickAdd.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    submitQuickAdd();
  });
  el.quickAddBtn.addEventListener('click', submitQuickAdd);

  let namesTimer = 0;
  el.names.addEventListener('input', () => {
    state.names = el.names.value;
    renderNames();
    renderMeta();
    save();
    clearTimeout(namesTimer);
    namesTimer = setTimeout(refreshWheel, 150);
  });

  $('#dedupeBtn').addEventListener('click', () => {
    const before = parseNames(state.names).length;
    const names = uniq(parseNames(state.names));
    if (!names.length) return toast('名单是空的');
    if (names.length === before) return toast('没有重复的名字');
    state.names = names.join('\n');
    el.names.value = state.names;
    renderNames();
    renderMeta();
    save();
    refreshWheel();
    toast(`去掉了 ${before - names.length} 个重名`);
  });

  $('#sampleBtn').addEventListener('click', () => {
    const exist = new Set(parseNames(state.names));
    if (!exist.size) {
      state.names = SAMPLE.join('\n');
      el.names.value = state.names;
      renderNames();
      renderMeta();
      save();
      refreshWheel();
      toast('已填入 18 个示例昵称');
      return;
    }
    const add = SAMPLE.filter((n) => !exist.has(n));
    if (!add.length) return toast('示例昵称都已经在名单里了');
    state.names = state.names.replace(/\s*$/, '') + (state.names.trim() ? '\n' : '') + add.join('\n');
    el.names.value = state.names;
    renderNames();
    renderMeta();
    save();
    refreshWheel();
    toast(`追加了 ${add.length} 个示例昵称`);
  });

  $('#clearNamesBtn').addEventListener('click', () => {
    if (!state.names.trim()) return toast('名单本来就是空的');
    if (!confirm('清空参与名单？中奖记录会保留。')) return;
    state.names = '';
    el.names.value = '';
    state.highlight = -1;
    renderNames();
    renderMeta();
    save();
    refreshWheel();
    toast('名单已清空');
  });

  /* ---------- 设置 ---------- */
  el.prize.addEventListener('input', () => {
    state.prize = el.prize.value;
    save();
  });

  el.count.addEventListener('change', () => {
    state.count = clampCount(el.count.value);
    el.count.value = String(state.count);
    save();
    renderMeta();
  });
  el.count.addEventListener('input', () => {
    if (el.count.value !== '' && Number(el.count.value) > MAX_COUNT) {
      el.count.value = String(MAX_COUNT);
    }
  });

  el.duration.addEventListener('change', () => {
    state.duration = clampDuration(el.duration.value);
    el.duration.value = String(state.duration);
    save();
  });

  el.noRepeat.addEventListener('change', () => {
    state.noRepeat = el.noRepeat.checked;
    save();
    renderMeta();
  });

  el.effects.addEventListener('change', () => {
    state.effects = el.effects.checked;
    save();
    if (!state.effects) {
      clearWinEffect();
      resetBanner();
      stopConfetti();
    }
  });

  el.soundToggle.addEventListener('change', () => {
    state.sound = el.soundToggle.checked;
    save();
    if (state.sound) Sound.unlock();
  });

  /* ---------- 抽奖按钮 / 快捷键 ---------- */
  el.draw.addEventListener('click', () => { Sound.unlock(); draw(); });
  el.hub.addEventListener('click', () => { Sound.unlock(); draw(); });

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' && e.key !== 'Enter') return;
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (typing) return;
    if (e.code === 'Space') e.preventDefault();
    if (e.repeat) return;
    draw();
  });

  /* ---------- 提示 ---------- */
  let toastTimer = 0;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2000);
  }

  /* ---------- 启动 ---------- */
  load();
  el.names.value = state.names;
  el.prize.value = state.prize;
  el.count.value = String(state.count);
  el.duration.value = String(state.duration);
  el.noRepeat.checked = state.noRepeat;
  el.effects.checked = state.effects;
  el.soundToggle.checked = state.sound;
  renderAll();

  layoutWheel();
  requestAnimationFrame(layoutWheel);

  const ro = new ResizeObserver(() => layoutWheel());
  ro.observe(area);

  let rz = 0;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => {
      stopConfetti();
      layoutWheel();
    }, 100);
  });
  window.addEventListener('scroll', stopConfetti, { passive: true });
})();
