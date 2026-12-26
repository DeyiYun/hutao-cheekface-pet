(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Default animation parameters (tuned to Ner_Default_Idle_1.mp4 ~2.7s loop)
  // ---------------------------------------------------------------------------
  const DEFAULT_PARAMS = {
    breathPeriod: 2.7,      // seconds per full breath cycle
    breathAmp: 0.018,       // vertical squash/stretch ratio (1.8%)
    headSwayDeg: 1.2,       // gentle head tilt angle in degrees
    headBobPx: 6.0,         // extra head vertical bobbing in PSD canvas px
    blinkInterval: 3.4,     // average seconds between blinks
    blinkDuration: 0.16,    // total blink close+open duration in seconds
    autoBlink: true,
    hairStiffness: 58,      // spring constant k
    hairDamping: 6.8,       // damping coefficient c
    swayGain: 1.0,          // multiplier for hair/cape/arm inertia
    hatBounce: 1.0,         // multiplier for hat spring bounce
    // Cheek pull physics
    maxPullDist: 240,       // max drag displacement in PSD canvas px
    deformRadius: 250,      // vertex deformation falloff radius in PSD px
    pullHeadTiltDeg: 4.5,   // head tilt angle at max horizontal pull
    faceFollowRatio: 0.28,  // eyes/mouth follow ratio (20%-35% sweet spot)
    reboundStiffness: 220,  // cheek rebound spring stiffness
    reboundDamping: 9.5,    // cheek rebound damping (under-damped for overshoot)
    reactionDuration: 2.5,  // seconds to stay in pull_end before returning to idle
    showHitbox: false,
    showShadow: true,
    showPivots: false,
  };

  // Elliptical cheek hitbox in original 2048x2048 PSD coordinates (left cheek only)
  // (centered directly on the left blush pixels extracted from 009_face.png)
  const CHEEK_HITBOXES = {
    left: { x: 774, y: 764, rx: 120, ry: 95 },
  };

  // Exact rig pivots in original 2048x2048 PSD coordinate space
  const RIG_PIVOTS = {
    foot: { x: 978, y: 1678 },               // bottom center of legs
    torso: { x: 978, y: 1255 },              // hip / waist anchor
    neck: { x: 985, y: 895 },                // head rotation & bob pivot
    back_cape: { x: 988, y: 1225 },
    arm_l: { x: 912, y: 955 },
    arm_r: { x: 1085, y: 955 },
    arm_l_touch_cheek: { x: 942, y: 942 },
    hair_back_twintail_l: { x: 816, y: 652 },
    hair_back_twintail_r: { x: 1112, y: 625 },
    hair_side_l: { x: 758, y: 564 },
    hair_side_r: { x: 1236, y: 478 },
    hat: { x: 990, y: 465 },
  };

  // Expression / state visibility mapping
  const STATE_LAYERS = {
    idle: {
      visible: ["eyes_normal", "eyesbrow_normal", "mouth_normal", "arm_l"],
      hidden: [
        "eyes_pull", "eyesbrow_pull", "mouth_pull",
        "eyes_angry", "eyesbrow_angry", "mouth_pout",
        "arm_l_touch_cheek",
      ],
    },
    pull: {
      visible: ["eyes_pull", "eyesbrow_pull", "mouth_pull", "arm_l"],
      hidden: [
        "eyes_normal", "eyesbrow_normal", "mouth_normal",
        "eyes_angry", "eyesbrow_angry", "mouth_pout",
        "arm_l_touch_cheek",
      ],
    },
    pull_end: {
      visible: ["eyes_angry", "eyesbrow_angry", "mouth_pout", "arm_l_touch_cheek"],
      hidden: [
        "eyes_normal", "eyesbrow_normal", "mouth_normal",
        "eyes_pull", "eyesbrow_pull", "mouth_pull",
        "arm_l",
      ],
    },
  };

  // ---------------------------------------------------------------------------
  // Spring-damper helper (1D critically/under-damped harmonic oscillator)
  // ---------------------------------------------------------------------------
  class Spring1D {
    constructor(value = 0) {
      this.x = value;
      this.v = 0;
    }

    step(target, stiffness, damping, dt) {
      const accel = stiffness * (target - this.x) - damping * this.v;
      this.v += accel * dt;
      this.x += this.v * dt;
      return this.x;
    }

    reset(value = 0) {
      this.x = value;
      this.v = 0;
    }
  }

  // Smooth ease-in-out sine wave mapping: returns [-1, 1]
  function easeInOutWave(phase) {
    const s = Math.sin(phase);
    // Slightly flatten peaks for soft breathing hold
    return s * (1 - 0.12 * s * s);
  }

  // ---------------------------------------------------------------------------
  // Runtime mode detection (Electron desktop pet vs Web / PWA)
  const desktopPet = window.desktopPet || null;
  const isDesktopMode = Boolean(desktopPet && desktopPet.isDesktop) ||
    new URLSearchParams(window.location.search).get("desktop") === "1";

  let isDraggingWindow = false;
  let lastDragScreen = { x: 0, y: 0 };
  let petPositionLocked = false;
  let desktopDebugOpen = false;

  // Multi-ellipse silhouette check in original 2048x2048 PSD space
  // Used for click-through & body/feet window dragging
  const BODY_SILHOUETTE = [
    { x: 985, y: 615, rx: 325, ry: 315 },  // head + face + hat brim
    { x: 995, y: 370, rx: 360, ry: 185 },  // hat top + plum blossom
    { x: 985, y: 1090, rx: 215, ry: 220 }, // torso + arms
    { x: 978, y: 1455, rx: 175, ry: 235 }, // legs + feet
    { x: 645, y: 1040, rx: 175, ry: 390 }, // left twintail
    { x: 1310, y: 1000, rx: 190, ry: 390 }, // right twintail
  ];

  // Application State
  // ---------------------------------------------------------------------------
  const params = { ...DEFAULT_PARAMS };
  let currentState = "idle";
  let paused = false;
  let elapsed = 0;

  // Blink state
  let nextBlinkTimer = randomBlinkDelay();
  let blinkElapsed = -1; // >= 0 while blinking

  function randomBlinkDelay() {
    const jitter = 0.7 + Math.random() * 0.6; // ±30%
    return Math.max(0.6, params.blinkInterval * jitter);
  }

  function triggerBlink() {
    blinkElapsed = 0;
    nextBlinkTimer = randomBlinkDelay();
  }

  // Secondary spring states
  const springs = {
    headBob: new Spring1D(0),
    headAngle: new Spring1D(0),
    twintailL: new Spring1D(0),
    twintailR: new Spring1D(0),
    twintailLY: new Spring1D(0),
    twintailRY: new Spring1D(0),
    sideL: new Spring1D(0),
    sideR: new Spring1D(0),
    hatRot: new Spring1D(0),
    hatY: new Spring1D(0),
    cape: new Spring1D(0),
    armL: new Spring1D(0),
    armR: new Spring1D(0),
    // Cheek pull & release recoil springs
    pullX: new Spring1D(0),
    pullY: new Spring1D(0),
    recoil: new Spring1D(0),
  };

  // Cheek pull interaction state
  let isDraggingCheek = false;
  let activePointerId = null;
  let activeCheekKey = null;          // "left" | "right"
  let dragStartStage = { x: 0, y: 0 };
  let pullTarget = { x: 0, y: 0 };    // clamped target in PSD px
  let lastGrabFaceLocal = { x: 0, y: 0 };
  let reactionTimer = 0;              // countdown in pull_end before returning to idle

  // Face deformable mesh (PIXI.SimplePlane)
  let faceMesh = null;
  let faceBaseVerts = null;
  const FACE_MESH_SEGMENTS = 40;

  // Runtime references
  let app = null;
  let characterRoot = null;
  let shadowGraphic = null;
  let debugOverlay = null;
  let hitboxOverlay = null;
  let layersMeta = null;
  const spriteByName = new Map();
  const metaByName = new Map();

  // Keep track of current frame's head transform for accurate hit-testing
  let curHeadBob = 0;
  let curHeadAngle = 0;
  let curHeadPullX = 0;
  let curHeadPullY = 0;

  // Base fit transform
  let baseScale = 1;
  let baseCenterX = 0;
  let baseFootY = 0;

  // Eye blink base metrics
  let eyesNormalBaseY = 0;
  let eyesNormalPivotY = 0;
  let eyesBrowNormalBaseY = 0;

  // ---------------------------------------------------------------------------
  // Init PixiJS & load assets/layers.json
  // ---------------------------------------------------------------------------
  async function init() {
    const loadingEl = document.getElementById("loading-overlay");
    const errorEl = document.getElementById("error-overlay");
    const errorMsgEl = document.getElementById("error-message");
    const canvasWrap = document.getElementById("canvas-wrap");

    if (isDesktopMode) {
      document.documentElement.classList.add("desktop-mode");
      document.body.classList.add("desktop-mode");
    }

    // Register Service Worker for PWA installability (skip in file:// or Electron)
    if (!isDesktopMode && "serviceWorker" in navigator && window.location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }

    try {
      const resp = await fetch("assets/layers.json", { cache: "no-store" });
      if (!resp.ok) {
        throw new Error(`無法讀取 assets/layers.json (HTTP ${resp.status})`);
      }
      layersMeta = await resp.json();

      app = new PIXI.Application({
        resizeTo: canvasWrap,
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      });
      canvasWrap.appendChild(app.view);

      // Floor contact shadow (drawn below characterRoot)
      shadowGraphic = new PIXI.Graphics();
      app.stage.addChild(shadowGraphic);

      // Character root sits at foot anchor (RIG_PIVOTS.foot)
      characterRoot = new PIXI.Container();
      characterRoot.sortableChildren = true;
      app.stage.addChild(characterRoot);

      // Hitbox overlay (above character, below pivot debug)
      hitboxOverlay = new PIXI.Graphics();
      app.stage.addChild(hitboxOverlay);

      // Debug pivot overlay (on top of character)
      debugOverlay = new PIXI.Graphics();
      app.stage.addChild(debugOverlay);

      // Load all layer textures in parallel
      const sortedLayers = [...layersMeta.layers].sort((a, b) => a.zIndex - b.zIndex);
      await Promise.all(
        sortedLayers.map(async (layer) => {
          const tex = await PIXI.Assets.load(layer.file);
          tex.baseTexture.mipmap = PIXI.MIPMAP_MODES.ON;

          let displayObj;
          if (layer.name === "face") {
            // Convert face layer into a fine deformable mesh for mochi cheek pulling
            faceMesh = new PIXI.SimplePlane(tex, FACE_MESH_SEGMENTS, FACE_MESH_SEGMENTS);
            const posBuf = faceMesh.geometry.getBuffer("aVertexPosition");
            faceBaseVerts = new Float32Array(posBuf.data);
            // Offset mesh vertices so (0, 0) corresponds to neck pivot (same convention as Sprite)
            const ox = RIG_PIVOTS.neck.x - layer.x;
            const oy = RIG_PIVOTS.neck.y - layer.y;
            faceMesh.pivot.set(ox, oy);
            displayObj = faceMesh;
          } else {
            const sprite = new PIXI.Sprite(tex);
            const p = RIG_PIVOTS[layer.name];
            if (p) {
              sprite.pivot.set(p.x - layer.x, p.y - layer.y);
            } else {
              sprite.pivot.set(0, 0);
            }
            if (layer.name === "eyes_normal") {
              sprite.pivot.set(layer.width * 0.5, layer.height * 0.62);
              eyesNormalBaseY = layer.y + layer.height * 0.62;
              eyesNormalPivotY = layer.y + layer.height * 0.62;
            } else if (layer.name === "eyesbrow_normal") {
              eyesBrowNormalBaseY = layer.y;
            }
            displayObj = sprite;
          }

          displayObj.name = layer.name;
          displayObj.zIndex = layer.zIndex;
          displayObj.alpha = layer.effectiveOpacity;
          displayObj.visible = layer.effectiveVisible;

          characterRoot.addChild(displayObj);
          spriteByName.set(layer.name, displayObj);
          metaByName.set(layer.name, layer);
        })
      );

      // Apply initial state visibility
      setCharacterState("idle");

      // Compute responsive layout
      layoutStage();
      window.addEventListener("resize", layoutStage);

      // Wire Pointer Events for cheek pulling (mouse + touch)
      bindPointerEvents(app.view);

      // Wire UI
      bindUI();

      // Hide loader
      loadingEl.classList.add("hidden");

      // Animation loop
      let fpsAccum = 0;
      let fpsFrames = 0;
      const fpsEl = document.getElementById("hud-fps");

      app.ticker.add(() => {
        const rawDt = app.ticker.deltaMS / 1000;
        const dt = Math.min(rawDt, 0.05); // clamp to keep springs stable

        fpsAccum += rawDt;
        fpsFrames += 1;
        if (fpsAccum >= 0.45) {
          fpsEl.textContent = `${Math.round(fpsFrames / fpsAccum)} FPS`;
          fpsAccum = 0;
          fpsFrames = 0;
        }

        if (!paused) {
          updateAnimation(dt);
        }
        if (params.showHitbox) {
          drawHitboxes();
        } else if (hitboxOverlay) {
          hitboxOverlay.clear();
        }
        if (params.showPivots) {
          drawDebugPivots();
        } else if (debugOverlay) {
          debugOverlay.clear();
        }
      });
    } catch (err) {
      console.error(err);
      loadingEl.classList.add("hidden");
      errorMsgEl.textContent = err instanceof Error ? err.message : String(err);
      errorEl.classList.remove("hidden");
    }
  }

  // ---------------------------------------------------------------------------
  // Layout & Character Framing
  // ---------------------------------------------------------------------------
  function layoutStage() {
    if (!app || !characterRoot) return;
    const wrap = document.getElementById("canvas-wrap");
    const vw = (wrap && wrap.clientWidth) || window.innerWidth;
    const vh = (wrap && wrap.clientHeight) || window.innerHeight;
    if (app.screen.width !== vw || app.screen.height !== vh) {
      app.renderer.resize(vw, vh);
    }
    const panelEl = document.getElementById("debug-panel");
    const panelOpen = panelEl && !panelEl.classList.contains("collapsed") && (isDesktopMode || vw > 720);
    const rightReserve = panelOpen ? 312 : 0;
    const availW = Math.max(220, vw - rightReserve);

    // Character vertical span in PSD: hat top ~189 to feet bottom ~1678 (height ~1489px)
    const charHeight = 1520;
    const charWidth = 1220;
    const fillH = isDesktopMode ? 0.88 : 0.80;
    const fillW = isDesktopMode ? 0.86 : 0.78;
    baseScale = Math.min((vh * fillH) / charHeight, (availW * fillW) / charWidth);

    baseCenterX = availW * 0.5;
    baseFootY = isDesktopMode ? vh * 0.94 : vh * 0.90;

    characterRoot.position.set(baseCenterX, baseFootY);
    characterRoot.scale.set(baseScale, baseScale);

    drawShadow(1.0);
  }

  function drawShadow(scaleFactor) {
    if (!shadowGraphic) return;
    shadowGraphic.clear();
    if (!params.showShadow) return;

    const rx = 205 * baseScale * scaleFactor;
    const ry = 36 * baseScale * scaleFactor;
    shadowGraphic.beginFill(0x000000, 0.28);
    shadowGraphic.drawEllipse(baseCenterX, baseFootY - 6 * baseScale, rx, ry);
    shadowGraphic.endFill();
  }

  // ---------------------------------------------------------------------------
  // Transform helper: compute position in characterRoot-local space
  // ---------------------------------------------------------------------------
  function toRootLocal(psdX, psdY) {
    return {
      x: psdX - RIG_PIVOTS.foot.x,
      y: psdY - RIG_PIVOTS.foot.y,
    };
  }

  function rotateAround(px, py, ox, oy, angle) {
    const dx = px - ox;
    const dy = py - oy;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return {
      x: ox + dx * c - dy * s,
      y: oy + dx * s + dy * c,
    };
  }

  // Apply head bone transform to a sprite whose pivot is set at its PSD anchor
  function placeOnHeadBone(name, headOffsetY, headAngle, extraRot = 0, extraX = 0, extraY = 0, scaleX = 1, scaleY = 1) {
    const sprite = spriteByName.get(name);
    const meta = metaByName.get(name);
    if (!sprite || !meta) return;

    const pivotPSD = RIG_PIVOTS[name] || { x: meta.x, y: meta.y };
    const rotated = rotateAround(
      pivotPSD.x,
      pivotPSD.y,
      RIG_PIVOTS.neck.x,
      RIG_PIVOTS.neck.y,
      headAngle
    );
    const local = toRootLocal(rotated.x + extraX, rotated.y + headOffsetY + extraY);
    sprite.position.set(local.x, local.y);
    sprite.rotation = headAngle + extraRot;
    sprite.scale.set(scaleX, scaleY);
  }

  // ---------------------------------------------------------------------------
  // Coordinate conversion & Cheek Hit-testing
  // ---------------------------------------------------------------------------
  function stageToPSD(stageX, stageY) {
    const sx = characterRoot.scale.x || baseScale;
    const sy = characterRoot.scale.y || baseScale;
    return {
      x: (stageX - characterRoot.position.x) / sx + RIG_PIVOTS.foot.x,
      y: (stageY - characterRoot.position.y) / sy + RIG_PIVOTS.foot.y,
    };
  }

  function psdToStage(psdX, psdY) {
    const lx = psdX - RIG_PIVOTS.foot.x;
    const ly = psdY - RIG_PIVOTS.foot.y;
    return {
      x: characterRoot.position.x + lx * characterRoot.scale.x,
      y: characterRoot.position.y + ly * characterRoot.scale.y,
    };
  }

  function getTransformedCheekCenterPSD(key) {
    const hb = CHEEK_HITBOXES[key];
    const r = rotateAround(hb.x, hb.y, RIG_PIVOTS.neck.x, RIG_PIVOTS.neck.y, curHeadAngle);
    return {
      x: r.x + curHeadPullX,
      y: r.y + curHeadBob + curHeadPullY,
    };
  }

  function hitTestCheek(stageX, stageY) {
    const pt = stageToPSD(stageX, stageY);
    for (const key of Object.keys(CHEEK_HITBOXES)) {
      const hb = CHEEK_HITBOXES[key];
      const c = getTransformedCheekCenterPSD(key);
      const nx = (pt.x - c.x) / hb.rx;
      const ny = (pt.y - c.y) / hb.ry;
      if (nx * nx + ny * ny <= 1.0) {
        return key;
      }
    }
    return null;
  }

  // Soft rubbery clamp so dragging feels juicy and never tears the mesh
  function clampPullVector(dx, dy, maxDist) {
    const len = Math.hypot(dx, dy);
    if (len < 0.001) return { x: 0, y: 0 };
    // Linear up to ~55% of maxDist, smooth asymptotic curve approaching maxDist
    const scaled = maxDist * Math.tanh(len / (maxDist * 0.92));
    const factor = scaled / len;
    return { x: dx * factor, y: dy * factor };
  }

  function getPointerStagePos(e) {
    const rect = app.view.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  function hitTestBody(stageX, stageY) {
    const pt = stageToPSD(stageX, stageY);
    for (const e of BODY_SILHOUETTE) {
      const nx = (pt.x - e.x) / e.rx;
      const ny = (pt.y - e.y) / e.ry;
      if (nx * nx + ny * ny <= 1.0) return true;
    }
    return false;
  }

  function isPointerOverDebugPanel(target) {
    const panel = document.getElementById("debug-panel");
    return panel && !panel.classList.contains("collapsed") && panel.contains(target);
  }

  function bindPointerEvents(canvas) {
    canvas.style.touchAction = "none";

    // Prevent pinch-zoom & gesture bounce on iOS Safari PWA
    document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
    document.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false });

    // Electron desktop pet right-click context menu
    if (desktopPet) {
      canvas.addEventListener("contextmenu", (e) => {
        const pos = getPointerStagePos(e);
        if (hitTestCheek(pos.x, pos.y) || hitTestBody(pos.x, pos.y)) {
          e.preventDefault();
          desktopPet.showContextMenu();
        }
      });

      desktopPet.onDebugToggled((visible) => {
        desktopDebugOpen = visible;
        const panel = document.getElementById("debug-panel");
        document.body.classList.toggle("debug-open", visible);
        panel.classList.toggle("collapsed", !visible);
        setTimeout(layoutStage, 60);
      });

      desktopPet.onLockChanged((locked) => {
        petPositionLocked = locked;
      });

      desktopPet.onScaleChanged(() => {
        setTimeout(layoutStage, 60);
      });

      // Global click-through toggle on hover
      window.addEventListener("pointermove", (e) => {
        if (desktopDebugOpen || isDraggingCheek || isDraggingWindow) {
          desktopPet.setIgnoreMouse(false);
          return;
        }
        if (isPointerOverDebugPanel(e.target)) {
          desktopPet.setIgnoreMouse(false);
          return;
        }
        const pos = getPointerStagePos(e);
        const overPet = Boolean(hitTestCheek(pos.x, pos.y) || hitTestBody(pos.x, pos.y));
        desktopPet.setIgnoreMouse(!overPet);
      });
    }

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const pos = getPointerStagePos(e);
      const cheek = hitTestCheek(pos.x, pos.y);

      if (cheek) {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);

        // Immediately interrupt any pull_end reaction and start pulling!
        isDraggingCheek = true;
        activePointerId = e.pointerId;
        activeCheekKey = cheek;
        reactionTimer = 0;
        dragStartStage = pos;

        const faceMeta = metaByName.get("face");
        const ptPSD = stageToPSD(pos.x, pos.y);
        const unshiftedX = ptPSD.x - curHeadPullX;
        const unshiftedY = ptPSD.y - curHeadBob - curHeadPullY;
        const unrot = rotateAround(unshiftedX, unshiftedY, RIG_PIVOTS.neck.x, RIG_PIVOTS.neck.y, -curHeadAngle);
        lastGrabFaceLocal = {
          x: unrot.x - faceMeta.x,
          y: unrot.y - faceMeta.y,
        };

        pullTarget.x = 0;
        pullTarget.y = 0;
        setCharacterState("pull");
        canvas.style.cursor = "grabbing";
        if (desktopPet) desktopPet.setIgnoreMouse(false);
        return;
      }

      // Desktop pet: drag body/feet to reposition window (never conflicts with left cheek pull)
      if (desktopPet && !petPositionLocked && hitTestBody(pos.x, pos.y)) {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        isDraggingWindow = true;
        activePointerId = e.pointerId;
        lastDragScreen = { x: e.screenX, y: e.screenY };
        desktopPet.startDrag();
        canvas.style.cursor = "move";
        desktopPet.setIgnoreMouse(false);
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      const pos = getPointerStagePos(e);

      if (isDraggingWindow && e.pointerId === activePointerId) {
        e.preventDefault();
        const totalDx = e.screenX - lastDragScreen.x;
        const totalDy = e.screenY - lastDragScreen.y;
        if (desktopPet) {
          desktopPet.dragOffset(totalDx, totalDy);
        }
        return;
      }

      if (!isDraggingCheek || e.pointerId !== activePointerId) {
        if (e.pointerType === "mouse") {
          if (hitTestCheek(pos.x, pos.y)) {
            canvas.style.cursor = "grab";
          } else if (desktopPet && !petPositionLocked && hitTestBody(pos.x, pos.y)) {
            canvas.style.cursor = "move";
          } else {
            canvas.style.cursor = "default";
          }
        }
        return;
      }

      e.preventDefault();
      const rawDxPSD = (pos.x - dragStartStage.x) / (baseScale || 1);
      const rawDyPSD = (pos.y - dragStartStage.y) / (baseScale || 1);
      const clamped = clampPullVector(rawDxPSD, rawDyPSD, params.maxPullDist);
      pullTarget.x = clamped.x;
      pullTarget.y = clamped.y;
    });

    const releasePull = (e) => {
      if (isDraggingWindow && e.pointerId === activePointerId) {
        if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
          try { canvas.releasePointerCapture(e.pointerId); } catch {}
        }
        isDraggingWindow = false;
        activePointerId = null;
        if (desktopPet) desktopPet.endDrag();
        canvas.style.cursor = "default";
        return;
      }

      if (!isDraggingCheek || e.pointerId !== activePointerId) return;
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
        try { canvas.releasePointerCapture(e.pointerId); } catch {}
      }

      isDraggingCheek = false;
      activePointerId = null;
      pullTarget.x = 0;
      pullTarget.y = 0;

      // Trigger juicy body recoil impulse and switch to pull_end reaction
      springs.recoil.v = 11.5;
      reactionTimer = params.reactionDuration;
      setCharacterState("pull_end");
      canvas.style.cursor = "default";
    };

    canvas.addEventListener("pointerup", releasePull);
    canvas.addEventListener("pointercancel", releasePull);
  }

  // ---------------------------------------------------------------------------
  // Mochi / Teardrop Cheek Mesh Deformation
  // ---------------------------------------------------------------------------
  function deformFaceMesh(dx, dy) {
    if (!faceMesh || !faceBaseVerts) return;
    const posBuf = faceMesh.geometry.getBuffer("aVertexPosition");
    const data = posBuf.data;
    const pullLen = Math.hypot(dx, dy);

    if (pullLen < 0.05) {
      data.set(faceBaseVerts);
      posBuf.update();
      return;
    }

    const radius = Math.max(60, params.deformRadius);
    const invR2 = 1 / (radius * radius);
    const ux = dx / pullLen;
    const uy = dy / pullLen;
    // Perpendicular vector for mochi neck pinch
    const px = -uy;
    const py = ux;
    const pullRatio = Math.min(1, pullLen / Math.max(1, params.maxPullDist));

    const gx = lastGrabFaceLocal.x;
    const gy = lastGrabFaceLocal.y;
    const faceW = metaByName.get("face").width;
    const faceH = metaByName.get("face").height;
    // Softly pin far center/top forehead so the whole skull never slides off
    const anchorX = faceW * 0.5;
    const anchorY = faceH * 0.25;

    for (let i = 0; i < data.length; i += 2) {
      const bx = faceBaseVerts[i];
      const by = faceBaseVerts[i + 1];

      const rx = bx - gx;
      const ry = by - gy;
      const d2 = rx * rx + ry * ry;

      if (d2 >= radius * radius) {
        data[i] = bx;
        data[i + 1] = by;
        continue;
      }

      const t2 = d2 * invR2;
      // C1-smooth bell falloff (1 - t^2)^2 gives rounded teardrop contour
      const oneMinus = 1 - t2;
      let w = oneMinus * oneMinus;

      // Extra soft damping near upper forehead so eyes/bangs line stays crisp
      const dyAnchor = by - anchorY;
      if (dyAnchor < 140) {
        const topGuard = Math.max(0.15, Math.min(1, (dyAnchor + 40) / 180));
        w *= topGuard;
      }

      // Subtle mochi neck pinch perpendicular to pull axis (strongest mid-stretch)
      const t = Math.sqrt(t2);
      const side = rx * px + ry * py;
      const pinchBand = Math.sin(Math.min(1, t * 1.15) * Math.PI); // peaks near mid-cheek
      const pinch = side * pinchBand * 0.26 * pullRatio * (1 - Math.abs(bx - anchorX) / faceW * 0.25);

      data[i] = bx + dx * w - px * pinch;
      data[i + 1] = by + dy * w - py * pinch;
    }

    posBuf.update();
  }

  // ---------------------------------------------------------------------------
  // Per-frame Animation Update
  // ---------------------------------------------------------------------------
  function updateAnimation(dt) {
    elapsed += dt;

    // 0. Reaction timer: smoothly return from pull_end -> idle
    if (currentState === "pull_end" && !isDraggingCheek && reactionTimer > 0) {
      reactionTimer -= dt;
      if (reactionTimer <= 0) {
        reactionTimer = 0;
        setCharacterState("idle");
      }
    }

    // 1. Update cheek pull / rebound spring
    const pullStiff = isDraggingCheek ? 420 : params.reboundStiffness;
    const pullDamp = isDraggingCheek ? 26 : params.reboundDamping;
    const px = springs.pullX.step(pullTarget.x, pullStiff, pullDamp, dt);
    const py = springs.pullY.step(pullTarget.y, pullStiff, pullDamp, dt);
    const recoil = springs.recoil.step(0, 190, 10.5, dt);

    // 2. Breathing phase (smooth ease-in-out cycle)
    const omega = (Math.PI * 2) / Math.max(0.5, params.breathPeriod);
    const breathPhase = elapsed * omega;
    const breath = easeInOutWave(breathPhase);                 // [-1, 1]
    const swayPhase = breathPhase * 0.5 + 0.35;                // slower organic sway
    const swayWave = Math.sin(swayPhase);

    // 3. Root breathing squash & stretch + brief release recoil bounce
    const amp = params.breathAmp;
    const recoilSquash = recoil * 0.032;
    const rootScaleY = 1 - breath * amp - recoilSquash;
    const rootScaleX = 1 + breath * amp * 0.42 + recoilSquash * 0.65;
    characterRoot.position.set(baseCenterX, baseFootY);
    characterRoot.scale.set(baseScale * rootScaleX, baseScale * rootScaleY);
    drawShadow(1 + (breath * amp + recoilSquash) * 2.0);

    // 4. Head motion + cheek-pull coupling (head tilts & shifts gently toward pull)
    const maxP = Math.max(1, params.maxPullDist);
    const pullTiltRad = (params.pullHeadTiltDeg * Math.PI) / 180;
    const headPullX = px * 0.11;
    const headPullY = py * 0.075;
    const headPullAngle = (px / maxP) * pullTiltRad;

    const headDegRad = (params.headSwayDeg * Math.PI) / 180;
    const targetHeadBob = easeInOutWave(breathPhase - 0.32) * params.headBobPx;
    const targetHeadAngle = swayWave * headDegRad + Math.sin(breathPhase - 0.25) * headDegRad * 0.28 + headPullAngle;

    const headBob = springs.headBob.step(targetHeadBob, 95, 11.5, dt);
    const headAngle = springs.headAngle.step(targetHeadAngle, 85, 10.2, dt);

    // Cache for accurate hit-testing
    curHeadBob = headBob;
    curHeadAngle = headAngle;
    curHeadPullX = headPullX;
    curHeadPullY = headPullY;

    // 5. Secondary spring-damper physics for hair, twintails, hat, cape & arms
    const k = params.hairStiffness;
    const c = params.hairDamping;
    const gain = params.swayGain;
    const headAngVel = springs.headAngle.v;
    const headBobVel = springs.headBob.v;

    const ttTargetL = (-headAngle * 0.68 - headAngVel * 0.085 + Math.sin(breathPhase - 0.8) * 0.022) * gain;
    const ttTargetR = (-headAngle * 0.68 - headAngVel * 0.085 + Math.sin(breathPhase - 1.1) * 0.024) * gain;
    const ttRotL = springs.twintailL.step(ttTargetL, k * 0.62, c * 0.72, dt);
    const ttRotR = springs.twintailR.step(ttTargetR, k * 0.58, c * 0.70, dt);

    const ttYTargetL = (headBob * 0.38 - headBobVel * 0.025 + Math.sin(breathPhase - 0.95) * 4.5) * gain;
    const ttYTargetR = (headBob * 0.40 - headBobVel * 0.028 + Math.sin(breathPhase - 1.2) * 4.8) * gain;
    const ttYL = springs.twintailLY.step(ttYTargetL, k * 0.75, c * 0.82, dt);
    const ttYR = springs.twintailRY.step(ttYTargetR, k * 0.72, c * 0.80, dt);

    const sideTargetL = (-headAngle * 0.48 - headAngVel * 0.045 + Math.sin(breathPhase - 0.6) * 0.015) * gain;
    const sideTargetR = (-headAngle * 0.48 - headAngVel * 0.045 + Math.sin(breathPhase - 0.75) * 0.016) * gain;
    const sideRotL = springs.sideL.step(sideTargetL, k * 1.15, c * 1.05, dt);
    const sideRotR = springs.sideR.step(sideTargetR, k * 1.12, c * 1.02, dt);

    const hatGain = params.hatBounce;
    const hatRotTarget = (-headAngle * 0.30 - headAngVel * 0.032 + Math.sin(breathPhase - 0.45) * 0.009) * hatGain;
    const hatYTarget = (-headBobVel * 0.018 + Math.sin(breathPhase - 0.5) * 2.4 + recoil * 4.5) * hatGain;
    const hatRot = springs.hatRot.step(hatRotTarget, k * 1.35, c * 1.15, dt);
    const hatY = springs.hatY.step(hatYTarget, k * 1.4, c * 1.2, dt);

    // Body tiny counter-lean for balance during cheek pull
    const bodyCounterRot = -(px / maxP) * 0.024;
    const capeTarget = (Math.sin(breathPhase - 0.7) * 0.016 + swayWave * 0.008 - bodyCounterRot * 0.8) * gain;
    const capeRot = springs.cape.step(capeTarget, k * 0.85, c * 0.9, dt);

    const armTargetL = (breath * 0.022 + Math.sin(breathPhase - 0.4) * 0.009 + recoil * 0.05) * gain;
    const armTargetR = (-breath * 0.022 - Math.sin(breathPhase - 0.4) * 0.009 - recoil * 0.05) * gain;
    const armRotL = springs.armL.step(armTargetL, k * 1.05, c * 1.0, dt);
    const armRotR = springs.armR.step(armTargetR, k * 1.05, c * 1.0, dt);

    // 6. Apply transforms in exact PSD layer space
    const legs = spriteByName.get("legs");
    const legsMeta = metaByName.get("legs");
    if (legs && legsMeta) {
      const p = toRootLocal(legsMeta.x, legsMeta.y);
      legs.position.set(p.x, p.y);
      legs.rotation = 0;
    }

    const cape = spriteByName.get("back_cape");
    if (cape) {
      const p = toRootLocal(RIG_PIVOTS.back_cape.x, RIG_PIVOTS.back_cape.y + breath * 2.0);
      cape.position.set(p.x, p.y);
      cape.rotation = capeRot;
    }

    const body = spriteByName.get("body");
    const bodyMeta = metaByName.get("body");
    if (body && bodyMeta) {
      const p = toRootLocal(bodyMeta.x - px * 0.018, bodyMeta.y + breath * 2.5);
      body.position.set(p.x, p.y);
      body.rotation = swayWave * headDegRad * 0.14 + bodyCounterRot;
    }

    const armL = spriteByName.get("arm_l");
    if (armL) {
      const p = toRootLocal(RIG_PIVOTS.arm_l.x - px * 0.015, RIG_PIVOTS.arm_l.y + breath * 3.0);
      armL.position.set(p.x, p.y);
      armL.rotation = armRotL;
    }
    const armR = spriteByName.get("arm_r");
    if (armR) {
      const p = toRootLocal(RIG_PIVOTS.arm_r.x - px * 0.015, RIG_PIVOTS.arm_r.y + breath * 3.0);
      armR.position.set(p.x, p.y);
      armR.rotation = armRotR;
    }
    const armTouch = spriteByName.get("arm_l_touch_cheek");
    if (armTouch) {
      const p = toRootLocal(
        RIG_PIVOTS.arm_l_touch_cheek.x + headPullX * 0.6,
        RIG_PIVOTS.arm_l_touch_cheek.y + headBob * 0.65 + breath * 2.2 + recoil * 5.0
      );
      armTouch.position.set(p.x, p.y);
      armTouch.rotation = headAngle * 0.35 + Math.sin(elapsed * 8.0) * 0.01;
    }

    // Back twintails follow head + spring swing
    placeOnHeadBone("hair_back_twintail_l", headBob + headPullY, headAngle, ttRotL, headPullX, ttYL, 1, 1 + ttYL * 0.0012);
    placeOnHeadBone("hair_back_twintail_r", headBob + headPullY, headAngle, ttRotR, headPullX, ttYR, 1, 1 + ttYR * 0.0012);
    const ttLSprite = spriteByName.get("hair_back_twintail_l");
    const ttRSprite = spriteByName.get("hair_back_twintail_r");
    if (ttLSprite) ttLSprite.skew.x = ttRotL * 0.25;
    if (ttRSprite) ttRSprite.skew.x = ttRotR * 0.25;

    // Deformable face mesh sits at neck pivot + head pull offset
    if (faceMesh) {
      const p = toRootLocal(RIG_PIVOTS.neck.x + headPullX, RIG_PIVOTS.neck.y + headBob + headPullY);
      faceMesh.position.set(p.x, p.y);
      faceMesh.rotation = headAngle;
      deformFaceMesh(px * 0.90, py * 0.90);
    }

    // Hair & hat follow head bone
    placeOnHeadBone("hair_front", headBob + headPullY, headAngle, 0, headPullX, 0);
    placeOnHeadBone("hair_side_l", headBob + headPullY, headAngle, sideRotL, headPullX + px * 0.08, py * 0.05);
    placeOnHeadBone("hair_side_r", headBob + headPullY, headAngle, sideRotR, headPullX + px * 0.08, py * 0.05);
    placeOnHeadBone("hat", headBob + headPullY, headAngle, hatRot, headPullX, hatY);

    const slSprite = spriteByName.get("hair_side_l");
    const srSprite = spriteByName.get("hair_side_r");
    if (slSprite) slSprite.skew.x = sideRotL * 0.18;
    if (srSprite) srSprite.skew.x = sideRotR * 0.18;

    // Facial features follow only ~20%-35% of cheek pull displacement (cute elastic tug!)
    const fFollow = params.faceFollowRatio;
    const featPullX = px * fFollow + headPullX * 0.35;
    const featPullY = py * fFollow + headPullY * 0.35;

    placeOnHeadBone("mouth_normal", headBob + headPullY, headAngle, 0, featPullX * 0.9, featPullY * 0.85);
    placeOnHeadBone("mouth_pull", headBob + headPullY, headAngle, headPullAngle * 0.25, featPullX * 1.15, featPullY * 0.95);
    placeOnHeadBone("mouth_pout", headBob + headPullY, headAngle, 0, featPullX * 0.85, featPullY * 0.8);
    placeOnHeadBone("eyes_pull", headBob + headPullY, headAngle, headPullAngle * 0.15, featPullX * 0.82, featPullY * 0.72);
    placeOnHeadBone("eyesbrow_pull", headBob + headPullY, headAngle, headPullAngle * 0.15, featPullX * 0.70, featPullY * 0.62);
    placeOnHeadBone("eyes_angry", headBob + headPullY, headAngle, 0, featPullX * 0.65, featPullY * 0.55);
    placeOnHeadBone("eyesbrow_angry", headBob + headPullY, headAngle, 0, featPullX * 0.55, featPullY * 0.48);

    // 7. Natural Blink animation (only during idle, paused during pull & pull_end)
    let blinkAmount = 0;
    if (currentState === "idle") {
      if (params.autoBlink && blinkElapsed < 0) {
        nextBlinkTimer -= dt;
        if (nextBlinkTimer <= 0) {
          triggerBlink();
        }
      }
      if (blinkElapsed >= 0) {
        blinkElapsed += dt;
        const dur = Math.max(0.06, params.blinkDuration);
        const t = blinkElapsed / dur;
        if (t >= 1) {
          blinkElapsed = -1;
          blinkAmount = 0;
        } else if (t < 0.4) {
          const p = t / 0.4;
          blinkAmount = p * p * (3 - 2 * p);
        } else {
          const p = (t - 0.4) / 0.6;
          blinkAmount = 1 - p * p * (3 - 2 * p);
        }
      }
    } else {
      blinkElapsed = -1;
      blinkAmount = 0;
    }

    const eyesNorm = spriteByName.get("eyes_normal");
    const eyesMeta = metaByName.get("eyes_normal");
    if (eyesNorm && eyesMeta) {
      const eyeAnchorX = eyesMeta.x + eyesMeta.width * 0.5;
      const eyeAnchorY = eyesNormalPivotY;
      const rotated = rotateAround(eyeAnchorX, eyeAnchorY, RIG_PIVOTS.neck.x, RIG_PIVOTS.neck.y, headAngle);
      const local = toRootLocal(rotated.x + featPullX * 0.75, rotated.y + headBob + headPullY + featPullY * 0.65);
      eyesNorm.position.set(local.x, local.y);
      eyesNorm.rotation = headAngle;
      eyesNorm.scale.set(1 + blinkAmount * 0.03, 1 - blinkAmount * 0.92);
    }

    const browNorm = spriteByName.get("eyesbrow_normal");
    const browMeta = metaByName.get("eyesbrow_normal");
    if (browNorm && browMeta) {
      const dipY = blinkAmount * 5.0;
      const rotated = rotateAround(browMeta.x, eyesBrowNormalBaseY + dipY, RIG_PIVOTS.neck.x, RIG_PIVOTS.neck.y, headAngle);
      const local = toRootLocal(rotated.x + featPullX * 0.65, rotated.y + headBob + headPullY + featPullY * 0.55);
      browNorm.position.set(local.x, local.y);
      browNorm.rotation = headAngle;
    }
  }

  // ---------------------------------------------------------------------------
  // State Switching (idle / pull / pull_end)
  // ---------------------------------------------------------------------------
  function setCharacterState(nextState) {
    if (!STATE_LAYERS[nextState]) return;
    currentState = nextState;

    const cfg = STATE_LAYERS[nextState];
    cfg.visible.forEach((name) => {
      const s = spriteByName.get(name);
      if (s) s.visible = true;
    });
    cfg.hidden.forEach((name) => {
      const s = spriteByName.get(name);
      if (s) s.visible = false;
    });

    // Update UI
    const hudState = document.getElementById("hud-state-label");
    if (hudState) hudState.textContent = nextState;

    document.querySelectorAll(".state-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.state === nextState);
    });
  }

  // ---------------------------------------------------------------------------
  // Cheek Hitbox Overlay
  // ---------------------------------------------------------------------------
  function drawHitboxes() {
    if (!hitboxOverlay || !characterRoot) return;
    hitboxOverlay.clear();
    const sx = characterRoot.scale.x;
    const sy = characterRoot.scale.y;

    for (const [key, hb] of Object.entries(CHEEK_HITBOXES)) {
      const cPSD = getTransformedCheekCenterPSD(key);
      const p = psdToStage(cPSD.x, cPSD.y);
      const isActive = isDraggingCheek && activeCheekKey === key;
      const color = isActive ? 0xff4d6d : 0x52e5ff;
      hitboxOverlay.lineStyle(2, color, isActive ? 0.95 : 0.78);
      hitboxOverlay.beginFill(color, isActive ? 0.28 : 0.14);
      hitboxOverlay.drawEllipse(p.x, p.y, hb.rx * sx, hb.ry * sy);
      hitboxOverlay.endFill();

      // Center crosshair dot
      hitboxOverlay.beginFill(color, 0.95);
      hitboxOverlay.drawCircle(p.x, p.y, 4);
      hitboxOverlay.endFill();
    }
  }

  // ---------------------------------------------------------------------------
  // Debug Pivot Overlay
  // ---------------------------------------------------------------------------
  function drawDebugPivots() {
    if (!debugOverlay || !characterRoot) return;
    debugOverlay.clear();

    const toStage = (psdX, psdY) => {
      const lx = psdX - RIG_PIVOTS.foot.x;
      const ly = psdY - RIG_PIVOTS.foot.y;
      return {
        x: characterRoot.position.x + lx * characterRoot.scale.x,
        y: characterRoot.position.y + ly * characterRoot.scale.y,
      };
    };

    // Draw subtle skeleton connector lines
    const links = [
      ["foot", "torso"],
      ["torso", "neck"],
      ["neck", "hat"],
      ["neck", "hair_back_twintail_l"],
      ["neck", "hair_back_twintail_r"],
      ["neck", "hair_side_l"],
      ["neck", "hair_side_r"],
      ["torso", "arm_l"],
      ["torso", "arm_r"],
    ];
    debugOverlay.lineStyle(1.5, 0xf1c35b, 0.55);
    links.forEach(([a, b]) => {
      const pa = toStage(RIG_PIVOTS[a].x, RIG_PIVOTS[a].y);
      const pb = toStage(RIG_PIVOTS[b].x, RIG_PIVOTS[b].y);
      debugOverlay.moveTo(pa.x, pa.y);
      debugOverlay.lineTo(pb.x, pb.y);
    });

    // Draw pivot dots
    Object.entries(RIG_PIVOTS).forEach(([key, pt]) => {
      const p = toStage(pt.x, pt.y);
      const color = key === "foot" ? 0x4de38f : key === "neck" ? 0xff6b57 : 0xf1c35b;
      debugOverlay.lineStyle(1.5, 0x000000, 0.75);
      debugOverlay.beginFill(color, 0.95);
      debugOverlay.drawCircle(p.x, p.y, key === "foot" || key === "neck" ? 6 : 4);
      debugOverlay.endFill();
    });
  }

  // ---------------------------------------------------------------------------
  // UI Binding
  // ---------------------------------------------------------------------------
  function bindUI() {
    const panel = document.getElementById("debug-panel");
    const toggleBtn = document.getElementById("panel-toggle");

    toggleBtn.addEventListener("click", () => {
      panel.classList.toggle("collapsed");
      // Smoothly re-center character
      setTimeout(layoutStage, 290);
    });

    // State buttons
    document.querySelectorAll(".state-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setCharacterState(btn.dataset.state);
      });
    });

    // Background mode buttons
    document.querySelectorAll(".bg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.body.dataset.bg = btn.dataset.bg;
        document.querySelectorAll(".bg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });

    // Slider specs
    const sliders = [
      { id: "breathPeriod", fmt: (v) => `${v.toFixed(2)} s` },
      { id: "breathAmp", fmt: (v) => `${(v * 100).toFixed(1)} %` },
      { id: "headSwayDeg", fmt: (v) => `${v.toFixed(2)}°` },
      { id: "headBobPx", fmt: (v) => `${v.toFixed(1)} px` },
      { id: "blinkInterval", fmt: (v) => `${v.toFixed(1)} s` },
      { id: "blinkDuration", fmt: (v) => `${v.toFixed(2)} s` },
      { id: "hairStiffness", fmt: (v) => `${Math.round(v)}` },
      { id: "hairDamping", fmt: (v) => `${v.toFixed(1)}` },
      { id: "swayGain", fmt: (v) => `${v.toFixed(2)}×` },
      { id: "hatBounce", fmt: (v) => `${v.toFixed(2)}×` },
      // Cheek pull sliders
      { id: "maxPullDist", fmt: (v) => `${Math.round(v)} px` },
      { id: "deformRadius", fmt: (v) => `${Math.round(v)} px` },
      { id: "pullHeadTiltDeg", fmt: (v) => `${v.toFixed(1)}°` },
      { id: "faceFollowRatio", fmt: (v) => `${Math.round(v * 100)} %` },
      { id: "reboundStiffness", fmt: (v) => `${Math.round(v)}` },
      { id: "reboundDamping", fmt: (v) => `${v.toFixed(1)}` },
      { id: "reactionDuration", fmt: (v) => `${v.toFixed(1)} s` },
    ];

    const syncSliderUI = () => {
      sliders.forEach(({ id, fmt }) => {
        const input = document.getElementById(`ctrl-${id}`);
        const output = document.getElementById(`val-${id}`);
        if (input) input.value = params[id];
        if (output) output.textContent = fmt(params[id]);
      });
      document.getElementById("ctrl-autoBlink").checked = params.autoBlink;
      document.getElementById("ctrl-showHitbox").checked = params.showHitbox;
      document.getElementById("ctrl-showShadow").checked = params.showShadow;
      document.getElementById("ctrl-showPivots").checked = params.showPivots;
      drawShadow(1.0);
    };

    sliders.forEach(({ id, fmt }) => {
      const input = document.getElementById(`ctrl-${id}`);
      const output = document.getElementById(`val-${id}`);
      input.addEventListener("input", () => {
        params[id] = parseFloat(input.value);
        output.textContent = fmt(params[id]);
      });
    });

    document.getElementById("ctrl-autoBlink").addEventListener("change", (e) => {
      params.autoBlink = e.target.checked;
    });
    document.getElementById("ctrl-showHitbox").addEventListener("change", (e) => {
      params.showHitbox = e.target.checked;
    });
    document.getElementById("ctrl-showShadow").addEventListener("change", (e) => {
      params.showShadow = e.target.checked;
      drawShadow(1.0);
    });
    document.getElementById("ctrl-showPivots").addEventListener("change", (e) => {
      params.showPivots = e.target.checked;
    });

    // Quick action buttons
    document.getElementById("btn-blink").addEventListener("click", () => {
      if (currentState !== "idle") setCharacterState("idle");
      triggerBlink();
    });

    document.getElementById("btn-pause").addEventListener("click", (e) => {
      paused = !paused;
      e.currentTarget.textContent = paused ? "繼續播放" : "暫停 / 繼續";
    });

    document.getElementById("btn-reset").addEventListener("click", () => {
      Object.assign(params, DEFAULT_PARAMS);
      syncSliderUI();
    });

    const toast = document.getElementById("copy-toast");
    const showToast = (msg) => {
      toast.textContent = msg;
      toast.classList.remove("hidden");
      setTimeout(() => toast.classList.add("hidden"), 2200);
    };

    document.getElementById("btn-export").addEventListener("click", () => {
      const jsonText = JSON.stringify(params, null, 2);
      const blob = new Blob([jsonText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "hutao_idle_pull_params.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("已匯出 hutao_idle_pull_params.json！");
    });

    document.getElementById("btn-copy").addEventListener("click", async () => {
      const jsonText = JSON.stringify(params, null, 2);
      try {
        await navigator.clipboard.writeText(jsonText);
        showToast("已複製目前參數 JSON！");
      } catch {
        console.log("Hutao Params:\n", jsonText);
        showToast("瀏覽器拒絕剪貼簿存取，已輸出至 Console");
      }
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT") return;
      if (e.key === "1") setCharacterState("idle");
      else if (e.key === "2") setCharacterState("pull");
      else if (e.key === "3") setCharacterState("pull_end");
      else if (e.code === "Space") {
        e.preventDefault();
        if (currentState === "idle") triggerBlink();
      }
    });

    syncSliderUI();
  }

  // Kick off on DOM ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
