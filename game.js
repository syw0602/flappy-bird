(() => {
  'use strict';

  const WIDTH = 400;
  const HEIGHT = 600;
  const GROUND_HEIGHT = 84;
  const GROUND_Y = HEIGHT - GROUND_HEIGHT;
  const PIPE_WIDTH = 62;
  const PIPE_CAP_HEIGHT = 24;
  const PIPE_CAP_OVERHANG = 6;
  const BIRD_X = 112;
  const BIRD_VISUAL_RADIUS = 16;
  const BIRD_HIT_RADIUS = BIRD_VISUAL_RADIUS * 0.8;
  const GAP_EDGE_MARGIN = 64;
  const DEATH_COOLDOWN_SEC = 0.45;
  const STORAGE_THEME_KEY = 'flappy_theme';
  const STORAGE_MUTE_KEY = 'flappy_muted';
  const STORAGE_DIFF_KEY = 'flappy_difficulty';

  const DIFFICULTIES = {
    easy: {
      label: '简单',
      gravity: 1180,
      flapVelocity: -380,
      pipeSpeed: 160,
      pipeGap: 158,
      pipeSpacing: 245,
      maxGapDelta: 120,
    },
    classic: {
      label: '经典',
      gravity: 1350,
      flapVelocity: -410,
      pipeSpeed: 185,
      pipeGap: 132,
      pipeSpacing: 228,
      maxGapDelta: 155,
    },
    hard: {
      label: '困难',
      gravity: 1520,
      flapVelocity: -435,
      pipeSpeed: 215,
      pipeGap: 114,
      pipeSpacing: 212,
      maxGapDelta: 185,
    },
  };

  function safeStorageGet(key, fallback) {
    try {
      const value = window.localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  function safeStorageSet(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
    } catch (_) {
      // Ignore storage errors in restricted environments
    }
  }

  const SoundFX = (() => {
    let ctx = null;
    let muted = safeStorageGet(STORAGE_MUTE_KEY, '0') === '1';

    function ensureContext() {
      if (muted) return null;
      try {
        if (!ctx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return null;
          ctx = new AudioCtx();
        }
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        return ctx;
      } catch (_) {
        return null;
      }
    }

    function playTone({ type = 'sine', startFreq, endFreq, duration, gainPeak = 0.14, delay = 0 }) {
      const audio = ensureContext();
      if (!audio) return;
      try {
        const t0 = audio.currentTime + delay;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(startFreq, t0);
        if (endFreq && endFreq !== startFreq) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + duration);
        }
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start(t0);
        osc.stop(t0 + duration + 0.02);
      } catch (_) {
        // Ignore audio failures
      }
    }

    return {
      isMuted() {
        return muted;
      },
      toggleMute() {
        muted = !muted;
        safeStorageSet(STORAGE_MUTE_KEY, muted ? '1' : '0');
        return muted;
      },
      unlock() {
        ensureContext();
      },
      flap() {
        playTone({ type: 'triangle', startFreq: 280, endFreq: 520, duration: 0.11, gainPeak: 0.13 });
      },
      score() {
        playTone({ type: 'sine', startFreq: 660, endFreq: 660, duration: 0.08, gainPeak: 0.11 });
        playTone({ type: 'sine', startFreq: 990, endFreq: 1040, duration: 0.16, gainPeak: 0.12, delay: 0.065 });
      },
      hit() {
        playTone({ type: 'sawtooth', startFreq: 210, endFreq: 68, duration: 0.24, gainPeak: 0.16 });
        playTone({ type: 'square', startFreq: 130, endFreq: 55, duration: 0.16, gainPeak: 0.08, delay: 0.04 });
      },
      newBest() {
        playTone({ type: 'triangle', startFreq: 523, endFreq: 523, duration: 0.09, gainPeak: 0.12, delay: 0.14 });
        playTone({ type: 'triangle', startFreq: 659, endFreq: 659, duration: 0.09, gainPeak: 0.12, delay: 0.22 });
        playTone({ type: 'triangle', startFreq: 784, endFreq: 1046, duration: 0.22, gainPeak: 0.14, delay: 0.3 });
      },
    };
  })();

  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');
  const scoreValueEl = document.getElementById('scoreValue');
  const bestValueEl = document.getElementById('bestValue');
  const themeBtn = document.getElementById('themeBtn');
  const soundBtn = document.getElementById('soundBtn');
  const pauseBtn = document.getElementById('pauseBtn');
  const difficultyButtons = Array.from(document.querySelectorAll('[data-difficulty]'));

  let dpr = 1;
  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(WIDTH * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeCanvas();
  window.addEventListener('resize', () => {
    resizeCanvas();
    render();
  });

  let difficultyKey = safeStorageGet(STORAGE_DIFF_KEY, 'classic');
  if (!DIFFICULTIES[difficultyKey]) {
    difficultyKey = 'classic';
  }

  let isNight = safeStorageGet(STORAGE_THEME_KEY, 'day') === 'night';
  let state = 'ready'; // 'ready' | 'playing' | 'paused' | 'gameover'
  let score = 0;
  let bestScores = {
    easy: parseInt(safeStorageGet('flappy_best_easy', '0'), 10) || 0,
    classic: parseInt(safeStorageGet('flappy_best_classic', '0'), 10) || 0,
    hard: parseInt(safeStorageGet('flappy_best_hard', '0'), 10) || 0,
  };
  let isNewBest = false;

  const bird = {
    x: BIRD_X,
    y: GROUND_Y * 0.45,
    vy: 0,
    angle: 0,
    wingPhase: 0,
  };

  let pipes = [];
  let particles = [];
  let floatingTexts = [];
  let lastGapTop = null;

  let scrollDistance = 0;
  let animTime = 0;
  let deathCooldown = 0;
  let flashAlpha = 0;
  let shakeTime = 0;
  let shakeDuration = 0.18;
  let shakeMagnitude = 4;

  const clouds = [
    { x: 55, y: 74, r: 24, speed: 12 },
    { x: 205, y: 56, r: 30, speed: 9 },
    { x: 340, y: 98, r: 22, speed: 14 },
    { x: 145, y: 142, r: 18, speed: 11 },
  ];

  const stars = Array.from({ length: 28 }, (_, i) => ({
    x: ((i * 73 + 29) % (WIDTH - 20)) + 10,
    y: ((i * 53 + 17) % 240) + 18,
    size: (i % 3 === 0 ? 2.2 : 1.3),
    phase: i * 1.13,
  }));

  function getConfig() {
    return DIFFICULTIES[difficultyKey];
  }

  function getBest() {
    return bestScores[difficultyKey] || 0;
  }

  function setBest(val) {
    bestScores[difficultyKey] = val;
    safeStorageSet(`flappy_best_${difficultyKey}`, val);
  }

  function syncUI() {
    scoreValueEl.textContent = String(score);
    bestValueEl.textContent = String(getBest());
    document.body.classList.toggle('theme-night', isNight);
    themeBtn.textContent = isNight ? '白天' : '夜晚';
    soundBtn.textContent = SoundFX.isMuted() ? '静音' : '音效开';
    soundBtn.classList.toggle('is-active', SoundFX.isMuted());
    pauseBtn.textContent = state === 'paused' ? '继续' : '暂停';
    pauseBtn.classList.toggle('is-active', state === 'paused');
    pauseBtn.disabled = state !== 'playing' && state !== 'paused';
    pauseBtn.style.opacity = pauseBtn.disabled ? '0.5' : '1';
    for (const btn of difficultyButtons) {
      btn.classList.toggle('is-active', btn.dataset.difficulty === difficultyKey);
    }
  }

  function spawnPipe(startX) {
    const cfg = getConfig();
    const minTop = GAP_EDGE_MARGIN;
    const maxTop = GROUND_Y - GAP_EDGE_MARGIN - cfg.pipeGap;
    let gapTop;
    if (lastGapTop === null) {
      gapTop = minTop + Math.random() * (maxTop - minTop);
    } else {
      const low = Math.max(minTop, lastGapTop - cfg.maxGapDelta);
      const high = Math.min(maxTop, lastGapTop + cfg.maxGapDelta);
      gapTop = low + Math.random() * (high - low);
    }
    lastGapTop = gapTop;
    pipes.push({
      x: startX,
      gapTop,
      gapHeight: cfg.pipeGap,
      passed: false,
    });
  }

  function resetWorld(targetState) {
    score = 0;
    isNewBest = false;
    bird.x = BIRD_X;
    bird.y = GROUND_Y * 0.46;
    bird.vy = 0;
    bird.angle = 0;
    bird.wingPhase = 0;
    pipes = [];
    particles = [];
    floatingTexts = [];
    lastGapTop = null;
    deathCooldown = 0;
    flashAlpha = 0;
    shakeTime = 0;
    state = targetState;
    if (targetState === 'playing') {
      spawnPipe(WIDTH + 140);
    }
    syncUI();
  }

  function spawnFlapPuff() {
    for (let i = 0; i < 5; i += 1) {
      const angle = Math.PI * 0.65 + (Math.random() - 0.5) * 1.1;
      const speed = 35 + Math.random() * 55;
      particles.push({
        x: bird.x - 10,
        y: bird.y + 4,
        vx: Math.cos(angle) * speed - 35,
        vy: Math.sin(angle) * speed + 15,
        r: 2.5 + Math.random() * 2.5,
        life: 0,
        maxLife: 0.32 + Math.random() * 0.14,
        color: isNight ? 'rgba(220, 236, 255, 0.85)' : 'rgba(255, 255, 255, 0.9)',
        gravity: 40,
      });
    }
  }

  function spawnFeathers() {
    const colors = ['#ffd43b', '#fcc419', '#fff3bf', '#f76707'];
    for (let i = 0; i < 14; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 70 + Math.random() * 170;
      particles.push({
        x: bird.x,
        y: bird.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60,
        r: 3 + Math.random() * 3,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.35,
        color: colors[i % colors.length],
        gravity: 420,
      });
    }
  }

  function spawnScorePopup(text) {
    floatingTexts.push({
      x: bird.x + 12,
      y: bird.y - 24,
      vy: -62,
      text,
      life: 0,
      maxLife: 0.72,
    });
  }

  function triggerGameOver() {
    if (state === 'gameover') return;
    state = 'gameover';
    deathCooldown = DEATH_COOLDOWN_SEC;
    flashAlpha = 0.65;
    shakeTime = shakeDuration;
    bird.vy = Math.min(bird.vy, 120);
    spawnFeathers();
    SoundFX.hit();
    if (isNewBest) {
      SoundFX.newBest();
    }
    syncUI();
  }

  function performFlap() {
    SoundFX.unlock();
    const cfg = getConfig();
    if (state === 'ready') {
      resetWorld('playing');
      bird.vy = cfg.flapVelocity;
      bird.angle = -0.44;
      spawnFlapPuff();
      SoundFX.flap();
      return;
    }
    if (state === 'playing') {
      bird.vy = cfg.flapVelocity;
      bird.angle = -0.44;
      spawnFlapPuff();
      SoundFX.flap();
      return;
    }
    if (state === 'gameover' && deathCooldown <= 0) {
      resetWorld('playing');
      bird.vy = cfg.flapVelocity;
      bird.angle = -0.44;
      spawnFlapPuff();
      SoundFX.flap();
    }
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      syncUI();
    } else if (state === 'paused') {
      state = 'playing';
      lastTime = performance.now();
      syncUI();
    }
  }

  function circleIntersectsRect(cx, cy, r, rx, ry, rw, rh) {
    const closestX = Math.max(rx, Math.min(cx, rx + rw));
    const closestY = Math.max(ry, Math.min(cy, ry + rh));
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy <= r * r;
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    for (let i = floatingTexts.length - 1; i >= 0; i -= 1) {
      const ft = floatingTexts[i];
      ft.life += dt;
      if (ft.life >= ft.maxLife) {
        floatingTexts.splice(i, 1);
        continue;
      }
      ft.y += ft.vy * dt;
    }
  }

  function update(dt) {
    const cfg = getConfig();

    if (state === 'paused') {
      return;
    }

    animTime += dt;

    if (flashAlpha > 0) {
      flashAlpha = Math.max(0, flashAlpha - dt * 2.4);
    }
    if (shakeTime > 0) {
      shakeTime = Math.max(0, shakeTime - dt);
    }

    if (state === 'ready') {
      scrollDistance += cfg.pipeSpeed * 0.45 * dt;
      for (const c of clouds) {
        c.x -= c.speed * 0.6 * dt;
        if (c.x + c.r * 2 < -20) c.x = WIDTH + c.r * 2 + 10;
      }
      bird.y = GROUND_Y * 0.46 + Math.sin(animTime * 3.8) * 9;
      bird.angle = Math.sin(animTime * 3.8 - 0.5) * 0.08;
      bird.wingPhase += dt * 11;
      updateParticles(dt);
      return;
    }

    if (state === 'playing') {
      const speed = cfg.pipeSpeed + Math.min(score * 0.9, 40);
      scrollDistance += speed * dt;
      for (const c of clouds) {
        c.x -= c.speed * dt;
        if (c.x + c.r * 2 < -20) c.x = WIDTH + c.r * 2 + 10;
      }

      bird.vy += cfg.gravity * dt;
      bird.y += bird.vy * dt;
      bird.wingPhase += dt * (bird.vy < 0 ? 18 : 9);

      if (bird.y - BIRD_VISUAL_RADIUS < 0) {
        bird.y = BIRD_VISUAL_RADIUS;
        if (bird.vy < 0) bird.vy = 0;
      }

      const targetAngle = Math.max(-0.44, Math.min(1.48, (bird.vy / 520) * 1.48));
      const lerpRate = bird.vy < 0 ? 16 : 6.5;
      bird.angle += (targetAngle - bird.angle) * Math.min(1, lerpRate * dt);

      // Move and spawn pipes
      for (let i = pipes.length - 1; i >= 0; i -= 1) {
        const pipe = pipes[i];
        pipe.x -= speed * dt;
        if (!pipe.passed && pipe.x + PIPE_WIDTH / 2 < bird.x) {
          pipe.passed = true;
          score += 1;
          if (score > getBest()) {
            setBest(score);
            isNewBest = true;
          }
          SoundFX.score();
          spawnScorePopup('+1');
          syncUI();
        }
        if (pipe.x + PIPE_WIDTH + PIPE_CAP_OVERHANG < -10) {
          pipes.splice(i, 1);
        }
      }

      if (pipes.length === 0 || pipes[pipes.length - 1].x <= WIDTH - cfg.pipeSpacing) {
        spawnPipe(WIDTH + 20);
      }

      // Collision checks
      if (bird.y + BIRD_HIT_RADIUS >= GROUND_Y) {
        bird.y = GROUND_Y - BIRD_HIT_RADIUS;
        triggerGameOver();
      } else {
        for (const pipe of pipes) {
          const hitTop = circleIntersectsRect(
            bird.x,
            bird.y,
            BIRD_HIT_RADIUS,
            pipe.x,
            0,
            PIPE_WIDTH,
            pipe.gapTop
          );
          const lowerTop = pipe.gapTop + pipe.gapHeight;
          const hitBottom = circleIntersectsRect(
            bird.x,
            bird.y,
            BIRD_HIT_RADIUS,
            pipe.x,
            lowerTop,
            PIPE_WIDTH,
            GROUND_Y - lowerTop
          );
          if (hitTop || hitBottom) {
            triggerGameOver();
            break;
          }
        }
      }

      updateParticles(dt);
      return;
    }

    if (state === 'gameover') {
      if (deathCooldown > 0) {
        deathCooldown = Math.max(0, deathCooldown - dt);
      }
      if (bird.y + BIRD_HIT_RADIUS < GROUND_Y) {
        bird.vy += cfg.gravity * dt;
        bird.y += bird.vy * dt;
        bird.angle += (1.52 - bird.angle) * Math.min(1, 9 * dt);
        if (bird.y + BIRD_HIT_RADIUS >= GROUND_Y) {
          bird.y = GROUND_Y - BIRD_HIT_RADIUS;
          bird.vy = 0;
        }
      }
      updateParticles(dt);
    }
  }

  function drawSky() {
    const grad = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    if (isNight) {
      grad.addColorStop(0, '#0a1633');
      grad.addColorStop(0.55, '#192a56');
      grad.addColorStop(1, '#2b4370');
    } else {
      grad.addColorStop(0, '#4fc3f7');
      grad.addColorStop(0.62, '#9ce2ff');
      grad.addColorStop(1, '#e1f7ff');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, WIDTH, GROUND_Y);

    if (isNight) {
      // Twinkling stars
      for (const s of stars) {
        const twinkle = 0.45 + 0.55 * Math.sin(animTime * 2.5 + s.phase);
        ctx.fillStyle = `rgba(255, 248, 210, ${twinkle.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx.fill();
      }
      // Crescent moon
      const mx = 326;
      const my = 78;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 243, 191, 0.14)';
      ctx.beginPath();
      ctx.arc(mx, my, 42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff3bf';
      ctx.beginPath();
      ctx.arc(mx, my, 25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#122248';
      ctx.beginPath();
      ctx.arc(mx + 10, my - 6, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      // Soft sun glow
      const sx = 326;
      const sy = 80;
      const sunGlow = ctx.createRadialGradient(sx, sy, 8, sx, sy, 68);
      sunGlow.addColorStop(0, 'rgba(255, 244, 179, 0.95)');
      sunGlow.addColorStop(0.4, 'rgba(255, 232, 133, 0.42)');
      sunGlow.addColorStop(1, 'rgba(255, 232, 133, 0)');
      ctx.fillStyle = sunGlow;
      ctx.beginPath();
      ctx.arc(sx, sy, 68, 0, Math.PI * 2);
      ctx.fill();

      // Clouds
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      for (const c of clouds) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
        ctx.arc(c.x - c.r * 0.8, c.y + c.r * 0.22, c.r * 0.72, 0, Math.PI * 2);
        ctx.arc(c.x + c.r * 0.82, c.y + c.r * 0.25, c.r * 0.68, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawCityAndBushes() {
    // Far skyline (0.2x speed)
    const farOffset = (scrollDistance * 0.2) % 240;
    ctx.fillStyle = isNight ? '#1b2c4e' : '#a8e0e8';
    for (let x = -farOffset - 240; x < WIDTH + 240; x += 240) {
      const blocks = [
        [0, 56, 36],
        [38, 84, 32],
        [72, 48, 28],
        [102, 98, 38],
        [144, 62, 30],
        [176, 78, 36],
        [214, 42, 26],
      ];
      for (const [bx, bh, bw] of blocks) {
        ctx.fillRect(x + bx, GROUND_Y - bh - 12, bw, bh + 12);
      }
    }

    // Subtle skyline windows at night
    if (isNight) {
      ctx.fillStyle = 'rgba(255, 224, 130, 0.28)';
      for (let x = -farOffset - 240; x < WIDTH + 240; x += 240) {
        ctx.fillRect(x + 46, GROUND_Y - 78, 5, 6);
        ctx.fillRect(x + 56, GROUND_Y - 62, 5, 6);
        ctx.fillRect(x + 112, GROUND_Y - 94, 5, 6);
        ctx.fillRect(x + 124, GROUND_Y - 74, 5, 6);
        ctx.fillRect(x + 186, GROUND_Y - 72, 5, 6);
      }
    }

    // Midground bushes (0.45x speed)
    const bushOffset = (scrollDistance * 0.45) % 120;
    ctx.fillStyle = isNight ? '#1e4a38' : '#74c67a';
    for (let x = -bushOffset - 120; x < WIDTH + 120; x += 120) {
      ctx.beginPath();
      ctx.arc(x + 28, GROUND_Y, 34, Math.PI, 0);
      ctx.arc(x + 70, GROUND_Y, 26, Math.PI, 0);
      ctx.arc(x + 104, GROUND_Y, 30, Math.PI, 0);
      ctx.fill();
    }
  }

  function drawPipeColumn(x, y, h, isTop) {
    if (h <= 0) return;

    const grad = ctx.createLinearGradient(x, 0, x + PIPE_WIDTH, 0);
    if (isNight) {
      grad.addColorStop(0, '#165a36');
      grad.addColorStop(0.28, '#2ea462');
      grad.addColorStop(0.56, '#1f7a48');
      grad.addColorStop(1, '#0e3d24');
    } else {
      grad.addColorStop(0, '#2b8a3e');
      grad.addColorStop(0.26, '#74d65c');
      grad.addColorStop(0.58, '#40b44f');
      grad.addColorStop(1, '#1e6b2f');
    }

    ctx.fillStyle = grad;
    ctx.fillRect(x, y, PIPE_WIDTH, h);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = isNight ? '#0a2918' : '#1b4322';
    ctx.strokeRect(x, y, PIPE_WIDTH, h);

    // Specular stripe
    ctx.fillStyle = isNight ? 'rgba(180, 255, 200, 0.14)' : 'rgba(255, 255, 255, 0.25)';
    ctx.fillRect(x + 10, y + 1, 7, Math.max(0, h - 2));

    // Pipe cap
    const capX = x - PIPE_CAP_OVERHANG;
    const capW = PIPE_WIDTH + PIPE_CAP_OVERHANG * 2;
    const capY = isTop ? y + h - PIPE_CAP_HEIGHT : y;
    const capGrad = ctx.createLinearGradient(capX, 0, capX + capW, 0);
    if (isNight) {
      capGrad.addColorStop(0, '#18633b');
      capGrad.addColorStop(0.26, '#38bd72');
      capGrad.addColorStop(0.58, '#238650');
      capGrad.addColorStop(1, '#0e3d24');
    } else {
      capGrad.addColorStop(0, '#2f9643');
      capGrad.addColorStop(0.24, '#8ce96a');
      capGrad.addColorStop(0.58, '#48c156');
      capGrad.addColorStop(1, '#1f6e30');
    }
    ctx.fillStyle = capGrad;
    ctx.fillRect(capX, capY, capW, PIPE_CAP_HEIGHT);
    ctx.strokeRect(capX, capY, capW, PIPE_CAP_HEIGHT);
    ctx.fillStyle = isNight ? 'rgba(200, 255, 218, 0.18)' : 'rgba(255, 255, 255, 0.3)';
    ctx.fillRect(capX + 10, capY + 2, 8, PIPE_CAP_HEIGHT - 4);
  }

  function drawPipes() {
    for (const pipe of pipes) {
      drawPipeColumn(pipe.x, 0, pipe.gapTop, true);
      const lowerTop = pipe.gapTop + pipe.gapHeight;
      drawPipeColumn(pipe.x, lowerTop, GROUND_Y - lowerTop, false);
    }
  }

  function drawGround() {
    // Grass top strip
    ctx.fillStyle = isNight ? '#246c43' : '#52b749';
    ctx.fillRect(0, GROUND_Y, WIDTH, 16);

    // Moving diagonal stripes on grass
    const stripePeriod = 28;
    const offset = scrollDistance % stripePeriod;
    ctx.fillStyle = isNight ? '#358e5a' : '#80df5c';
    for (let x = -offset - stripePeriod; x < WIDTH + stripePeriod; x += stripePeriod) {
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y + 16);
      ctx.lineTo(x + 12, GROUND_Y + 16);
      ctx.lineTo(x + 20, GROUND_Y);
      ctx.lineTo(x + 8, GROUND_Y);
      ctx.closePath();
      ctx.fill();
    }

    // Soil base
    const dirtGrad = ctx.createLinearGradient(0, GROUND_Y + 16, 0, HEIGHT);
    if (isNight) {
      dirtGrad.addColorStop(0, '#5a4631');
      dirtGrad.addColorStop(1, '#3b2d1f');
    } else {
      dirtGrad.addColorStop(0, '#e3cb8e');
      dirtGrad.addColorStop(1, '#c9ab67');
    }
    ctx.fillStyle = dirtGrad;
    ctx.fillRect(0, GROUND_Y + 16, WIDTH, HEIGHT - GROUND_Y - 16);

    // Top border lines
    ctx.strokeStyle = isNight ? '#0e281b' : '#2a5926';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y);
    ctx.lineTo(WIDTH, GROUND_Y);
    ctx.stroke();

    ctx.strokeStyle = isNight ? 'rgba(0,0,0,0.35)' : 'rgba(138, 102, 46, 0.4)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y + 16);
    ctx.lineTo(WIDTH, GROUND_Y + 16);
    ctx.stroke();
  }

  function drawBird() {
    ctx.save();
    ctx.translate(bird.x, bird.y);
    ctx.rotate(bird.angle);

    // Tail feathers
    ctx.fillStyle = '#f08c00';
    ctx.strokeStyle = '#3d2200';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-14, 2);
    ctx.lineTo(-24, -4);
    ctx.lineTo(-22, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Body
    const bodyGrad = ctx.createRadialGradient(-4, -5, 3, 0, 2, BIRD_VISUAL_RADIUS + 4);
    bodyGrad.addColorStop(0, '#ffe066');
    bodyGrad.addColorStop(0.65, '#fab005');
    bodyGrad.addColorStop(1, '#e67700');
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, BIRD_VISUAL_RADIUS + 2, BIRD_VISUAL_RADIUS - 1, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Belly highlight
    ctx.fillStyle = '#fff9db';
    ctx.beginPath();
    ctx.ellipse(2, 7, 10, 5.5, 0, 0, Math.PI);
    ctx.fill();

    // Wing (animated flap)
    const wingAngle = Math.sin(bird.wingPhase) * 0.52;
    ctx.save();
    ctx.translate(-3, 2);
    ctx.rotate(wingAngle);
    ctx.fillStyle = '#fff3bf';
    ctx.beginPath();
    ctx.ellipse(-4, 0, 9.5, 5.8, -0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Eye
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(8, -5.5, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Pupil
    ctx.fillStyle = '#1b1b1e';
    ctx.beginPath();
    ctx.arc(10, -5.2, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(10.8, -6.4, 0.9, 0, Math.PI * 2);
    ctx.fill();

    // Two-part beak
    ctx.fillStyle = '#ff6b2b';
    ctx.beginPath();
    ctx.moveTo(13, -1);
    ctx.lineTo(24.5, 2.5);
    ctx.lineTo(13, 5.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e8590c';
    ctx.beginPath();
    ctx.moveTo(13, 5.5);
    ctx.lineTo(22.5, 5.5);
    ctx.lineTo(13, 9.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  function drawParticles() {
    for (const p of particles) {
      const alpha = Math.max(0, 1 - p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const ft of floatingTexts) {
      const alpha = Math.max(0, 1 - ft.life / ft.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '800 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.strokeText(ft.text, ft.x, ft.y);
      ctx.fillStyle = '#ffe066';
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }
  }

  function drawRoundedRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function getMedalInfo(s) {
    if (s >= 40) return { name: '白金', fill: '#a5f3fc', stroke: '#0e7490', shine: '#ffffff' };
    if (s >= 25) return { name: '金牌', fill: '#ffd43b', stroke: '#b45309', shine: '#fff9db' };
    if (s >= 10) return { name: '银牌', fill: '#dee2e6', stroke: '#495057', shine: '#ffffff' };
    if (s >= 5) return { name: '铜牌', fill: '#e08e5a', stroke: '#7c2d12', shine: '#ffe8d6' };
    return null;
  }

  function drawHUD() {
    if (state === 'playing' || state === 'paused') {
      ctx.save();
      ctx.font = '900 46px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 7;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = isNight ? '#0a1633' : '#1f3644';
      ctx.strokeText(String(score), WIDTH / 2, 26);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(score), WIDTH / 2, 26);
      ctx.restore();
    }

    if (state === 'ready') {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = '900 34px system-ui, sans-serif';
      ctx.lineWidth = 6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = isNight ? '#0a1633' : '#1b4322';
      ctx.strokeText('像素飞鸟', WIDTH / 2, 118);
      ctx.fillStyle = '#ffe066';
      ctx.fillText('像素飞鸟', WIDTH / 2, 118);

      // Prompt pill
      const pulse = 0.88 + 0.12 * Math.sin(animTime * 4.2);
      ctx.globalAlpha = pulse;
      drawRoundedRect(WIDTH / 2 - 108, 336, 216, 46, 23);
      ctx.fillStyle = isNight ? 'rgba(10, 22, 51, 0.82)' : 'rgba(22, 48, 66, 0.8)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.stroke();

      ctx.font = '700 17px system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText('点击或按空格开始', WIDTH / 2, 359);
      ctx.restore();
    }

    if (state === 'paused') {
      ctx.save();
      ctx.fillStyle = 'rgba(10, 20, 35, 0.42)';
      ctx.fillRect(0, 0, WIDTH, HEIGHT);

      drawRoundedRect(WIDTH / 2 - 104, HEIGHT / 2 - 48, 208, 96, 18);
      ctx.fillStyle = isNight ? '#1b2848' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = isNight ? '#4c6ef5' : '#2b8a3e';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = isNight ? '#f1f5ff' : '#163042';
      ctx.font = '800 24px system-ui, sans-serif';
      ctx.fillText('已暂停', WIDTH / 2, HEIGHT / 2 - 8);
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillStyle = isNight ? '#b4c5e4' : '#4a6578';
      ctx.fillText('按 P / Esc 或点击继续', WIDTH / 2, HEIGHT / 2 + 24);
      ctx.restore();
    }

    if (state === 'gameover') {
      ctx.save();
      ctx.fillStyle = 'rgba(10, 20, 35, 0.34)';
      ctx.fillRect(0, 0, WIDTH, HEIGHT);

      ctx.textAlign = 'center';
      ctx.font = '900 36px system-ui, sans-serif';
      ctx.lineWidth = 6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#3b1506';
      ctx.strokeText('游戏结束', WIDTH / 2, 134);
      ctx.fillStyle = '#ff922b';
      ctx.fillText('游戏结束', WIDTH / 2, 134);

      // Scoreboard card
      const cardX = WIDTH / 2 - 134;
      const cardY = 166;
      const cardW = 268;
      const cardH = 148;
      drawRoundedRect(cardX, cardY, cardW, cardH, 16);
      ctx.fillStyle = isNight ? '#1b2848' : '#f8f0d8';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = isNight ? '#5c7cfa' : '#5f4628';
      ctx.stroke();

      // Medal area
      const medal = getMedalInfo(score);
      ctx.textAlign = 'center';
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.fillStyle = isNight ? '#a8badc' : '#80643b';
      ctx.fillText('奖牌', cardX + 62, cardY + 34);

      const mx = cardX + 62;
      const my = cardY + 86;
      if (medal) {
        ctx.fillStyle = medal.fill;
        ctx.strokeStyle = medal.stroke;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(mx, my, 26, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = medal.shine;
        ctx.beginPath();
        ctx.arc(mx - 8, my - 9, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '800 13px system-ui, sans-serif';
        ctx.fillStyle = isNight ? '#f1f5ff' : '#3d2c18';
        ctx.fillText(medal.name, mx, my + 42);
      } else {
        ctx.fillStyle = isNight ? 'rgba(255,255,255,0.08)' : 'rgba(95,70,40,0.12)';
        ctx.strokeStyle = isNight ? 'rgba(255,255,255,0.2)' : 'rgba(95,70,40,0.28)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mx, my, 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.font = '600 12px system-ui, sans-serif';
        ctx.fillStyle = isNight ? '#9db0d4' : '#7a5f38';
        ctx.fillText('差一点', mx, my + 42);
      }

      // Score & best stats
      ctx.textAlign = 'right';
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.fillStyle = isNight ? '#a8badc' : '#80643b';
      ctx.fillText('得分', cardX + cardW - 28, cardY + 34);
      ctx.font = '900 28px system-ui, sans-serif';
      ctx.fillStyle = isNight ? '#ffffff' : '#2b2013';
      ctx.fillText(String(score), cardX + cardW - 28, cardY + 64);

      ctx.font = '700 13px system-ui, sans-serif';
      ctx.fillStyle = isNight ? '#a8badc' : '#80643b';
      ctx.fillText(`最高 (${getConfig().label})`, cardX + cardW - 28, cardY + 94);
      ctx.font = '900 28px system-ui, sans-serif';
      ctx.fillStyle = isNight ? '#ffe066' : '#2b8a3e';
      ctx.fillText(String(getBest()), cardX + cardW - 28, cardY + 124);

      if (isNewBest) {
        drawRoundedRect(cardX + cardW - 144, cardY + 78, 54, 20, 6);
        ctx.fillStyle = '#f03e3e';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 11px system-ui, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText('新纪录!', cardX + cardW - 117, cardY + 88);
      }

      // Restart button prompt
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      const readyToRetry = deathCooldown <= 0;
      drawRoundedRect(WIDTH / 2 - 108, 344, 216, 46, 23);
      ctx.fillStyle = readyToRetry ? '#2f9e44' : 'rgba(47, 158, 68, 0.55)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.stroke();

      ctx.font = '700 17px system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(readyToRetry ? '点击或按空格再来' : '稍候重开…', WIDTH / 2, 367);
      ctx.restore();
    }
  }

  function render() {
    ctx.save();
    if (shakeTime > 0) {
      const intensity = (shakeTime / shakeDuration) * shakeMagnitude;
      const dx = (Math.random() - 0.5) * 2 * intensity;
      const dy = (Math.random() - 0.5) * 2 * intensity;
      ctx.translate(dx, dy);
    }

    drawSky();
    drawCityAndBushes();
    drawPipes();
    drawGround();
    drawBird();
    drawParticles();
    drawHUD();

    if (flashAlpha > 0) {
      ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    ctx.restore();
  }

  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.05);
    lastTime = now;
    update(dt);
    render();
    window.requestAnimationFrame(loop);
  }

  // Input listeners
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    if (state === 'paused') {
      togglePause();
      return;
    }
    performFlap();
  });

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      if (state === 'paused') {
        togglePause();
      } else {
        performFlap();
      }
      return;
    }
    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (state === 'playing' || state === 'paused') {
        e.preventDefault();
        togglePause();
      }
      return;
    }
    if (e.code === 'KeyR') {
      if (state === 'gameover' || state === 'paused') {
        e.preventDefault();
        resetWorld('ready');
      }
      return;
    }
    if (e.code === 'KeyM') {
      e.preventDefault();
      SoundFX.toggleMute();
      syncUI();
    }
  });

  for (const btn of difficultyButtons) {
    btn.addEventListener('click', (e) => {
      const nextDiff = btn.dataset.difficulty;
      e.currentTarget.blur();
      if (DIFFICULTIES[nextDiff] && nextDiff !== difficultyKey) {
        difficultyKey = nextDiff;
        safeStorageSet(STORAGE_DIFF_KEY, difficultyKey);
        resetWorld('ready');
      }
    });
  }

  themeBtn.addEventListener('click', (e) => {
    e.currentTarget.blur();
    isNight = !isNight;
    safeStorageSet(STORAGE_THEME_KEY, isNight ? 'night' : 'day');
    syncUI();
    render();
  });

  soundBtn.addEventListener('click', (e) => {
    e.currentTarget.blur();
    SoundFX.toggleMute();
    syncUI();
  });

  pauseBtn.addEventListener('click', (e) => {
    e.currentTarget.blur();
    togglePause();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state === 'playing') {
      state = 'paused';
      syncUI();
    }
  });

  syncUI();
  render();
  window.requestAnimationFrame((now) => {
    lastTime = now;
    loop(now);
  });
})();
