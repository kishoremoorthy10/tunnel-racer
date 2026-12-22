(() => {
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const LOGICAL_WIDTH = 800;
  const LOGICAL_HEIGHT = 600;

  let lastTime = 0;
  let scrollOffset = 0;
  const SCROLL_SPEED = 260; // pixels per second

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
  }

  /**
   * Compute the tunnel center X and half-width at a given world Y coordinate
   * to create a smooth, winding tunnel path.
   */
  function getTunnelBounds(worldY) {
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

  /**
   * Update game state.
   * @param {number} dt - Elapsed time in seconds since the last frame.
   */
  function update(dt) {
    scrollOffset += SCROLL_SPEED * dt;

    for (const p of bgParticles) {
      p.y += SCROLL_SPEED * p.speedFactor * dt;
      if (p.y > LOGICAL_HEIGHT) {
        p.y -= LOGICAL_HEIGHT;
        p.x = Math.random() * LOGICAL_WIDTH;
      }
    }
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
   * Render the tunnel environment.
   */
  function render() {
    drawBackground();
    drawRoadPath();
    drawTunnelWalls();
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
