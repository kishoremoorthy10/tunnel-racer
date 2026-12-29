(() => {
  "use strict";

  // Logical coordinate system (16:9) scaled cleanly to any screen size
  const LOGICAL_WIDTH = 1280;
  const LOGICAL_HEIGHT = 720;

  const TUNNEL_CONFIG = {
    laneCount: 4,
    roadWidthRatio: 0.62,
    wallThickness: 18,
    dashLength: 48,
    dashGap: 42,
    baseSpeed: 420,
    minSpeed: 220,
    maxSpeed: 880,
    accelRate: 360,
    brakeRate: 480,
    dragRate: 140,
  };

  class InputManager {
    constructor(canvas) {
      this.keys = new Set();
      this.pointerActive = false;
      this.pointerSteer = 0; // -1 (left) to +1 (right)
      this.canvas = canvas;

      this._onKeyDown = this._onKeyDown.bind(this);
      this._onKeyUp = this._onKeyUp.bind(this);
      this._onPointerDown = this._onPointerDown.bind(this);
      this._onPointerMove = this._onPointerMove.bind(this);
      this._onPointerUp = this._onPointerUp.bind(this);

      window.addEventListener("keydown", this._onKeyDown);
      window.addEventListener("keyup", this._onKeyUp);
      canvas.addEventListener("pointerdown", this._onPointerDown);
      window.addEventListener("pointermove", this._onPointerMove);
      window.addEventListener("pointerup", this._onPointerUp);
      window.addEventListener("pointercancel", this._onPointerUp);
    }

    _onKeyDown(event) {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(event.code)) {
        event.preventDefault();
      }
      this.keys.add(event.code);
    }

    _onKeyUp(event) {
      this.keys.delete(event.code);
    }

    _updatePointerSteer(event) {
      const rect = this.canvas.getBoundingClientRect();
      const normX = (event.clientX - rect.left) / rect.width;
      // Deadzone in the center (0.45 - 0.55)
      if (normX < 0.45) {
        this.pointerSteer = -1;
      } else if (normX > 0.55) {
        this.pointerSteer = 1;
      } else {
        this.pointerSteer = 0;
      }
    }

    _onPointerDown(event) {
      this.pointerActive = true;
      this._updatePointerSteer(event);
    }

    _onPointerMove(event) {
      if (!this.pointerActive) return;
      this._updatePointerSteer(event);
    }

    _onPointerUp() {
      this.pointerActive = false;
      this.pointerSteer = 0;
    }

    get steer() {
      let value = 0;
      if (this.keys.has("ArrowLeft") || this.keys.has("KeyA")) value -= 1;
      if (this.keys.has("ArrowRight") || this.keys.has("KeyD")) value += 1;
      if (value === 0 && this.pointerActive) value = this.pointerSteer;
      return value;
    }

    get throttle() {
      if (this.keys.has("ArrowUp") || this.keys.has("KeyW")) return 1;
      if (this.keys.has("ArrowDown") || this.keys.has("KeyS")) return -1;
      return 0;
    }
  }

  class PlayerVehicle {
    constructor(x, y) {
      this.x = x;
      this.y = y;
      this.width = 52;
      this.height = 92;
      this.vx = 0;
      this.maxLateralSpeed = 540;
      this.steerAccel = 2900;
      this.lateralFriction = 10;
      this.tilt = 0;
      this.wheelAngle = 0;
      this.thrusterPulse = 0;
    }

    update(dt, input, bounds) {
      const steer = input.steer;

      if (steer !== 0) {
        this.vx += steer * this.steerAccel * dt;
      } else {
        // Smoothly damp lateral velocity when no steering input is held
        this.vx -= this.vx * Math.min(1, this.lateralFriction * dt);
      }

      // Clamp lateral velocity
      if (this.vx > this.maxLateralSpeed) this.vx = this.maxLateralSpeed;
      if (this.vx < -this.maxLateralSpeed) this.vx = -this.maxLateralSpeed;

      this.x += this.vx * dt;

      // Clamp vehicle inside track boundaries
      const halfW = this.width * 0.5;
      if (this.x - halfW < bounds.left) {
        this.x = bounds.left + halfW;
        this.vx = 0;
      } else if (this.x + halfW > bounds.right) {
        this.x = bounds.right - halfW;
        this.vx = 0;
      }

      // Visual banking angle and front wheel turn angle
      const targetTilt = (this.vx / this.maxLateralSpeed) * 0.14;
      this.tilt += (targetTilt - this.tilt) * Math.min(1, 14 * dt);

      const targetWheelAngle = steer * 0.28;
      this.wheelAngle += (targetWheelAngle - this.wheelAngle) * Math.min(1, 16 * dt);
      this.thrusterPulse += dt * 18;
    }

    _drawWheel(ctx, x, y, w, h, angle) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = "#090d16";
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-w * 0.5, -h * 0.5, w, h, 3);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    render(ctx, speedRatio) {
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.tilt);

      const hw = this.width * 0.5;
      const hh = this.height * 0.5;

      // Headlight beams
      const beamGrad = ctx.createLinearGradient(0, -hh, 0, -hh - 95);
      beamGrad.addColorStop(0, "rgba(224, 242, 254, 0.28)");
      beamGrad.addColorStop(1, "rgba(224, 242, 254, 0)");
      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(-hw + 10, -hh + 6);
      ctx.lineTo(-hw - 12, -hh - 95);
      ctx.lineTo(hw + 12, -hh - 95);
      ctx.lineTo(hw - 10, -hh + 6);
      ctx.closePath();
      ctx.fill();

      // Exhaust / nitro flame
      const flameLen = 12 + speedRatio * 20 + Math.sin(this.thrusterPulse) * 4;
      const flameGrad = ctx.createLinearGradient(0, hh, 0, hh + flameLen);
      flameGrad.addColorStop(0, "rgba(56, 189, 248, 0.95)");
      flameGrad.addColorStop(0.5, "rgba(14, 165, 233, 0.55)");
      flameGrad.addColorStop(1, "rgba(14, 165, 233, 0)");

      ctx.fillStyle = flameGrad;
      ctx.beginPath();
      ctx.moveTo(-9, hh - 2);
      ctx.lineTo(9, hh - 2);
      ctx.lineTo(0, hh + flameLen);
      ctx.closePath();
      ctx.fill();

      // Four wheels (front wheels pivot with steering)
      this._drawWheel(ctx, -hw + 2, -hh + 22, 9, 18, this.wheelAngle);
      this._drawWheel(ctx, hw - 2, -hh + 22, 9, 18, this.wheelAngle);
      this._drawWheel(ctx, -hw + 2, hh - 20, 10, 20, 0);
      this._drawWheel(ctx, hw - 2, hh - 20, 10, 20, 0);

      // Car underglow
      ctx.shadowColor = "rgba(56, 189, 248, 0.55)";
      ctx.shadowBlur = 16;

      // Main aerodynamic body
      const bodyGrad = ctx.createLinearGradient(-hw, 0, hw, 0);
      bodyGrad.addColorStop(0, "#0284c7");
      bodyGrad.addColorStop(0.5, "#38bdf8");
      bodyGrad.addColorStop(1, "#0284c7");

      ctx.fillStyle = bodyGrad;
      ctx.strokeStyle = "#e0f2fe";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, -hh);
      ctx.lineTo(hw - 7, -hh + 14);
      ctx.lineTo(hw - 4, hh - 10);
      ctx.lineTo(hw - 10, hh);
      ctx.lineTo(-hw + 10, hh);
      ctx.lineTo(-hw + 4, hh - 10);
      ctx.lineTo(-hw + 7, -hh + 14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.shadowBlur = 0;

      // Center racing stripe
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(-4, -hh + 8, 8, this.height - 16);

      // Windshield & cockpit
      ctx.fillStyle = "#0b1120";
      ctx.strokeStyle = "#7dd3fc";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-hw + 12, -14);
      ctx.lineTo(hw - 12, -14);
      ctx.lineTo(hw - 15, 16);
      ctx.lineTo(-hw + 15, 16);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Rear wing / spoiler
      ctx.fillStyle = "#0f172a";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-hw + 4, hh - 10, this.width - 8, 7, 2);
      ctx.fill();
      ctx.stroke();

      // Headlights
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(-hw + 10, -hh + 8, 6, 4);
      ctx.fillRect(hw - 16, -hh + 8, 6, 4);

      // Rear brake / tail lights
      ctx.fillStyle = "#f43f5e";
      ctx.fillRect(-hw + 9, hh - 5, 8, 3);
      ctx.fillRect(hw - 17, hh - 5, 8, 3);

      ctx.restore();
    }
  }

  class TunnelEnvironment {
    constructor() {
      this.roadWidth = LOGICAL_WIDTH * TUNNEL_CONFIG.roadWidthRatio;
      this.roadLeft = (LOGICAL_WIDTH - this.roadWidth) * 0.5;
      this.roadRight = this.roadLeft + this.roadWidth;
      this.scrollOffset = 0;
      this.sceneryOffset = 0;
      this.streaks = Array.from({ length: 18 }, (_, i) => ({
        x: i % 2 === 0
          ? Math.random() * (this.roadLeft - 36)
          : this.roadRight + 36 + Math.random() * (LOGICAL_WIDTH - this.roadRight - 36),
        y: Math.random() * LOGICAL_HEIGHT,
        len: 28 + Math.random() * 55,
        speedMult: 1.15 + Math.random() * 0.45,
        alpha: 0.12 + Math.random() * 0.22,
      }));
    }

    getPlayableBounds() {
      return {
        left: this.roadLeft + 10,
        right: this.roadRight - 10,
      };
    }

    update(dt, speed) {
      const period = TUNNEL_CONFIG.dashLength + TUNNEL_CONFIG.dashGap;
      this.scrollOffset = (this.scrollOffset + speed * dt) % period;
      this.sceneryOffset = (this.sceneryOffset + speed * dt) % 160;

      for (const s of this.streaks) {
        s.y += speed * s.speedMult * dt;
        if (s.y - s.len > LOGICAL_HEIGHT) {
          s.y = -s.len;
        }
      }
    }

    render(ctx) {
      // Deep dark tunnel surroundings
      ctx.fillStyle = "#03050a";
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Scrolling futuristic tunnel ribs & neon wall nodes in dark outer area
      const ribSpacing = 160;
      for (let y = -ribSpacing + this.sceneryOffset; y < LOGICAL_HEIGHT + ribSpacing; y += ribSpacing) {
        // Structural cross-ribs
        ctx.fillStyle = "rgba(15, 23, 42, 0.7)";
        ctx.fillRect(0, y, this.roadLeft - TUNNEL_CONFIG.wallThickness, 14);
        ctx.fillRect(this.roadRight + TUNNEL_CONFIG.wallThickness, y, LOGICAL_WIDTH - this.roadRight, 14);

        // Glowing cyan wall markers
        ctx.fillStyle = "rgba(56, 189, 248, 0.55)";
        ctx.fillRect(this.roadLeft - TUNNEL_CONFIG.wallThickness - 14, y + 3, 10, 8);
        ctx.fillRect(this.roadRight + TUNNEL_CONFIG.wallThickness + 4, y + 3, 10, 8);
      }

      // Peripheral speed streaks for motion depth
      ctx.lineWidth = 2;
      for (const s of this.streaks) {
        ctx.strokeStyle = `rgba(56, 189, 248, ${s.alpha})`;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x, s.y + s.len);
        ctx.stroke();
      }

      // Tunnel road surface with subtle lateral depth shading
      const roadGrad = ctx.createLinearGradient(this.roadLeft, 0, this.roadRight, 0);
      roadGrad.addColorStop(0, "#070c16");
      roadGrad.addColorStop(0.12, "#0d1526");
      roadGrad.addColorStop(0.5, "#131f38");
      roadGrad.addColorStop(0.88, "#0d1526");
      roadGrad.addColorStop(1, "#070c16");
      ctx.fillStyle = roadGrad;
      ctx.fillRect(this.roadLeft, 0, this.roadWidth, LOGICAL_HEIGHT);

      // Solid outer road edge lines
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(this.roadLeft + 8, 0);
      ctx.lineTo(this.roadLeft + 8, LOGICAL_HEIGHT);
      ctx.moveTo(this.roadRight - 8, 0);
      ctx.lineTo(this.roadRight - 8, LOGICAL_HEIGHT);
      ctx.stroke();

      // Scrolling dashed lane dividers
      const laneWidth = this.roadWidth / TUNNEL_CONFIG.laneCount;
      const period = TUNNEL_CONFIG.dashLength + TUNNEL_CONFIG.dashGap;

      ctx.strokeStyle = "rgba(148, 163, 184, 0.38)";
      ctx.lineWidth = 3;

      for (let lane = 1; lane < TUNNEL_CONFIG.laneCount; lane++) {
        const x = this.roadLeft + lane * laneWidth;
        for (let y = -period + this.scrollOffset; y < LOGICAL_HEIGHT; y += period) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + TUNNEL_CONFIG.dashLength);
          ctx.stroke();
        }
      }

      // Multi-layered glowing tunnel walls
      const wallW = TUNNEL_CONFIG.wallThickness;
      ctx.fillStyle = "#082f49";
      ctx.fillRect(this.roadLeft - wallW, 0, wallW, LOGICAL_HEIGHT);
      ctx.fillRect(this.roadRight, 0, wallW, LOGICAL_HEIGHT);

      ctx.fillStyle = "#0ea5e9";
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 18;
      ctx.fillRect(this.roadLeft - 4, 0, 4, LOGICAL_HEIGHT);
      ctx.fillRect(this.roadRight, 0, 4, LOGICAL_HEIGHT);
      ctx.shadowBlur = 0;
    }

    renderAtmosphere(ctx, player) {
      // Top-down darkness fog for limited forward visibility
      const fogGrad = ctx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT * 0.65);
      fogGrad.addColorStop(0, "rgba(2, 4, 9, 0.94)");
      fogGrad.addColorStop(0.45, "rgba(2, 4, 9, 0.55)");
      fogGrad.addColorStop(1, "rgba(2, 4, 9, 0)");
      ctx.fillStyle = fogGrad;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT * 0.65);

      // Radial darkness vignette centered slightly ahead of the player
      const vigGrad = ctx.createRadialGradient(
        player.x,
        player.y - 90,
        140,
        player.x,
        player.y - 40,
        LOGICAL_WIDTH * 0.62
      );
      vigGrad.addColorStop(0, "rgba(2, 4, 9, 0)");
      vigGrad.addColorStop(0.65, "rgba(2, 4, 9, 0.35)");
      vigGrad.addColorStop(1, "rgba(2, 4, 9, 0.85)");
      ctx.fillStyle = vigGrad;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    }
  }

  class Game {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.hudSpeed = document.getElementById("hudSpeed");
      this.hudDistance = document.getElementById("hudDistance");

      this.input = new InputManager(canvas);
      this.tunnel = new TunnelEnvironment();
      this.player = new PlayerVehicle(LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.78);

      this.speed = TUNNEL_CONFIG.baseSpeed;
      this.distance = 0;
      this.lastTime = 0;
      this.rafId = null;

      this._resize = this._resize.bind(this);
      this._loop = this._loop.bind(this);

      window.addEventListener("resize", this._resize);
      this._resize();
    }

    _resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    }

    start() {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this._loop);
    }

    update(dt) {
      const throttle = this.input.throttle;
      if (throttle > 0) {
        this.speed += TUNNEL_CONFIG.accelRate * dt;
      } else if (throttle < 0) {
        this.speed -= TUNNEL_CONFIG.brakeRate * dt;
      } else {
        // Gently return toward base cruise speed
        if (this.speed > TUNNEL_CONFIG.baseSpeed) {
          this.speed = Math.max(TUNNEL_CONFIG.baseSpeed, this.speed - TUNNEL_CONFIG.dragRate * dt);
        } else if (this.speed < TUNNEL_CONFIG.baseSpeed) {
          this.speed = Math.min(TUNNEL_CONFIG.baseSpeed, this.speed + TUNNEL_CONFIG.dragRate * dt);
        }
      }

      this.speed = Math.max(TUNNEL_CONFIG.minSpeed, Math.min(TUNNEL_CONFIG.maxSpeed, this.speed));
      this.distance += (this.speed * dt) / 10;

      this.tunnel.update(dt, this.speed);
      this.player.update(dt, this.input, this.tunnel.getPlayableBounds());

      if (this.hudSpeed) {
        this.hudSpeed.textContent = `${Math.round(this.speed * 0.35)} km/h`;
      }
      if (this.hudDistance) {
        this.hudDistance.textContent = `${Math.floor(this.distance)} m`;
      }
    }

    render() {
      const ctx = this.ctx;
      const scaleX = this.canvas.width / LOGICAL_WIDTH;
      const scaleY = this.canvas.height / LOGICAL_HEIGHT;

      ctx.save();
      ctx.scale(scaleX, scaleY);

      this.tunnel.render(ctx);

      const speedRatio =
        (this.speed - TUNNEL_CONFIG.minSpeed) /
        (TUNNEL_CONFIG.maxSpeed - TUNNEL_CONFIG.minSpeed);
      this.player.render(ctx, speedRatio);
      this.tunnel.renderAtmosphere(ctx, this.player);

      ctx.restore();
    }

    _loop(now) {
      const dt = Math.min((now - this.lastTime) / 1000, 0.05);
      this.lastTime = now;

      this.update(dt);
      this.render();

      this.rafId = requestAnimationFrame(this._loop);
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    const canvas = document.getElementById("gameCanvas");
    if (!canvas) return;
    const game = new Game(canvas);
    game.start();
  });
})();
