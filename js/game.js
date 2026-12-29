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
    baseSpeed: 400,
    minSpeed: 240,
    maxSpeed: 780,
    accelLerp: 2.6,
    brakeLerp: 4.2,
    coastLerp: 1.4,
  };

  class SoundManager {
    constructor() {
      this.ctx = null;
      this.engineOsc = null;
      this.engineGain = null;
      this.muted = false;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === "suspended") this.ctx.resume();
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.engineOsc = this.ctx.createOscillator();
      this.engineGain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();

      this.engineOsc.type = "sawtooth";
      this.engineOsc.frequency.value = 55;
      filter.type = "lowpass";
      filter.frequency.value = 220;
      this.engineGain.gain.value = 0;

      this.engineOsc.connect(filter);
      filter.connect(this.engineGain);
      this.engineGain.connect(this.ctx.destination);
      this.engineOsc.start();
    }

    updateEngine(active, speedRatio) {
      if (!this.ctx || !this.engineOsc || !this.engineGain) return;
      const now = this.ctx.currentTime;
      if (!active || this.muted) {
        this.engineGain.gain.setTargetAtTime(0, now, 0.05);
        return;
      }
      const targetFreq = 52 + speedRatio * 78;
      this.engineOsc.frequency.setTargetAtTime(targetFreq, now, 0.06);
      this.engineGain.gain.setTargetAtTime(0.055, now, 0.06);
    }

    playTone(freq, duration, type = "square", volume = 0.08) {
      if (!this.ctx || this.muted) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq * 0.5), now + duration);
      gain.gain.setValueAtTime(volume, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    }

    playCollision(isCritical) {
      this.playTone(isCritical ? 95 : 150, isCritical ? 0.35 : 0.16, "sawtooth", isCritical ? 0.14 : 0.09);
    }

    playWarning() {
      this.playTone(680, 0.09, "square", 0.05);
    }

    playVictory() {
      this.playTone(523.25, 0.12, "triangle", 0.08);
      setTimeout(() => this.playTone(659.25, 0.12, "triangle", 0.08), 100);
      setTimeout(() => this.playTone(783.99, 0.22, "triangle", 0.09), 200);
    }
  }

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
      this.damageTimer = 0;
    }

    triggerDamage(duration = 0.85) {
      this.damageTimer = duration;
    }

    update(dt, input, bounds, speedRatio = 0.5) {
      const steer = input.steer;
      // Slightly sharper handling at higher speeds, with smooth grip
      const effectiveAccel = this.steerAccel * (0.9 + speedRatio * 0.25);

      if (steer !== 0) {
        this.vx += steer * effectiveAccel * dt;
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
      if (this.damageTimer > 0) {
        this.damageTimer = Math.max(0, this.damageTimer - dt);
      }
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

    _renderTutorialPrompt(ctx) {
      let msg = "";
      if (this.level === 2) {
        if (this.distance < 220) {
          msg = "LEVEL 2: Narrow lanes & sharp S-curves! Stay inside the neon walls.";
        } else {
          return;
        }
      } else if (this.distance < 180) {
        msg = "LEVEL 1: Steer with A / D or ← / →. Stay inside the tunnel walls.";
      } else if (this.distance < 420) {
        msg = "WATCH THE LIGHTS: Bright tunnel sections & headlights reveal hazards.";
      } else if (this.distance < 700) {
        msg = "DODGE OBSTACLES: React quickly in dark zones. Target: 1000 m!";
      } else {
        msg = "FINAL STRETCH: Keep your speed up to finish Level 1!";
      }

      ctx.save();
      ctx.fillStyle = "rgba(5, 10, 20, 0.72)";
      ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(LOGICAL_WIDTH * 0.5 - 290, 74, 580, 34, 999);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#e0f2fe";
      ctx.font = "600 14px system-ui, sans-serif";
      ctx.fillText(msg, LOGICAL_WIDTH * 0.5, 91);
      ctx.restore();
    }

    render(ctx, speedRatio) {
      ctx.save();
      ctx.translate(this.x, this.y);
      ctx.rotate(this.tilt);

      // Temporary damage flash & micro-jitter
      if (this.damageTimer > 0) {
        if (Math.floor(this.damageTimer * 20) % 2 === 0) {
          ctx.globalAlpha = 0.55;
        }
        ctx.translate((Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4);
      }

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

    _renderTutorialPrompt(ctx) {
      let msg = "";
      if (this.level === 2) {
        if (this.distance < 220) {
          msg = "LEVEL 2: Narrow lanes & sharp S-curves! Stay inside the neon walls.";
        } else {
          return;
        }
      } else if (this.distance < 180) {
        msg = "LEVEL 1: Steer with A / D or ← / →. Stay inside the tunnel walls.";
      } else if (this.distance < 420) {
        msg = "WATCH THE LIGHTS: Bright tunnel sections & headlights reveal hazards.";
      } else if (this.distance < 700) {
        msg = "DODGE OBSTACLES: React quickly in dark zones. Target: 1000 m!";
      } else {
        msg = "FINAL STRETCH: Keep your speed up to finish Level 1!";
      }

      ctx.save();
      ctx.fillStyle = "rgba(5, 10, 20, 0.72)";
      ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(LOGICAL_WIDTH * 0.5 - 290, 74, 580, 34, 999);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#e0f2fe";
      ctx.font = "600 14px system-ui, sans-serif";
      ctx.fillText(msg, LOGICAL_WIDTH * 0.5, 91);
      ctx.restore();
    }
  }

  class TunnelEnvironment {
    constructor() {
      this.level = 1;
      this.roadWidth = LOGICAL_WIDTH * TUNNEL_CONFIG.roadWidthRatio;
      this.roadCenter = LOGICAL_WIDTH * 0.5;
      this.roadLeft = this.roadCenter - this.roadWidth * 0.5;
      this.roadRight = this.roadCenter + this.roadWidth * 0.5;
      this.scrollOffset = 0;
      this.sceneryOffset = 0;
      this.lightZoneOffset = 0;
      this.lightZonePeriod = 1100;
      this.brightZoneLength = 420;
      this.curvePhase = 0;
      this.warningTimer = 0;
      this.blackoutTimer = 0;
      this.blackoutCooldown = 9 + Math.random() * 5;
      this.flickerPhase = 0;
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

    setLevel(level) {
      this.level = level;
      const ratio = level === 2 ? 0.48 : TUNNEL_CONFIG.roadWidthRatio;
      this.roadWidth = LOGICAL_WIDTH * ratio;
      this.lightZonePeriod = level === 2 ? 950 : 1100;
      this.brightZoneLength = level === 2 ? 320 : 420;
      this.curvePhase = 0;
      this.warningTimer = 0;
      this.blackoutTimer = 0;
      this.blackoutCooldown = level === 2 ? 6 + Math.random() * 4 : 10 + Math.random() * 5;
      this.roadCenter = LOGICAL_WIDTH * 0.5;
      this.roadLeft = this.roadCenter - this.roadWidth * 0.5;
      this.roadRight = this.roadCenter + this.roadWidth * 0.5;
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
      this.lightZoneOffset = (this.lightZoneOffset + speed * dt) % this.lightZonePeriod;
      this.flickerPhase += dt * 22;

      // Unpredictable blackout & flashing warning sequence
      if (this.blackoutTimer > 0) {
        this.blackoutTimer = Math.max(0, this.blackoutTimer - dt);
        if (this.blackoutTimer === 0) {
          this.blackoutCooldown = (this.level === 2 ? 6 : 9) + Math.random() * 6;
        }
      } else if (this.warningTimer > 0) {
        this.warningTimer = Math.max(0, this.warningTimer - dt);
        if (this.warningTimer === 0) {
          this.blackoutTimer = (this.level === 2 ? 2.4 : 1.8) + Math.random() * 1.2;
        }
      } else {
        this.blackoutCooldown -= dt;
        if (this.blackoutCooldown <= 0) {
          this.warningTimer = 1.25; // Flash warning lights before blackout
        }
      }

      // Level 2 introduces sharp S-curve turns
      if (this.level === 2) {
        this.curvePhase += dt * (speed / 260);
        const shift = Math.sin(this.curvePhase) * 145 + Math.sin(this.curvePhase * 1.9) * 55;
        this.roadCenter = LOGICAL_WIDTH * 0.5 + shift;
        this.roadLeft = this.roadCenter - this.roadWidth * 0.5;
        this.roadRight = this.roadCenter + this.roadWidth * 0.5;
      }

      for (const s of this.streaks) {
        s.y += speed * s.speedMult * dt;
        if (s.y - s.len > LOGICAL_HEIGHT) {
          s.y = -s.len;
        }
      }
    }

    getZoneBrightnessAt(y) {
      if (this.blackoutTimer > 0) return 0;

      // Map screen y to scrolling light-zone phase
      const phase =
        (((this.lightZoneOffset - y) % this.lightZonePeriod) + this.lightZonePeriod) %
        this.lightZonePeriod;
      if (phase > this.brightZoneLength) return 0;

      // Subtle unpredictable flicker on overhead tunnel lights
      const flicker = 0.88 + Math.sin(this.flickerPhase + y * 0.02) * 0.12;

      // Smoothly ramp brightness at the edges of each bright section
      const edge = 70;
      if (phase < edge) return (phase / edge) * flicker;
      if (phase > this.brightZoneLength - edge) {
        return ((this.brightZoneLength - phase) / edge) * flicker;
      }
      return flicker;
    }

    render(ctx) {
      const isL2 = this.level === 2;
      const accentHex = isL2 ? "#ec4899" : "#0ea5e9";
      const glowHex = isL2 ? "#f472b6" : "#38bdf8";
      const wallFill = isL2 ? "#3b0764" : "#082f49";
      const nodeRgba = isL2 ? "rgba(236, 72, 153, 0.55)" : "rgba(56, 189, 248, 0.55)";

      // Deep dark tunnel surroundings
      ctx.fillStyle = isL2 ? "#07030d" : "#03050a";
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Scrolling futuristic tunnel ribs & neon wall nodes in dark outer area
      const ribSpacing = 160;
      for (let y = -ribSpacing + this.sceneryOffset; y < LOGICAL_HEIGHT + ribSpacing; y += ribSpacing) {
        // Structural cross-ribs
        ctx.fillStyle = isL2 ? "rgba(30, 12, 48, 0.75)" : "rgba(15, 23, 42, 0.7)";
        ctx.fillRect(0, y, this.roadLeft - TUNNEL_CONFIG.wallThickness, 14);
        ctx.fillRect(this.roadRight + TUNNEL_CONFIG.wallThickness, y, LOGICAL_WIDTH - this.roadRight, 14);

        // Glowing neon wall markers
        ctx.fillStyle = nodeRgba;
        ctx.fillRect(this.roadLeft - TUNNEL_CONFIG.wallThickness - 14, y + 3, 10, 8);
        ctx.fillRect(this.roadRight + TUNNEL_CONFIG.wallThickness + 4, y + 3, 10, 8);
      }

      // Peripheral speed streaks for motion depth
      ctx.lineWidth = 2;
      for (const s of this.streaks) {
        ctx.strokeStyle = isL2 ? `rgba(236, 72, 153, ${s.alpha})` : `rgba(56, 189, 248, ${s.alpha})`;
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
      ctx.fillStyle = wallFill;
      ctx.fillRect(this.roadLeft - wallW, 0, wallW, LOGICAL_HEIGHT);
      ctx.fillRect(this.roadRight, 0, wallW, LOGICAL_HEIGHT);

      ctx.fillStyle = accentHex;
      ctx.shadowColor = glowHex;
      ctx.shadowBlur = 18;
      ctx.fillRect(this.roadLeft - 4, 0, 4, LOGICAL_HEIGHT);
      ctx.fillRect(this.roadRight, 0, 4, LOGICAL_HEIGHT);
      ctx.shadowBlur = 0;

      // Flashing warning lights before blackout
      if (this.warningTimer > 0 && Math.floor(this.warningTimer * 10) % 2 === 0) {
        ctx.fillStyle = "rgba(245, 158, 11, 0.85)";
        ctx.fillRect(this.roadLeft - 8, 0, 8, LOGICAL_HEIGHT);
        ctx.fillRect(this.roadRight, 0, 8, LOGICAL_HEIGHT);
      }

      // Alternating bright tunnel light sections (dimmed during blackouts)
      if (this.blackoutTimer <= 0) {
        for (let y = -this.lightZonePeriod + this.lightZoneOffset; y < LOGICAL_HEIGHT + this.brightZoneLength; y += this.lightZonePeriod) {
          const zoneTop = y - this.brightZoneLength;
          const zoneGrad = ctx.createLinearGradient(0, zoneTop, 0, y);
          zoneGrad.addColorStop(0, "rgba(56, 189, 248, 0)");
          zoneGrad.addColorStop(0.2, "rgba(186, 230, 253, 0.16)");
          zoneGrad.addColorStop(0.5, "rgba(224, 242, 254, 0.24)");
          zoneGrad.addColorStop(0.8, "rgba(186, 230, 253, 0.16)");
          zoneGrad.addColorStop(1, "rgba(56, 189, 248, 0)");
          ctx.fillStyle = zoneGrad;
          ctx.fillRect(this.roadLeft, zoneTop, this.roadWidth, this.brightZoneLength);
        }
      }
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

  class ObstacleManager {
    constructor(tunnel) {
      this.tunnel = tunnel;
      this.obstacles = [];
      this.spawnTimer = 0.8;
    }

    reset() {
      this.obstacles = [];
      this.spawnTimer = 0.8;
    }

    _spawn(progress = 0) {
      const laneWidth = this.tunnel.roadWidth / TUNNEL_CONFIG.laneCount;
      const roll = Math.random();
      // Complexity scales gradually with progress (0 -> 1)
      const movingChance = 0.15 + progress * 0.45; // 15% -> 60%

      if (roll < movingChance * 0.36) {
        // Pattern 1: Moving energy barrier sweeping horizontally across lanes
        const width = laneWidth * 1.15;
        const speedX = (105 + progress * 65 + Math.random() * 60) * (Math.random() < 0.5 ? 1 : -1);
        this.obstacles.push({
          type: "moving_barrier",
          x: this.tunnel.roadCenter,
          y: -50,
          width,
          height: 30,
          vx: speedX,
        });
      } else if (roll < movingChance * 0.7) {
        // Pattern 2: Rotating laser-rotor hazard
        const lane = Math.floor(Math.random() * TUNNEL_CONFIG.laneCount);
        this.obstacles.push({
          type: "rotating_hazard",
          x: this.tunnel.roadLeft + laneWidth * (lane + 0.5),
          y: -55,
          width: 56,
          height: 56,
          angle: Math.random() * Math.PI * 2,
          rotSpeed: (3.2 + Math.random() * 2.2) * (Math.random() < 0.5 ? 1 : -1),
        });
      } else if (roll < movingChance) {
        // Pattern 3: Crossing obstacle sweeping from one side of the tunnel to the other
        const fromLeft = Math.random() < 0.5;
        const startX = fromLeft ? this.tunnel.roadLeft + 32 : this.tunnel.roadRight - 32;
        const speedX = (160 + Math.random() * 90) * (fromLeft ? 1 : -1);
        this.obstacles.push({
          type: "crossing_pod",
          x: startX,
          y: -50,
          width: 42,
          height: 36,
          vx: speedX,
        });
      } else if (roll < movingChance + 0.18) {
        // Pattern 4: Staggered chicane pair forcing quick lateral S-steering
        const leftLane = Math.floor(Math.random() * (TUNNEL_CONFIG.laneCount - 1));
        const rightLane = leftLane + 1;
        this.obstacles.push(
          {
            type: "pod",
            x: this.tunnel.roadLeft + laneWidth * (leftLane + 0.5),
            y: -50,
            width: 44,
            height: 44,
          },
          {
            type: "pod",
            x: this.tunnel.roadLeft + laneWidth * (rightLane + 0.5),
            y: -165,
            width: 44,
            height: 44,
          }
        );
      } else if (roll < 0.7) {
        // Pattern 3: Stationary road barrier spanning ~1.35 lanes
        const width = laneWidth * 1.35;
        const minX = this.tunnel.roadLeft + width * 0.5 + 14;
        const maxX = this.tunnel.roadRight - width * 0.5 - 14;
        const x = minX + Math.random() * (maxX - minX);
        this.obstacles.push({
          type: "barrier",
          x,
          y: -50,
          width,
          height: 32,
        });
      } else {
        // Pattern 4: Single stationary road pod
        const lane = Math.floor(Math.random() * TUNNEL_CONFIG.laneCount);
        const jitter = (Math.random() - 0.5) * (laneWidth * 0.35);
        const x = this.tunnel.roadLeft + laneWidth * (lane + 0.5) + jitter;
        this.obstacles.push({
          type: "pod",
          x,
          y: -50,
          width: 44,
          height: 44,
        });
      }
    }

    getIlluminationAt(x, y, player) {
      // 1. Overhead bright tunnel section
      const zoneLight = this.tunnel.getZoneBrightnessAt(y);

      // 2. Player headlight cone ahead of the car
      const dy = player.y - y;
      let headlight = 0;
      if (dy > 0 && dy < 270) {
        const halfConeWidth = 36 + dy * 0.28;
        const dx = Math.abs(x - player.x);
        if (dx < halfConeWidth) {
          const distFactor = 1 - dy / 270;
          const edgeFactor = 1 - dx / halfConeWidth;
          headlight = Math.min(1, distFactor * 1.45 * Math.min(1, edgeFactor * 1.6));
        }
      }

      return Math.max(zoneLight, headlight);
    }

    update(dt, speed, player, distance) {
      this.spawnTimer -= dt;

      // Enforce fair minimum vertical spacing from the most recent obstacle
      const lastObs = this.obstacles[this.obstacles.length - 1];
      const minVerticalGap = this.tunnel.level === 2 ? 185 : 230;
      const hasFairGap = !lastObs || lastObs.y > minVerticalGap;

      if (this.spawnTimer <= 0 && hasFairGap) {
        const progress = Math.min(1, distance / 2500);
        this._spawn(progress);
        // Gradually increase obstacle frequency as distance progresses
        const levelMult = this.tunnel.level === 2 ? 0.72 : 1;
        const baseInterval = (1.35 - progress * 0.72) * levelMult;
        const jitter = Math.random() * (0.55 - progress * 0.25) * levelMult;
        const speedFactor = speed / TUNNEL_CONFIG.baseSpeed;
        this.spawnTimer = Math.max(0.32, (baseInterval + jitter) / speedFactor);
      }

      let dodged = 0;
      for (const obs of this.obstacles) {
        obs.y += speed * dt;
        if ((obs.type === "moving_barrier" || obs.type === "crossing_pod") && !obs.crushed) {
          obs.x += obs.vx * dt;
          const minX = this.tunnel.roadLeft + obs.width * 0.5 + 10;
          const maxX = this.tunnel.roadRight - obs.width * 0.5 - 10;
          if (obs.x < minX) {
            obs.x = minX;
            obs.vx = Math.abs(obs.vx);
          } else if (obs.x > maxX) {
            obs.x = maxX;
            obs.vx = -Math.abs(obs.vx);
          }
        }
        if (obs.type === "rotating_hazard" && !obs.crushed) {
          obs.angle += obs.rotSpeed * dt;
        }
        if (obs.crushed) {
          obs.crushProgress = Math.min(1, obs.crushProgress + dt * 4.5);
        } else if (!obs.passed && obs.y - obs.height * 0.5 > player.y + player.height * 0.5) {
          obs.passed = true;
          dodged += 1;
        }
      }

      this.obstacles = this.obstacles.filter((obs) => obs.y - obs.height < LOGICAL_HEIGHT + 40);

      // Sprite-based collision detection (tapered nose + main chassis hull)
      if (player.damageTimer > 0) return { hitObs: null, dodged };

      for (const obs of this.obstacles) {
        if (obs.crushed) continue;
        if (this._checkSpriteCollision(player, obs)) {
          obs.crushed = true;
          obs.crushProgress = 0;
          return { hitObs: obs, dodged };
        }
      }
      return { hitObs: null, dodged };
    }

    _checkSpriteCollision(player, obs) {
      const oLeft = obs.x - obs.width * 0.5;
      const oRight = obs.x + obs.width * 0.5;
      const oTop = obs.y - obs.height * 0.5;
      const oBottom = obs.y + obs.height * 0.5;

      // 1. Narrower front nose hitbox
      const noseHalfW = player.width * 0.28;
      const noseTop = player.y - player.height * 0.48;
      const noseBottom = player.y - player.height * 0.15;
      const hitNose =
        player.x + noseHalfW > oLeft &&
        player.x - noseHalfW < oRight &&
        noseBottom > oTop &&
        noseTop < oBottom;

      // 2. Wider main chassis hitbox
      const bodyHalfW = player.width * 0.44;
      const bodyTop = player.y - player.height * 0.15;
      const bodyBottom = player.y + player.height * 0.46;
      const hitBody =
        player.x + bodyHalfW > oLeft &&
        player.x - bodyHalfW < oRight &&
        bodyBottom > oTop &&
        bodyTop < oBottom;

      return hitNose || hitBody;
    }

    render(ctx, player) {
      for (const obs of this.obstacles) {
        const light = this.getIlluminationAt(obs.x, obs.y, player);
        if (light <= 0.04) continue; // Hidden in darkness until illuminated

        ctx.save();
        const crushScale = obs.crushed ? 1 - obs.crushProgress * 0.55 : 1;
        const crushAlpha = obs.crushed ? Math.max(0, 1 - obs.crushProgress) : 1;
        ctx.globalAlpha = light * crushAlpha;
        ctx.translate(obs.x, obs.y);
        ctx.scale(1 + (obs.crushed ? obs.crushProgress * 0.35 : 0), crushScale);

        const hw = obs.width * 0.5;
        const hh = obs.height * 0.5;

        // Hazard barrier, moving barrier, rotating hazard, crossing pod, or road pod
        if (obs.type === "rotating_hazard") {
          ctx.rotate(obs.angle);
          ctx.fillStyle = "#1e1b2e";
          ctx.strokeStyle = "#f43f5e";
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(0, 0, hw * 0.45, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Rotating blades
          ctx.fillStyle = "#fb7185";
          ctx.fillRect(-hw, -5, obs.width, 10);
          ctx.fillRect(-5, -hh, 10, obs.height);
        } else if (obs.type === "crossing_pod") {
          ctx.fillStyle = "#0f172a";
          ctx.strokeStyle = "#22d3ee";
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(0, -hh);
          ctx.lineTo(hw, 0);
          ctx.lineTo(0, hh);
          ctx.lineTo(-hw, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = "#67e8f9";
          ctx.beginPath();
          ctx.arc(0, 0, 6, 0, Math.PI * 2);
          ctx.fill();
        } else if (obs.type === "moving_barrier") {
          ctx.fillStyle = "#2e1065";
          ctx.strokeStyle = "#e879f9";
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.roundRect(-hw, -hh, obs.width, obs.height, 6);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = "#f0abfc";
          ctx.fillRect(-hw + 8, -3, obs.width - 16, 6);
        } else if (obs.type === "barrier") {
          ctx.fillStyle = "#1e1b2e";
          ctx.strokeStyle = "#f43f5e";
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.roundRect(-hw, -hh, obs.width, obs.height, 4);
          ctx.fill();
          ctx.stroke();

          // Diagonal warning chevrons
          ctx.fillStyle = "#fb7185";
          const stripeW = 14;
          for (let sx = -hw + 8; sx < hw - 14; sx += 26) {
            ctx.fillRect(sx, -hh + 6, stripeW, obs.height - 12);
          }
        } else {
          ctx.fillStyle = "#1f2937";
          ctx.strokeStyle = "#f59e0b";
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.roundRect(-hw, -hh, obs.width, obs.height, 8);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = "#fbbf24";
          ctx.beginPath();
          ctx.arc(0, 0, 8, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }
    }
  }

  const GAME_STATES = {
    START: "start",
    PLAYING: "playing",
    PAUSED: "paused",
    GAMEOVER: "gameover",
    VICTORY: "victory",
  };

  class Game {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.hudScore = document.getElementById("hudScore");
      this.hudSpeed = document.getElementById("hudSpeed");
      this.hudHealth = document.getElementById("hudHealth");
      this.hudDistance = document.getElementById("hudDistance");
      this.hudTime = document.getElementById("hudTime");
      this.btnLevel1 = document.getElementById("btnLevel1");
      this.btnLevel2 = document.getElementById("btnLevel2");
      this.btnRestart = document.getElementById("btnRestart");

      this.input = new InputManager(canvas);
      this.sound = new SoundManager();
      this.tunnel = new TunnelEnvironment();
      this.obstacles = new ObstacleManager(this.tunnel);
      this.player = new PlayerVehicle(LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.78);

      this.speed = TUNNEL_CONFIG.baseSpeed;
      this.level = 1;
      this.distance = 0;
      this.targetDistance = 1000;
      this.score = 0;
      this.timeRemaining = 60;
      this.health = 100;
      this.shakeTimer = 0;
      this.sparks = [];
      this.state = GAME_STATES.START;
      this.overlayAlpha = 1;
      this.lastTime = 0;
      this.rafId = null;

      this._resize = this._resize.bind(this);
      this._loop = this._loop.bind(this);
      this._onKeyControl = this._onKeyControl.bind(this);

      window.addEventListener("resize", this._resize);
      window.addEventListener("keydown", this._onKeyControl);
      if (this.btnLevel1) {
        this.btnLevel1.addEventListener("click", () => this.reset(1, true));
      }
      if (this.btnLevel2) {
        this.btnLevel2.addEventListener("click", () => this.reset(2, true));
      }
      if (this.btnRestart) {
        this.btnRestart.addEventListener("click", () => this.reset(this.level, true));
      }
      canvas.addEventListener("pointerdown", () => {
        this.sound.init();
        if (this.state === GAME_STATES.START || this.state === GAME_STATES.PAUSED) {
          this.setState(GAME_STATES.PLAYING);
        } else if (this.state === GAME_STATES.GAMEOVER) {
          this.reset(this.level);
        } else if (this.state === GAME_STATES.VICTORY) {
          this.reset(this.level === 1 ? 2 : 1);
        }
      });
      this._resize();
    }

    setState(nextState) {
      this.state = nextState;
    }

    _onKeyControl(event) {
      this.sound.init();
      if (event.code === "KeyP" || event.code === "Escape") {
        if (this.state === GAME_STATES.PLAYING) {
          this.setState(GAME_STATES.PAUSED);
        } else if (this.state === GAME_STATES.PAUSED) {
          this.setState(GAME_STATES.PLAYING);
        }
        return;
      }

      if (event.code === "Space" || event.code === "Enter") {
        if (this.state === GAME_STATES.START || this.state === GAME_STATES.PAUSED) {
          this.setState(GAME_STATES.PLAYING);
        } else if (this.state === GAME_STATES.GAMEOVER) {
          this.reset(this.level);
        } else if (this.state === GAME_STATES.VICTORY) {
          this.reset(this.level === 1 ? 2 : 1);
        }
      }
    }

    reset(nextLevel = this.level, resetScore = nextLevel === 1) {
      this.level = nextLevel;
      this.tunnel.setLevel(nextLevel);
      this.speed = TUNNEL_CONFIG.baseSpeed;
      this.distance = 0;
      this.targetDistance = nextLevel === 2 ? 1800 : 1000;
      if (resetScore) {
        this.score = 0;
      }
      this.timeRemaining = nextLevel === 2 ? 75 : 60;
      this.health = 100;
      this.shakeTimer = 0;
      this.sparks = [];
      this.setState(GAME_STATES.PLAYING);
      this.player.x = LOGICAL_WIDTH * 0.5;
      this.player.vx = 0;
      this.player.tilt = 0;
      this.player.damageTimer = 0;
      this.obstacles.reset();

      if (this.btnLevel1) this.btnLevel1.classList.toggle("active", nextLevel === 1);
      if (this.btnLevel2) this.btnLevel2.classList.toggle("active", nextLevel === 2);
    }

    _spawnSparks(x, y, count, color) {
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const spd = 90 + Math.random() * 260;
        this.sparks.push({
          x,
          y,
          vx: Math.cos(angle) * spd,
          vy: Math.sin(angle) * spd,
          life: 0.35 + Math.random() * 0.25,
          maxLife: 0.6,
          color,
        });
      }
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
      // Smoothly transition overlay opacity for non-playing states
      const targetAlpha = this.state === GAME_STATES.PLAYING ? 0 : 1;
      this.overlayAlpha += (targetAlpha - this.overlayAlpha) * Math.min(1, 8 * dt);

      if (this.state !== GAME_STATES.PLAYING) {
        this.sound.updateEngine(false, 0);
        return;
      }

      const throttle = this.input.throttle;
      // Cruise speed rises gently with distance while staying balanced with visibility
      const progress = Math.min(1, this.distance / 3000);
      const cruiseSpeed = TUNNEL_CONFIG.baseSpeed + progress * 140;

      if (throttle > 0) {
        this.speed += (TUNNEL_CONFIG.maxSpeed - this.speed) * Math.min(1, TUNNEL_CONFIG.accelLerp * dt);
      } else if (throttle < 0) {
        this.speed += (TUNNEL_CONFIG.minSpeed - this.speed) * Math.min(1, TUNNEL_CONFIG.brakeLerp * dt);
      } else {
        this.speed += (cruiseSpeed - this.speed) * Math.min(1, TUNNEL_CONFIG.coastLerp * dt);
      }

      this.speed = Math.max(TUNNEL_CONFIG.minSpeed, Math.min(TUNNEL_CONFIG.maxSpeed, this.speed));
      this.distance += (this.speed * dt) / 10;
      this.score += dt * 15 * (0.5 + (this.speed / TUNNEL_CONFIG.baseSpeed) * 0.5);
      this.timeRemaining = Math.max(0, this.timeRemaining - dt);
      if (this.distance >= this.targetDistance) {
        this.distance = this.targetDistance;
        this.sound.playVictory();
        this.setState(GAME_STATES.VICTORY);
      } else if (this.timeRemaining <= 0) {
        this.setState(GAME_STATES.GAMEOVER);
      }

      const speedRatio =
        (this.speed - TUNNEL_CONFIG.minSpeed) /
        (TUNNEL_CONFIG.maxSpeed - TUNNEL_CONFIG.minSpeed);

      const prevWarning = this.tunnel.warningTimer;
      this.tunnel.update(dt, this.speed);
      if (prevWarning <= 0 && this.tunnel.warningTimer > 0) {
        this.sound.playWarning();
      }
      this.sound.updateEngine(true, speedRatio);
      this.player.update(dt, this.input, this.tunnel.getPlayableBounds(), speedRatio);

      const { hitObs, dodged } = this.obstacles.update(dt, this.speed, this.player, this.distance);
      if (dodged > 0) {
        this.score += dodged * 50;
      }
      if (hitObs) {
        this.shakeTimer = hitObs.type === "barrier" ? 0.35 : 0.2;
        this.player.triggerDamage(0.85);
        this.speed = Math.max(TUNNEL_CONFIG.minSpeed, this.speed * 0.65);
        this._spawnSparks(
          this.player.x,
          this.player.y - this.player.height * 0.25,
          hitObs.type === "barrier" ? 26 : 16,
          hitObs.type === "barrier" ? "#f43f5e" : "#fbbf24"
        );

        if (hitObs.type === "barrier") {
          this.sound.playCollision(true);
          this.health = 0;
          this.setState(GAME_STATES.GAMEOVER);
        } else {
          this.health = Math.max(0, this.health - 34);
          this.sound.playCollision(this.health <= 0);
          if (this.health <= 0) {
            this.setState(GAME_STATES.GAMEOVER);
          }
        }
      }

      if (this.shakeTimer > 0) {
        this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      }

      for (const s of this.sparks) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.life -= dt;
      }
      this.sparks = this.sparks.filter((s) => s.life > 0);

      if (this.hudScore) {
        this.hudScore.textContent = `${Math.floor(this.score)}`;
      }
      if (this.hudSpeed) {
        this.hudSpeed.textContent = `${Math.round(this.speed * 0.35)} km/h`;
      }
      if (this.hudHealth) {
        this.hudHealth.textContent = `${this.health}%`;
        this.hudHealth.classList.toggle("low-health", this.health <= 34);
      }
      if (this.hudDistance) {
        this.hudDistance.textContent = `${Math.floor(this.distance)} m`;
      }
      if (this.hudTime) {
        this.hudTime.textContent = `${Math.ceil(this.timeRemaining)}s`;
        this.hudTime.classList.toggle("low-health", this.timeRemaining <= 10);
      }
    }

    render() {
      const ctx = this.ctx;
      const scaleX = this.canvas.width / LOGICAL_WIDTH;
      const scaleY = this.canvas.height / LOGICAL_HEIGHT;

      ctx.save();
      ctx.scale(scaleX, scaleY);

      if (this.shakeTimer > 0) {
        const mag = this.shakeTimer * 24;
        ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
      }

      this.tunnel.render(ctx);
      this.obstacles.render(ctx, this.player);

      const speedRatio =
        (this.speed - TUNNEL_CONFIG.minSpeed) /
        (TUNNEL_CONFIG.maxSpeed - TUNNEL_CONFIG.minSpeed);
      this.player.render(ctx, speedRatio);

      // Impact sparks
      for (const s of this.sparks) {
        ctx.globalAlpha = Math.max(0, s.life / s.maxLife);
        ctx.fillStyle = s.color;
        ctx.fillRect(s.x - 2, s.y - 2, 4, 4);
      }
      ctx.globalAlpha = 1;

      this.tunnel.renderAtmosphere(ctx, this.player);

      if (this.state === GAME_STATES.PLAYING) {
        this._renderTutorialPrompt(ctx);
      }

      if (this.overlayAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = this.overlayAlpha;
        ctx.fillStyle = "rgba(2, 4, 9, 0.8)";
        ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
        ctx.textAlign = "center";

        if (this.state === GAME_STATES.START) {
          ctx.fillStyle = "#38bdf8";
          ctx.font = "800 52px system-ui, sans-serif";
          ctx.fillText("TUNNEL RACER", LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.38);

          ctx.fillStyle = "#e2e8f0";
          ctx.font = "500 20px system-ui, sans-serif";
          ctx.fillText(
            "Steer: A / D or ← / →  •  Boost/Brake: W / S or ↑ / ↓  •  Pause: P / Esc",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.48
          );

          ctx.fillStyle = "#38bdf8";
          ctx.font = "600 20px system-ui, sans-serif";
          ctx.fillText(
            "Press Space / Enter or Click to Start",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.58
          );
        } else if (this.state === GAME_STATES.PAUSED) {
          ctx.fillStyle = "#38bdf8";
          ctx.font = "700 46px system-ui, sans-serif";
          ctx.fillText("PAUSED", LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.44);

          ctx.fillStyle = "#e2e8f0";
          ctx.font = "500 20px system-ui, sans-serif";
          ctx.fillText(
            "Press P / Esc, Space, or Click to Resume",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.54
          );
        } else if (this.state === GAME_STATES.VICTORY) {
          const isFinalVictory = this.level === 2;
          ctx.fillStyle = isFinalVictory ? "#fbbf24" : "#38bdf8";
          ctx.font = "700 46px system-ui, sans-serif";
          ctx.fillText(
            isFinalVictory ? "VICTORY! TUNNEL CONQUERED" : "LEVEL 1 COMPLETE",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.41
          );

          ctx.fillStyle = "#e2e8f0";
          ctx.font = "600 22px system-ui, sans-serif";
          ctx.fillText(
            `Final Score: ${Math.floor(this.score)}  •  Distance: ${Math.floor(this.distance)} m  •  Time Left: ${Math.ceil(this.timeRemaining)}s`,
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.5
          );

          ctx.fillStyle = isFinalVictory ? "#fbbf24" : "#38bdf8";
          ctx.font = "500 18px system-ui, sans-serif";
          ctx.fillText(
            isFinalVictory
              ? "Press Space / Enter or Click to Play Again"
              : "Press Space / Enter or Click for Level 2",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.58
          );
        } else if (this.state === GAME_STATES.GAMEOVER) {
          ctx.fillStyle = "#f43f5e";
          ctx.font = "700 48px system-ui, sans-serif";
          ctx.fillText(
            this.timeRemaining <= 0 ? "TIME UP" : "CRASHED",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.43
          );

          ctx.fillStyle = "#e2e8f0";
          ctx.font = "600 22px system-ui, sans-serif";
          ctx.fillText(
            `Score: ${Math.floor(this.score)}  •  Distance: ${Math.floor(this.distance)} m`,
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.51
          );

          ctx.fillStyle = "#38bdf8";
          ctx.font = "500 18px system-ui, sans-serif";
          ctx.fillText(
            "Press Space / Enter or Click to Restart",
            LOGICAL_WIDTH * 0.5,
            LOGICAL_HEIGHT * 0.59
          );
        }

        ctx.restore();
      }

      ctx.restore();
    }

    _renderTutorialPrompt(ctx) {
      let msg = "";
      if (this.level === 2) {
        if (this.distance < 220) {
          msg = "LEVEL 2: Narrow lanes & sharp S-curves! Stay inside the neon walls.";
        } else {
          return;
        }
      } else if (this.distance < 180) {
        msg = "LEVEL 1: Steer with A / D or ← / →. Stay inside the tunnel walls.";
      } else if (this.distance < 420) {
        msg = "WATCH THE LIGHTS: Bright tunnel sections & headlights reveal hazards.";
      } else if (this.distance < 700) {
        msg = "DODGE OBSTACLES: React quickly in dark zones. Target: 1000 m!";
      } else {
        msg = "FINAL STRETCH: Keep your speed up to finish Level 1!";
      }

      ctx.save();
      ctx.fillStyle = "rgba(5, 10, 20, 0.72)";
      ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(LOGICAL_WIDTH * 0.5 - 290, 74, 580, 34, 999);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#e0f2fe";
      ctx.font = "600 14px system-ui, sans-serif";
      ctx.fillText(msg, LOGICAL_WIDTH * 0.5, 91);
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
