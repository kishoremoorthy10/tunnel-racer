(() => {
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  // Offscreen canvas for dynamic tunnel lighting / limited visibility
  const lightCanvas = document.createElement("canvas");
  const lightCtx = lightCanvas.getContext("2d");

  const LOGICAL_WIDTH = 800;
  const LOGICAL_HEIGHT = 600;

  const TIME_LIMIT = 60; // seconds

  let lastTime = 0;
  let scrollOffset = 0;
  let gameOver = false;
  let levelCompleted = false;
  let gameOverReason = "";
  let currentLevel = "tutorial"; // "tutorial" | "main"
  let timeRemaining = TIME_LIMIT;
  let score = 0;
  let distance = 0;
  let avoidedCount = 0;

  const MIN_SPEED = 100;
  const CRUISE_SPEED = 240;
  const MAX_SPEED = 600;
  const BASE_ACCEL = 320;
  const BRAKE_DECEL = 480;
  const COAST_DRAG = 110;

  // Input state
  const keys = {
    left: false,
    right: false,
    up: false,
    down: false,
  };

  // Obstacles inside the tunnel
  const obstacles = [];
  let nextObstacleDist = 220;

  // Player racing car state
  const car = {
    x: LOGICAL_WIDTH / 2,
    y: LOGICAL_HEIGHT - 110,
    width: 30,
    height: 52,
    speed: 260, // forward tunnel speed (px/s)
    vx: 0,      // lateral steering velocity (px/s)
    steerAccel: 1400,
    maxSteerSpeed: 340,
    steerDamping: 8,
    tilt: 0,
    spinOutTimer: 0,
  };

  // Background particles for depth
  const bgParticles = Array.from({ length: 45 }, () => ({
    x: Math.random() * LOGICAL_WIDTH,
    y: Math.random() * LOGICAL_HEIGHT,
    radius: 1 + Math.random() * 1.8,
    speedFactor: 0.25 + Math.random() * 0.45,
    alpha: 0.2 + Math.random() * 0.5,
  }));

  /**
   * Resize the canvas backing store for crisp HiDPI rendering while keeping
   * a fixed logical coordinate space (800x600).
   */
  function initCanvas() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = LOGICAL_WIDTH * dpr;
    canvas.height = LOGICAL_HEIGHT * dpr;
    canvas.style.width = `${LOGICAL_WIDTH}px`;
    canvas.style.height = `${LOGICAL_HEIGHT}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    lightCanvas.width = LOGICAL_WIDTH * dpr;
    lightCanvas.height = LOGICAL_HEIGHT * dpr;
    lightCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function handleKeyChange(e, isDown) {
    if (isDown && gameOver && (e.code === "Space" || e.code === "Enter")) {
      if (levelCompleted) {
        if (currentLevel === "tutorial") currentLevel = "main";
        else if (currentLevel === "main") currentLevel = "challenge";
      }
      resetGame();
      return;
    }

    if (isDown && e.code === "KeyM") {
      currentLevel = "main";
      resetGame();
      return;
    }

    if (isDown && e.code === "KeyT") {
      currentLevel = "tutorial";
      resetGame();
      return;
    }

    if (isDown && e.code === "KeyR") {
      resetGame();
      return;
    }

    if (isDown && e.code === "KeyC") {
      currentLevel = "challenge";
      resetGame();
      return;
    }

    switch (e.code) {
      case "ArrowLeft":
      case "KeyA":
        keys.left = isDown;
        break;
      case "ArrowRight":
      case "KeyD":
        keys.right = isDown;
        break;
      case "ArrowUp":
      case "KeyW":
        keys.up = isDown;
        break;
      case "ArrowDown":
      case "KeyS":
        keys.down = isDown;
        break;
    }
  }

  window.addEventListener("keydown", (e) => handleKeyChange(e, true));
  window.addEventListener("keyup", (e) => handleKeyChange(e, false));

  /**
   * Compute the tunnel center X and half-width at a given world Y coordinate
   * to create a smooth, winding tunnel path.
   */
  function getTunnelBounds(worldY) {
    if (currentLevel === "tutorial") {
      // Simple, wide tunnel layout with gentle curves for the tutorial
      const centerX = LOGICAL_WIDTH / 2 + Math.sin(worldY * 0.0018) * 35;
      const halfWidth = 220;
      return {
        left: centerX - halfWidth,
        right: centerX + halfWidth,
        centerX,
        halfWidth,
      };
    }

    if (currentLevel === "challenge") {
      // Challenging narrow tunnel with sharp S-curves
      const centerX =
        LOGICAL_WIDTH / 2 +
        Math.sin(worldY * 0.0048) * 115 +
        Math.cos(worldY * 0.0024) * 55;
      const halfWidth = 148 + Math.sin(worldY * 0.003) * 18;
      return {
        left: centerX - halfWidth,
        right: centerX + halfWidth,
        centerX,
        halfWidth,
      };
    }

    const centerX =
      LOGICAL_WIDTH / 2 +
      Math.sin(worldY * 0.0035) * 95 +
      Math.cos(worldY * 0.0015) * 45;
    const halfWidth = 175 + Math.sin(worldY * 0.0022) * 20;
    return {
      left: centerX - halfWidth,
      right: centerX + halfWidth,
      centerX,
      halfWidth,
    };
  }

  function getTargetDistance() {
    if (currentLevel === "tutorial") return 300;
    if (currentLevel === "main") return 800;
    return 1200;
  }

  function getProgress() {
    return Math.min(1, distance / getTargetDistance());
  }

  function resetGame() {
    gameOver = false;
    levelCompleted = false;
    gameOverReason = "";
    timeRemaining = TIME_LIMIT;
    scrollOffset = 0;
    score = 0;
    distance = 0;
    avoidedCount = 0;
    obstacles.length = 0;
    nextObstacleDist = 220;
    car.x = LOGICAL_WIDTH / 2;
    car.speed = 260;
    car.vx = 0;
    car.tilt = 0;
    car.spinOutTimer = 0;
  }

  /**
   * Check AABB collision between the player's car and all active obstacles.
   */
  function checkCollisions() {
    const carHalfW = car.width / 2 - 4;
    const carHalfH = car.height / 2 - 4;

    for (const obs of obstacles) {
      const obsHalfW = obs.width / 2 - 2;
      const obsHalfH = obs.height / 2 - 2;

      const overlapX = Math.abs(car.x - obs.x) < carHalfW + obsHalfW;
      const overlapY = Math.abs(car.y - obs.y) < carHalfH + obsHalfH;

      if (overlapX && overlapY) {
        if (obs.type === "oil") {
          // Oil slick causes a temporary steering wobble instead of an instant crash
          if (!obs.triggered) {
            obs.triggered = true;
            car.spinOutTimer = 0.85;
          }
          continue;
        }
        gameOver = true;
        gameOverReason = "CRASHED!";
        car.speed = 0;
        car.vx = 0;
        break;
      }
    }
  }

  /**
   * Update game state.
   * @param {number} dt - Elapsed time in seconds since the last frame.
   */
  function update(dt) {
    if (gameOver) return;

    // Countdown timer
    timeRemaining = Math.max(0, timeRemaining - dt);
    if (timeRemaining <= 0) {
      gameOver = true;
      gameOverReason = "TIME'S UP!";
      car.speed = 0;
      car.vx = 0;
      return;
    }
    const progress = getProgress();
    const effectiveCruise = CRUISE_SPEED + progress * 110;
    const effectiveMax = MAX_SPEED + progress * 140;

    // Gradual acceleration & braking
    if (keys.up) {
      // Taper acceleration as speed approaches effectiveMax for a natural curve
      const speedRatio = (car.speed - MIN_SPEED) / (effectiveMax - MIN_SPEED);
      const effectiveAccel = BASE_ACCEL * (1 - 0.55 * speedRatio);
      car.speed += effectiveAccel * dt;
    } else if (keys.down) {
      car.speed -= BRAKE_DECEL * dt;
    } else {
      // Gentle coasting drag toward effectiveCruise
      if (car.speed > effectiveCruise) {
        car.speed = Math.max(effectiveCruise, car.speed - COAST_DRAG * dt);
      } else if (car.speed < effectiveCruise) {
        car.speed = Math.min(effectiveCruise, car.speed + COAST_DRAG * 0.6 * dt);
      }
    }
    car.speed = Math.max(MIN_SPEED, Math.min(effectiveMax, car.speed));

    scrollOffset += car.speed * dt;
    const distDelta = car.speed * dt * 0.05;
    distance += distDelta;
    score += distDelta;

    // Check level completion condition
    if (distance >= getTargetDistance()) {
      gameOver = true;
      levelCompleted = true;
      gameOverReason =
        currentLevel === "tutorial" ? "TUTORIAL COMPLETE!" : "CHALLENGE COMPLETE!";
      car.speed = 0;
      car.vx = 0;
      return;
    }

    // Spawn and scroll tunnel obstacles (frequency increases with progress)
    const freqScale = 1 - 0.38 * progress;
    nextObstacleDist -= car.speed * dt;
    if (nextObstacleDist <= 0) {
      if (currentLevel === "challenge") {
        spawnChallengePattern();
        nextObstacleDist = (230 + Math.random() * 140) * freqScale;
      } else {
        spawnObstacle();
        const baseDist =
          currentLevel === "tutorial"
            ? 260 + Math.random() * 140
            : 170 + Math.random() * 190;
        nextObstacleDist = baseDist * freqScale;
      }
    }
      } else if (obs.type === "oil") {
        // Glossy dark oil slick puddle
        ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
        ctx.strokeStyle = "rgba(168, 85, 247, 0.55)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, obs.width / 2, obs.height / 2, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (obs.type === "laser") {
        // Glowing red/magenta energy barrier
        ctx.shadowColor = "#f43f5e";
        ctx.shadowBlur = 12;
        ctx.fillStyle = "#f43f5e";
        ctx.beginPath();
        ctx.roundRect(-obs.width / 2, -obs.height / 2, obs.width, obs.height, 4);
        ctx.fill();

        ctx.fillStyle = "#ffe4e6";
        ctx.fillRect(-obs.width / 2 + 4, -2, obs.width - 8, 4);
      } else {
        spawnObstacle();
        nextObstacleDist =
          currentLevel === "tutorial"
            ? 260 + Math.random() * 140
            : 170 + Math.random() * 190;
      }
    }

    for (let i = obstacles.length - 1; i >= 0; i--) {
      const obs = obstacles[i];
      obs.y += car.speed * dt;

      // Award avoidance bonus once obstacle passes safely behind the car
      if (!obs.avoided && obs.y - obs.height / 2 > car.y + car.height / 2) {
        obs.avoided = true;
        avoidedCount += 1;
        score += 25;
      }

      // Horizontal obstacle movement within tunnel bounds
      if (obs.vx !== 0) {
        obs.x += obs.vx * dt;
        const obsBounds = getTunnelBounds(obs.y - scrollOffset);
        const halfW = obs.width / 2 + 10;
        if (obs.x < obsBounds.left + halfW) {
          obs.x = obsBounds.left + halfW;
          obs.vx = Math.abs(obs.vx);
        } else if (obs.x > obsBounds.right - halfW) {
          obs.x = obsBounds.right - halfW;
          obs.vx = -Math.abs(obs.vx);
        }
      }

      if (obs.y - obs.height / 2 > LOGICAL_HEIGHT + 40) {
        obstacles.splice(i, 1);
      }
    }

    for (const p of bgParticles) {
      p.y += car.speed * p.speedFactor * dt;
      if (p.y > LOGICAL_HEIGHT) {
        p.y -= LOGICAL_HEIGHT;
        p.x = Math.random() * LOGICAL_WIDTH;
      }
    }

    // Left-right steering with smooth lateral velocity
    const steerInput = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    if (car.spinOutTimer > 0) {
      car.spinOutTimer = Math.max(0, car.spinOutTimer - dt);
      // Unpredictable steering wobble during oil slick spin-out
      car.vx += Math.sin(performance.now() * 0.025) * 900 * dt;
    } else if (steerInput !== 0) {
      car.vx += steerInput * car.steerAccel * dt;
      car.vx = Math.max(-car.maxSteerSpeed, Math.min(car.maxSteerSpeed, car.vx));
    } else {
      car.vx -= car.vx * Math.min(1, car.steerDamping * dt);
      if (Math.abs(car.vx) < 1) car.vx = 0;
    }

    car.x += car.vx * dt;

    // Smooth steering tilt
    const targetTilt = (car.vx / car.maxSteerSpeed) * 0.2;
    car.tilt += (targetTilt - car.tilt) * Math.min(1, dt * 12);

    // Clamp car within tunnel horizontal bounds
    const halfW = car.width / 2;
    const bounds = getTunnelBounds(car.y - scrollOffset);
    if (car.x < bounds.left + halfW + 4) {
      car.x = bounds.left + halfW + 4;
      car.vx = Math.max(0, car.vx);
    } else if (car.x > bounds.right - halfW - 4) {
      car.x = bounds.right - halfW - 4;
      car.vx = Math.min(0, car.vx);
    }

    checkCollisions();
  }

  /**
   * Draw distant background elements (gradient, particles, and subtle grid).
   */
  function drawBackground() {
    const bgGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
    bgGrad.addColorStop(0, "#05070e");
    bgGrad.addColorStop(1, "#0b1020");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // Parallax background particles
    for (const p of bgParticles) {
      ctx.fillStyle = `rgba(148, 163, 184, ${p.alpha})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Draw the tunnel road path, shoulders, and center lane markings.
   */
  function drawRoadPath() {
    const step = 12;
    const leftPoints = [];
    const rightPoints = [];
    const centerPoints = [];

    for (let y = -step; y <= LOGICAL_HEIGHT + step; y += step) {
      const worldY = y - scrollOffset;
      const bounds = getTunnelBounds(worldY);
      leftPoints.push({ x: bounds.left, y });
      rightPoints.push({ x: bounds.right, y });
      centerPoints.push({ x: bounds.centerX, y });
    }

    // Road surface polygon
    ctx.beginPath();
    ctx.moveTo(leftPoints[0].x, leftPoints[0].y);
    for (let i = 1; i < leftPoints.length; i++) {
      ctx.lineTo(leftPoints[i].x, leftPoints[i].y);
    }
    for (let i = rightPoints.length - 1; i >= 0; i--) {
      ctx.lineTo(rightPoints[i].x, rightPoints[i].y);
    }
    ctx.closePath();

    const roadGrad = ctx.createLinearGradient(0, 0, LOGICAL_WIDTH, 0);
    roadGrad.addColorStop(0, "#111827");
    roadGrad.addColorStop(0.5, "#1e293b");
    roadGrad.addColorStop(1, "#111827");
    ctx.fillStyle = roadGrad;
    ctx.fill();

    // Dashed center lane line
    ctx.save();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
    ctx.lineWidth = 3;
    ctx.setLineDash([24, 24]);
    ctx.lineDashOffset = -scrollOffset;
    ctx.beginPath();
    ctx.moveTo(centerPoints[0].x, centerPoints[0].y);
    for (let i = 1; i < centerPoints.length; i++) {
      ctx.lineTo(centerPoints[i].x, centerPoints[i].y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw the left and right tunnel walls with glowing neon edges.
   */
  function drawTunnelWalls() {
    const step = 12;
    const leftEdge = [];
    const rightEdge = [];

    for (let y = -step; y <= LOGICAL_HEIGHT + step; y += step) {
      const worldY = y - scrollOffset;
      const bounds = getTunnelBounds(worldY);
      leftEdge.push({ x: bounds.left, y });
      rightEdge.push({ x: bounds.right, y });
    }

    // Left wall fill
    ctx.beginPath();
    ctx.moveTo(0, -step);
    for (const pt of leftEdge) {
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.lineTo(0, LOGICAL_HEIGHT + step);
    ctx.closePath();
    ctx.fillStyle = "#090d16";
    ctx.fill();

    // Right wall fill
    ctx.beginPath();
    ctx.moveTo(LOGICAL_WIDTH, -step);
    for (const pt of rightEdge) {
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT + step);
    ctx.closePath();
    ctx.fillStyle = "#090d16";
    ctx.fill();

    // Glowing neon wall edges
    ctx.save();
    ctx.strokeStyle = "#00e5ff";
    ctx.lineWidth = 3;
    ctx.shadowColor = "#00e5ff";
    ctx.shadowBlur = 12;

    ctx.beginPath();
    ctx.moveTo(leftEdge[0].x, leftEdge[0].y);
    for (let i = 1; i < leftEdge.length; i++) {
      ctx.lineTo(leftEdge[i].x, leftEdge[i].y);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(rightEdge[0].x, rightEdge[0].y);
    for (let i = 1; i < rightEdge.length; i++) {
      ctx.lineTo(rightEdge[i].x, rightEdge[i].y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Spawn a road obstacle (barrier, block, or traffic cone) within the tunnel bounds.
   */
  function spawnObstacle() {
    const spawnY = -40;
    const bounds = getTunnelBounds(spawnY - scrollOffset);
    const types = currentLevel === "tutorial" ? ["cone", "block"] : ["barrier", "block", "cone"];
    const type = types[Math.floor(Math.random() * types.length)];

    let width, height;
    if (type === "barrier") {
      width = 56 + Math.random() * 26;
      height = 18;
    } else if (type === "block") {
      width = 30 + Math.random() * 14;
      height = 30 + Math.random() * 14;
    } else {
      // Traffic cone
      width = 20;
      height = 20;
    }

    const margin = width / 2 + 14;
    const minX = bounds.left + margin;
    const maxX = bounds.right - margin;
    if (maxX <= minX) return;

    // Tutorial keeps obstacles stationary; main level gives ~40% lateral movement
    const isMoving = currentLevel !== "tutorial" && Math.random() < 0.4;
    const vx = isMoving ? (Math.random() < 0.5 ? -1 : 1) * (45 + Math.random() * 55) : 0;

    obstacles.push({
      type,
      x: minX + Math.random() * (maxX - minX),
      y: spawnY,
      width,
      height,
      vx,
    });
  }

  /**
   * Spawn structured multi-obstacle patterns for the Challenging Tunnel.
   */
  function spawnChallengePattern() {
    const baseY = -40;
    const pattern = Math.floor(Math.random() * 6);

    if (pattern === 0) {
      // Slalom cones: 3 diagonal cones across the road
      const dir = Math.random() < 0.5 ? 1 : -1;
      for (let i = 0; i < 3; i++) {
        const y = baseY - i * 55;
        const b = getTunnelBounds(y - scrollOffset);
        const x = b.centerX + dir * (i - 1) * (b.halfWidth * 0.48);
        obstacles.push({ type: "cone", x, y, width: 20, height: 20, vx: 0 });
      }
    } else if (pattern === 1) {
      // Chicane gate: two blocks on opposite sides leaving a narrow center gap
      const b = getTunnelBounds(baseY - scrollOffset);
      const blockW = 42;
      obstacles.push({
        type: "block",
        x: b.left + blockW / 2 + 16,
        y: baseY,
        width: blockW,
        height: 32,
        vx: 0,
      });
      obstacles.push({
        type: "block",
        x: b.right - blockW / 2 - 16,
        y: baseY,
        width: blockW,
        height: 32,
        vx: 0,
      });
    } else if (pattern === 2) {
      // Fast sweeping barrier
      const b = getTunnelBounds(baseY - scrollOffset);
      const dir = Math.random() < 0.5 ? 1 : -1;
      obstacles.push({
        type: "barrier",
        x: b.centerX,
        y: baseY,
        width: 68,
        height: 18,
        vx: dir * (95 + Math.random() * 45),
      });
    } else if (pattern === 3) {
      // Staggered twin blockade
      const b1 = getTunnelBounds(baseY - scrollOffset);
      const b2 = getTunnelBounds(baseY - 75 - scrollOffset);
      const dir = Math.random() < 0.5 ? 1 : -1;
      obstacles.push({
        type: "block",
        x: b1.centerX + dir * 48,
        y: baseY,
        width: 38,
        height: 34,
        vx: 0,
      });
      obstacles.push({
        type: "barrier",
        x: b2.centerX - dir * 45,
        y: baseY - 75,
        width: 58,
        height: 18,
        vx: 0,
      });
    } else if (pattern === 4) {
      // Oil slick followed by a laser gate
      const b1 = getTunnelBounds(baseY - scrollOffset);
      const b2 = getTunnelBounds(baseY - 90 - scrollOffset);
      obstacles.push({
        type: "oil",
        x: b1.centerX + (Math.random() - 0.5) * 90,
        y: baseY,
        width: 52,
        height: 34,
        vx: 0,
      });
      obstacles.push({
        type: "laser",
        x: b2.centerX,
        y: baseY - 90,
        width: 76,
        height: 12,
        vx: (Math.random() < 0.5 ? -1 : 1) * 75,
      });
    } else {
      // Double cross-sweepers: two hazards moving in opposite directions
      const b1 = getTunnelBounds(baseY - scrollOffset);
      const b2 = getTunnelBounds(baseY - 65 - scrollOffset);
      obstacles.push({
        type: "laser",
        x: b1.centerX - 40,
        y: baseY,
        width: 64,
        height: 12,
        vx: 85,
      });
      obstacles.push({
        type: "barrier",
        x: b2.centerX + 40,
        y: baseY - 65,
        width: 54,
        height: 18,
        vx: -85,
      });
    }
  }

  /**
   * Compute how strongly a point (x, y) is illuminated by the car's halo or headlight cone.
   * Returns a value in [0, 1].
   */
  function getIllumination(x, y) {
    // 1. Ambient halo around the car
    const dx = x - car.x;
    const dy = y - car.y;
    const dist = Math.hypot(dx, dy);
    const haloRadius = 115;
    let haloAlpha = 0;
    if (dist < haloRadius) {
      haloAlpha = Math.max(0, 1 - dist / haloRadius);
    }

    // 2. Forward headlight cone (transformed into car's local space)
    const cos = Math.cos(-car.tilt);
    const sin = Math.sin(-car.tilt);
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    const beamStart = -car.height / 2 + 4;
    const beamLength = 340 + (car.speed / MAX_SPEED) * 80;
    let coneAlpha = 0;

    if (ly <= beamStart && ly >= -beamLength) {
      const t = (beamStart - ly) / (beamLength - Math.abs(beamStart));
      const halfWidthAtY = 12 + t * (125 - 12);
      if (Math.abs(lx) <= halfWidthAtY) {
        const edgeFade = 1 - Math.pow(Math.abs(lx) / halfWidthAtY, 2);
        const distFade = 1 - t * 0.85;
        coneAlpha = Math.max(0, edgeFade * distFade);
      }
    }

    return Math.min(1, Math.max(haloAlpha, coneAlpha));
  }

  /**
   * Draw road obstacles (barriers, blocks, and traffic cones) only when illuminated.
   */
  function drawObstacles() {
    for (const obs of obstacles) {
      const visibility = getIllumination(obs.x, obs.y);
      if (visibility <= 0.02) continue;

      ctx.save();
      ctx.globalAlpha = visibility;
      ctx.translate(obs.x, obs.y);

      if (obs.type === "barrier") {
        // Wide striped road barrier
        ctx.fillStyle = "#f97316";
        ctx.strokeStyle = "#fde047";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(-obs.width / 2, -obs.height / 2, obs.width, obs.height, 4);
        ctx.fill();
        ctx.stroke();

        // Diagonal/center hazard stripe
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(-obs.width / 2 + 6, -3, obs.width - 12, 6);
      } else if (obs.type === "block") {
        // Concrete/metal road block
        ctx.fillStyle = "#475569";
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(-obs.width / 2, -obs.height / 2, obs.width, obs.height, 3);
        ctx.fill();
        ctx.stroke();

        // Inner bevel highlight
        ctx.strokeStyle = "rgba(248, 250, 252, 0.25)";
        ctx.lineWidth = 1;
        ctx.strokeRect(-obs.width / 2 + 4, -obs.height / 2 + 4, obs.width - 8, obs.height - 8);
      } else if (obs.type === "oil") {
        // Glossy dark oil slick puddle
        ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
        ctx.strokeStyle = "rgba(168, 85, 247, 0.55)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, obs.width / 2, obs.height / 2, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (obs.type === "laser") {
        // Glowing red/magenta energy barrier
        ctx.shadowColor = "#f43f5e";
        ctx.shadowBlur = 12;
        ctx.fillStyle = "#f43f5e";
        ctx.beginPath();
        ctx.roundRect(-obs.width / 2, -obs.height / 2, obs.width, obs.height, 4);
        ctx.fill();

        ctx.fillStyle = "#ffe4e6";
        ctx.fillRect(-obs.width / 2 + 4, -2, obs.width - 8, 4);
      } else {
        // Traffic cone (top-down orange cone with white reflective ring)
        const r = obs.width / 2;
        ctx.fillStyle = "#ea580c";
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#f8fafc";
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#f97316";
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  /**
   * Draw the player's racing car sprite.
   */
  function drawCar() {
    ctx.save();
    ctx.translate(car.x, car.y);
    ctx.rotate(car.tilt);

    const w = car.width;
    const h = car.height;

    // Exhaust glow
    ctx.fillStyle = "rgba(0, 229, 255, 0.45)";
    ctx.beginPath();
    ctx.ellipse(0, h / 2 + 5, 6, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    // Wheels
    ctx.fillStyle = "#0f172a";
    const wheelW = 5;
    const wheelH = 12;
    ctx.fillRect(-w / 2 - 2, -h / 2 + 8, wheelW, wheelH);
    ctx.fillRect(w / 2 - 3, -h / 2 + 8, wheelW, wheelH);
    ctx.fillRect(-w / 2 - 2, h / 2 - 20, wheelW, wheelH);
    ctx.fillRect(w / 2 - 3, h / 2 - 20, wheelW, wheelH);

    // Main car body
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.moveTo(0, -h / 2);
    ctx.quadraticCurveTo(w / 2, -h / 2 + 8, w / 2, -h / 4);
    ctx.lineTo(w / 2 - 2, h / 2 - 4);
    ctx.lineTo(-w / 2 + 2, h / 2 - 4);
    ctx.lineTo(-w / 2, -h / 4);
    ctx.quadraticCurveTo(-w / 2, -h / 2 + 8, 0, -h / 2);
    ctx.closePath();
    ctx.fill();

    // Center racing stripe
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(-2, -h / 2 + 4, 4, h - 10);

    // Cockpit / windshield
    ctx.fillStyle = "#0ea5e9";
    ctx.beginPath();
    ctx.roundRect(-w / 4, -h / 6, w / 2, h / 3, 4);
    ctx.fill();

    // Rear spoiler
    ctx.fillStyle = "#991b1b";
    ctx.fillRect(-w / 2 - 1, h / 2 - 7, w + 2, 5);

    ctx.restore();
  }

  /**
   * Render dynamic tunnel lighting to simulate limited visibility.
   */
  function drawLighting() {
    // 1. Fill offscreen lighting layer with deep tunnel darkness
    lightCtx.globalCompositeOperation = "source-over";
    lightCtx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    lightCtx.fillStyle = "rgba(3, 6, 14, 0.86)";
    lightCtx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // 2. Carve out visibility cones and ambient glow
    lightCtx.globalCompositeOperation = "destination-out";

    // Soft ambient halo around the car
    const haloGrad = lightCtx.createRadialGradient(
      car.x,
      car.y,
      10,
      car.x,
      car.y,
      115
    );
    haloGrad.addColorStop(0, "rgba(0, 0, 0, 1)");
    haloGrad.addColorStop(0.55, "rgba(0, 0, 0, 0.55)");
    haloGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    lightCtx.fillStyle = haloGrad;
    lightCtx.beginPath();
    lightCtx.arc(car.x, car.y, 115, 0, Math.PI * 2);
    lightCtx.fill();

    // Forward headlight cone aligned with car position and steering tilt
    lightCtx.save();
    lightCtx.translate(car.x, car.y);
    lightCtx.rotate(car.tilt);

    const beamLength = 340 + (car.speed / MAX_SPEED) * 80;
    const beamGrad = lightCtx.createLinearGradient(0, -car.height / 2, 0, -beamLength);
    beamGrad.addColorStop(0, "rgba(0, 0, 0, 0.98)");
    beamGrad.addColorStop(0.55, "rgba(0, 0, 0, 0.72)");
    beamGrad.addColorStop(1, "rgba(0, 0, 0, 0)");

    lightCtx.fillStyle = beamGrad;
    lightCtx.beginPath();
    lightCtx.moveTo(-12, -car.height / 2 + 4);
    lightCtx.lineTo(12, -car.height / 2 + 4);
    lightCtx.lineTo(125, -beamLength);
    lightCtx.lineTo(-125, -beamLength);
    lightCtx.closePath();
    lightCtx.fill();
    lightCtx.restore();

    // 3. Composite darkness mask onto the main canvas
    ctx.drawImage(lightCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    // 4. Subtle additive headlight tint on the road ahead
    ctx.save();
    ctx.translate(car.x, car.y);
    ctx.rotate(car.tilt);
    ctx.globalCompositeOperation = "lighter";
    const tintGrad = ctx.createLinearGradient(0, -car.height / 2, 0, -280);
    tintGrad.addColorStop(0, "rgba(186, 230, 253, 0.16)");
    tintGrad.addColorStop(1, "rgba(186, 230, 253, 0)");
    ctx.fillStyle = tintGrad;
    ctx.beginPath();
    ctx.moveTo(-10, -car.height / 2 + 4);
    ctx.lineTo(10, -car.height / 2 + 4);
    ctx.lineTo(95, -280);
    ctx.lineTo(-95, -280);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /**
   * Draw a minimal HUD showing current speed and throttle bar.
   */
  function drawHUD() {
    const speedRatio = (car.speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED);
    const kmh = Math.round((car.speed / MAX_SPEED) * 240);
    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
    ctx.strokeStyle = "rgba(0, 229, 255, 0.4)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(16, 16, 160, 48, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#00e5ff";
    ctx.font = "bold 15px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`SPEED: ${kmh} km/h`, 28, 32);

    // Speed bar
    ctx.fillStyle = "rgba(148, 163, 184, 0.25)";
    ctx.fillRect(28, 46, 136, 6);
    ctx.fillStyle = speedRatio > 0.75 ? "#f97316" : "#00e5ff";
    ctx.fillRect(28, 46, 136 * Math.max(0, Math.min(1, speedRatio)), 6);

    // Score & distance panel (top-right)
    ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
    ctx.strokeStyle = "rgba(0, 229, 255, 0.4)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(LOGICAL_WIDTH - 186, 16, 170, 56, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 16px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`SCORE: ${Math.floor(score)}`, LOGICAL_WIDTH - 28, 34);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "12px system-ui, -apple-system, sans-serif";
    ctx.fillText(
      `DIST: ${Math.floor(distance)}/${getTargetDistance()}m  |  DODGED: ${avoidedCount}`,
      LOGICAL_WIDTH - 28,
      55
    );

    // Countdown timer (top-center)
    const isLowTime = timeRemaining <= 10;
    ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
    ctx.strokeStyle = isLowTime ? "rgba(239, 68, 68, 0.75)" : "rgba(0, 229, 255, 0.4)";
    ctx.beginPath();
    ctx.roundRect(LOGICAL_WIDTH / 2 - 58, 16, 116, 40, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isLowTime ? "#ef4444" : "#f8fafc";
    ctx.font = "bold 18px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`${timeRemaining.toFixed(1)}s`, LOGICAL_WIDTH / 2, 36);

    // Game status badge (below timer)
    const statusText = gameOver ? gameOverReason || "CRASHED!" : "RACING";
    ctx.fillStyle = levelCompleted ? "#22c55e" : gameOver ? "#ef4444" : "#22c55e";
    ctx.font = "bold 11px system-ui, -apple-system, sans-serif";
    ctx.fillText(`STATUS: ${statusText}`, LOGICAL_WIDTH / 2, 68);

    // Level indicator & controls hint (bottom-center)
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.beginPath();
    ctx.roundRect(LOGICAL_WIDTH / 2 - 245, LOGICAL_HEIGHT - 38, 490, 26, 6);
    ctx.fill();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px system-ui, -apple-system, sans-serif";
    const levelLabel =
      currentLevel === "tutorial"
        ? "TUTORIAL  |  W/A/S/D or Arrows  |  M: Main Tunnel  |  C: Challenge"
        : currentLevel === "main"
          ? "MAIN TUNNEL  |  W/A/S/D or Arrows  |  T: Tutorial  |  C: Challenge"
          : "CHALLENGE TUNNEL  |  W/A/S/D or Arrows  |  T: Tutorial  |  M: Main";
    ctx.fillText(levelLabel, LOGICAL_WIDTH / 2, LOGICAL_HEIGHT - 25);
    ctx.restore();
  }

  /**
   * Draw the Game Over overlay when a collision occurs.
   */
  function drawGameOver() {
    if (!gameOver) return;

    ctx.save();
    ctx.fillStyle = "rgba(3, 6, 14, 0.72)";
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    ctx.fillStyle = levelCompleted
      ? "#22c55e"
      : gameOverReason === "TIME'S UP!"
        ? "#00e5ff"
        : "#ef4444";
    ctx.font = "bold 40px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(gameOverReason || "CRASHED!", LOGICAL_WIDTH / 2, LOGICAL_HEIGHT / 2 - 36);

    ctx.fillStyle = "#00e5ff";
    ctx.font = "bold 22px system-ui, -apple-system, sans-serif";
    ctx.fillText(`Final Score: ${Math.floor(score)}`, LOGICAL_WIDTH / 2, LOGICAL_HEIGHT / 2 + 6);

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "16px system-ui, -apple-system, sans-serif";
    const promptText =
      levelCompleted && currentLevel === "tutorial"
        ? "Press SPACE or ENTER for Main Tunnel (or R to replay)"
        : levelCompleted && currentLevel === "main"
          ? "Press SPACE or ENTER for Challenge Tunnel (or R to replay)"
          : "Press SPACE, ENTER, or R to restart";
    ctx.fillText(promptText, LOGICAL_WIDTH / 2, LOGICAL_HEIGHT / 2 + 44);
    ctx.restore();
  }

  /**
   * Render the tunnel environment.
   */
  function render() {
    drawBackground();
    drawRoadPath();
    drawTunnelWalls();
    drawObstacles();
    drawCar();
    drawLighting();
    drawHUD();
    drawGameOver();
  }

  /**
   * Main requestAnimationFrame loop.
   * @param {number} timestamp
   */
  function gameLoop(timestamp) {
    const dt = Math.min((timestamp - lastTime) / 1000, 0.05);
    lastTime = timestamp;

    update(dt);
    render();

    requestAnimationFrame(gameLoop);
  }

  initCanvas();
  requestAnimationFrame((timestamp) => {
    lastTime = timestamp;
    gameLoop(timestamp);
  });
})();
