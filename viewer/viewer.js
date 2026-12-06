/* World Viewer — renders chunk snapshots exported by the Rust bot. */
(() => {
  "use strict";

  const canvasHost = document.getElementById("viewport");
  const hud = {
    status: document.getElementById("hud-status"),
    coords: document.getElementById("hud-coords"),
    chunks: document.getElementById("hud-chunks"),
    blocks: document.getElementById("hud-blocks"),
    fps: document.getElementById("hud-fps"),
    updated: document.getElementById("hud-updated"),
    world: document.getElementById("hud-world"),
  };

  let scene, camera, renderer, worldGroup, botGroup, lineGroup;
  let lastUpdated = -1;
  let framed = false;
  let cutaway = true;
  let texturesEnabled = true;
  let firstPerson = false;
  let atlasTexture = null;
  const materialCache = new Map();
  let blockCount = 0;
  let frames = 0;
  let fpsTime = performance.now();
  let fps = 0;
  let yaw = 0.7;
  let pitch = -0.35;
  let flySpeed = 24;
  const keys = new Set();
  const clock = new THREE.Clock();
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);

  const BLOCK_COLORS = {
    "minecraft:air": null,
    "minecraft:stone": 0x7d8590,
    "minecraft:cobblestone": 0x6d737c,
    "minecraft:mossy_cobblestone": 0x5f7359,
    "minecraft:dirt": 0x7a5a3c,
    "minecraft:grass_block": 0x6ea24a,
    "minecraft:grass": 0x6ea24a,
    "minecraft:podzol": 0x5c432c,
    "minecraft:sand": 0xdac98f,
    "minecraft:sandstone": 0xd8c483,
    "minecraft:gravel": 0x8d8a84,
    "minecraft:bedrock": 0x24262c,
    "minecraft:coal_ore": 0x50545c,
    "minecraft:iron_ore": 0xb59a78,
    "minecraft:gold_ore": 0xd9ad55,
    "minecraft:diamond_ore": 0x5fc7c7,
    "minecraft:emerald_ore": 0x4fbf77,
    "minecraft:redstone_ore": 0xb85252,
    "minecraft:lapis_ore": 0x4b69bd,
    "minecraft:water": 0x3f78d6,
    "minecraft:lava": 0xe0742e,
    "minecraft:oak_log": 0x7a5b38,
    "minecraft:oak_planks": 0xb99764,
    "minecraft:oak_leaves": 0x4f913d,
    "minecraft:birch_log": 0xc7bd9d,
    "minecraft:birch_leaves": 0x8fb46b,
    "minecraft:spruce_log": 0x5a4530,
    "minecraft:spruce_leaves": 0x3e6b4f,
    "minecraft:glass": 0x9fd4e8,
    "minecraft:snow_block": 0xf2f6fb,
    "minecraft:snow": 0xf2f6fb,
    "minecraft:ice": 0x9ec9ef,
    "minecraft:netherrack": 0x8a3f42,
    "minecraft:nether_bricks": 0x5e3034,
    "minecraft:end_stone": 0xd6d1a5,
    "minecraft:bricks": 0x9b5a48,
    "minecraft:stone_bricks": 0x81858e,
    "minecraft:deepslate": 0x555a63,
  };

  function colorFor(name) {
    if (name in BLOCK_COLORS) return BLOCK_COLORS[name];
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
    const hue = Math.abs(hash % 360) / 360;
    return new THREE.Color().setHSL(hue, 0.42, 0.48).getHex();
  }

  function firstVariant(state) {
    if (!state) return null;
    if (state.variants) {
      const first = Object.values(state.variants)[0];
      return Array.isArray(first) ? first[0] : first;
    }
    if (state.multipart) {
      const part = state.multipart[0];
      const apply = part?.apply;
      return Array.isArray(apply) ? apply[0] : apply;
    }
    return null;
  }

  function textureForFace(model, element, face) {
    const direct = element.faces?.[face]?.texture;
    if (direct) return direct;
    const textures = model.textures || {};
    const alias = face === "up" ? "top" : face === "down" ? "bottom" : "side";
    const pick = textures[face] || textures[alias] || textures.all;
    if (Array.isArray(pick)) return pick[0]?.texture || pick[0];
    return pick;
  }

  const SKY_COLOR = 0x87ceeb;
  const HORIZON_COLOR = 0xb3d9f2;

  // Vertical gradient dome: deep sky blue up top, pale haze at the horizon.
  function makeSkyTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, "#5b9be8");
    grad.addColorStop(0.45, "#87ceeb");
    grad.addColorStop(0.72, "#b3d9f2");
    grad.addColorStop(1.0, "#d8ecfa");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 4, 256);
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }

  function tintFor(name, face, tintIndex) {
    if (tintIndex === undefined) return 0xffffff;
    if (name.includes("leaves") || name === "vine") return 0x5aa052;
    if (name === "water") return 0x4d7fd6;
    if (name.includes("grass") || name === "sugar_cane") return 0x7ebd5a;
    if (name.includes("redstone_wire")) return 0xff4b4b;
    return 0xffffff;
  }

  function materialsFor(name) {
    const key = `${texturesEnabled ? "tex" : "flat"}:${name}`;
    if (materialCache.has(key)) return materialCache.get(key);

    let materials = null;
    if (texturesEnabled && atlasTexture?.image && window.BLOCK_STATES) {
      const blockKey = name.replace(/^minecraft:/, "");
      const variant = firstVariant(window.BLOCK_STATES[blockKey]);
      const model = variant?.model;
      const element = model?.elements?.find(e => e.from && e.to && e.faces);
      if (element) {
        const order = ["east", "west", "up", "down", "south", "north"];
        materials = order.map(face => {
          const uv = textureForFace(model, element, face);
          if (!uv || !Number.isFinite(uv.u) || !Number.isFinite(uv.su)) return null;
          const tex = atlasTexture.clone();
          tex.flipY = true;
          tex.magFilter = THREE.NearestFilter;
          tex.minFilter = THREE.NearestMipmapNearestFilter;
          if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
          tex.offset.set(uv.u, uv.v);
          tex.repeat.set(uv.su, uv.sv);
          tex.needsUpdate = true;
          const material = new THREE.MeshLambertMaterial({
            map: tex,
            color: tintFor(name, face, element.faces?.[face]?.tintindex),
          });
          material.userData.cached = true;
          return material;
        });
        if (materials.some(m => !m)) materials = null;
      }
    }

    if (!materials) {
      const single = new THREE.MeshLambertMaterial({ color: colorFor(name) });
      single.userData.cached = true;
      materials = [single, single, single, single, single, single];
    }

    materialCache.set(key, materials);
    return materials;
  }

  function init() {
    atlasTexture = new THREE.TextureLoader().load("assets/textures.png", () => {
      materialCache.clear();
      lastUpdated = -1;
      loadSnapshot();
    });
    atlasTexture.flipY = true;
    atlasTexture.magFilter = THREE.NearestFilter;
    atlasTexture.minFilter = THREE.NearestMipmapNearestFilter;
    if ("colorSpace" in atlasTexture) atlasTexture.colorSpace = THREE.SRGBColorSpace;

    scene = new THREE.Scene();
    scene.background = makeSkyTexture();
    scene.fog = new THREE.Fog(HORIZON_COLOR, 140, 520);

    camera = new THREE.PerspectiveCamera(70, canvasHost.clientWidth / canvasHost.clientHeight, 0.1, 3000);
    camera.rotation.order = "YXZ";
    camera.position.set(0, 90, 90);

    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(canvasHost.clientWidth, canvasHost.clientHeight);
    canvasHost.appendChild(renderer.domElement);

    // Daylight: warm sun from above, cool sky fill from the dome, faint
    // ground bounce so block undersides are not pitch black.
    const sun = new THREE.DirectionalLight(0xfff3d6, 1.35);
    sun.position.set(80, 160, 60);
    scene.add(sun);
    scene.add(new THREE.HemisphereLight(0xbfd9ff, 0x5a4a3a, 0.55));
    scene.add(new THREE.AmbientLight(0xffffff, 0.22));

    const grid = new THREE.GridHelper(512, 32, 0x3b4a70, 0x1d2540);
    grid.position.y = -0.5;
    scene.add(grid);

    worldGroup = new THREE.Group();
    lineGroup = new THREE.Group();
    botGroup = makeBotMarker();
    scene.add(worldGroup, lineGroup, botGroup);

    window.__WORLD_VIEWER_DEBUG__ = {
      materials: materialCache,
      atlas: atlasTexture,
      groups: new Map(),
      get mode() { return texturesEnabled ? "textured" : "flat"; },
    };

    bindControls();
    window.addEventListener("resize", onResize);
    document.getElementById("btn-focus")?.addEventListener("click", focusBot);
    document.getElementById("btn-top")?.addEventListener("click", topView);
    document.getElementById("btn-reload")?.addEventListener("click", () => { lastUpdated = -1; loadSnapshot(); });
    document.getElementById("btn-cutaway")?.addEventListener("click", e => {
      cutaway = !cutaway;
      e.currentTarget.textContent = `Cutaway: ${cutaway ? "on" : "off"}`;
      lastUpdated = -1;
      loadSnapshot();
    });
    document.getElementById("btn-textures")?.addEventListener("click", e => {
      texturesEnabled = !texturesEnabled;
      e.currentTarget.textContent = `Textures: ${texturesEnabled ? "on" : "off"}`;
      lastUpdated = -1;
      loadSnapshot();
    });
    document.getElementById("btn-fp")?.addEventListener("click", e => {
      firstPerson = !firstPerson;
      e.currentTarget.textContent = firstPerson ? "Third person" : "First person";
      if (botGroup.visible) focusBot();
    });

    loadSnapshot();
    setInterval(loadSnapshot, 1500);
    animate();
  }

  function makeBotMarker() {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 1.5, 12),
      new THREE.MeshBasicMaterial({ color: 0x63e6ff })
    );
    body.position.y = 0.9;
    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.75, 0.75, 0.75),
      new THREE.MeshBasicMaterial({ color: 0x9af4ff })
    );
    head.position.y = 2.0;
    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.28, 0.9, 4),
      new THREE.MeshBasicMaterial({ color: 0xffb86c })
    );
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, 1.5, -0.85);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.4, 0.06, 8, 32),
      new THREE.MeshBasicMaterial({ color: 0x63e6ff, transparent: true, opacity: 0.75 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.08;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 48, 8),
      new THREE.MeshBasicMaterial({ color: 0x63e6ff, transparent: true, opacity: 0.45 })
    );
    beam.position.y = 24;
    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xa5f3ff })
    );
    beacon.position.y = 48;
    const avatar = new THREE.Group();
    avatar.add(body, head, nose, ring);
    avatar.scale.setScalar(2.2);
    group.add(avatar, beam, beacon);
    group.visible = false;
    return group;
  }

  function bindControls() {
    const el = renderer.domElement;
    let dragging = false;
    let lastX = 0, lastY = 0;

    el.addEventListener("mousedown", e => {
      if (e.button !== 0) return;
      dragging = true;
      lastX = e.clientX; lastY = e.clientY;
    });
    window.addEventListener("mouseup", () => { dragging = false; });
    window.addEventListener("mousemove", e => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.004;
      pitch -= (e.clientY - lastY) * 0.004;
      pitch = Math.max(-1.5, Math.min(1.5, pitch));
      lastX = e.clientX; lastY = e.clientY;
    });
    el.addEventListener("wheel", e => {
      e.preventDefault();
      flySpeed = Math.max(4, Math.min(160, flySpeed * (e.deltaY > 0 ? 0.9 : 1.1)));
    }, { passive: false });

    window.addEventListener("keydown", e => {
      keys.add(e.code);
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    });
    window.addEventListener("keyup", e => keys.delete(e.code));
  }

  function onResize() {
    if (!renderer) return;
    const w = canvasHost.clientWidth, h = canvasHost.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }

  function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.1);

    const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const move = new THREE.Vector3();
    if (keys.has("KeyW") || keys.has("ArrowUp")) move.add(forward);
    if (keys.has("KeyS") || keys.has("ArrowDown")) move.sub(forward);
    if (keys.has("KeyD") || keys.has("ArrowRight")) move.add(right);
    if (keys.has("KeyA") || keys.has("ArrowLeft")) move.sub(right);
    if (keys.has("Space") || keys.has("KeyE")) move.y += 1;
    if (keys.has("ShiftLeft") || keys.has("ShiftRight") || keys.has("KeyQ")) move.y -= 1;
    if (move.lengthSq() > 0) camera.position.addScaledVector(move.normalize(), flySpeed * dt);

    camera.rotation.y = yaw;
    camera.rotation.x = pitch;

    renderer.render(scene, camera);
    frames++;
    const now = performance.now();
    if (now - fpsTime > 1000) {
      fps = Math.round((frames * 1000) / (now - fpsTime));
      frames = 0; fpsTime = now;
      if (hud.fps) hud.fps.textContent = `${fps} fps · ${flySpeed.toFixed(0)} u/s`;
    }
  }

  function loadSnapshot() {
    document.getElementById("world-state-script")?.remove();
    const script = document.createElement("script");
    script.id = "world-state-script";
    script.src = `world_state.js?t=${Date.now()}`;
    script.onload = () => {
      if (window.WORLD_STATE) applySnapshot(window.WORLD_STATE);
    };
    document.head.appendChild(script);
  }

  function clearGroup(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse(obj => {
        if (obj.material) {
          const list = Array.isArray(obj.material) ? obj.material : [obj.material];
          list.forEach(m => { if (!m.userData?.cached) m.dispose(); });
        }
      });
    }
  }

  function applySnapshot(data) {
    if (data.updated === lastUpdated) return;
    lastUpdated = data.updated;

    clearGroup(worldGroup);
    clearGroup(lineGroup);

    const palette = data.palette || [];
    const bot = data.bot || null;
    const cutoff = cutaway && bot ? Math.floor(bot.y) + 2 : Infinity;
    const instances = new Map();
    blockCount = 0;

    for (const chunk of data.chunks || []) {
      for (const layer of chunk.layers || []) {
        if (layer.y > cutoff) continue;
        const blocks = layer.blocks || "";
        const y = layer.y;
        for (let i = 0; i < blocks.length; i += 2) {
          const idx = decodeBase36(blocks[i]) * 36 + decodeBase36(blocks[i + 1]);
          if (idx === 0 || idx >= palette.length) continue;
          const name = palette[idx];
          if (name === "air" || name.endsWith(":air") || name === "cave_air" || name === "void_air") continue;
          if (!instances.has(name)) instances.set(name, []);
          const localX = (i / 2) % 16;
          const localZ = Math.floor((i / 2) / 16);
          const matrix = new THREE.Matrix4().makeTranslation(
            chunk.x * 16 + localX + 0.5,
            y + 0.5,
            chunk.z * 16 + localZ + 0.5
          );
          instances.get(name).push(matrix);
          blockCount++;
        }
      }

      const height = Math.max(1, (data.y_max ?? 70) - (data.y_min ?? 60) + 1);
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(16, height, 16)),
        new THREE.LineBasicMaterial({ color: 0x5066a0, transparent: true, opacity: 0.35 })
      );
      edges.position.set(chunk.x * 16 + 8, ((data.y_min ?? 0) + (data.y_max ?? 0)) / 2 + 0.5, chunk.z * 16 + 8);
      lineGroup.add(edges);
    }

    if (window.__WORLD_VIEWER_DEBUG__) window.__WORLD_VIEWER_DEBUG__.groups = instances;

    for (const [name, matrices] of instances) {
      const mesh = new THREE.InstancedMesh(
        boxGeometry,
        materialsFor(name),
        matrices.length
      );
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
      worldGroup.add(mesh);
    }

    if (bot) {
      botGroup.visible = !firstPerson;
      botGroup.position.set(bot.x, bot.y, bot.z);
      botGroup.rotation.y = THREE.MathUtils.degToRad(-(bot.yaw || 0));
      if (!framed) {
        framed = true;
        camera.position.set(bot.x + 32, bot.y + 24, bot.z + 32);
        aimAt(new THREE.Vector3(bot.x, bot.y + 2, bot.z));
      }
      if (firstPerson) {
        camera.position.set(bot.x, bot.y + 1.62, bot.z);
        yaw = THREE.MathUtils.degToRad(bot.yaw || 0);
        pitch = THREE.MathUtils.degToRad(-(bot.pitch || 0));
      }
      if (hud.coords) hud.coords.textContent = `${bot.x.toFixed(1)}, ${bot.y.toFixed(1)}, ${bot.z.toFixed(1)}`;
    } else {
      botGroup.visible = false;
      if (hud.coords) hud.coords.textContent = "—";
    }

    if (hud.status) {
      const online = data.status === "online";
      hud.status.textContent = online ? "LIVE" : (data.status || "WAITING");
      hud.status.className = online ? "badge live" : "badge";
    }
    if (hud.chunks) hud.chunks.textContent = String(data.chunk_count ?? (data.chunks || []).length);
    if (hud.blocks) hud.blocks.textContent = blockCount.toLocaleString();
    if (hud.world) hud.world.textContent = data.world || "—";
    if (hud.updated) {
      const t = data.updated ? new Date(data.updated * 1000).toLocaleTimeString() : "—";
      hud.updated.textContent = t;
    }
  }

  function decodeBase36(ch) {
    const v = parseInt(ch, 36);
    return Number.isNaN(v) ? 0 : v;
  }

  function aimAt(target) {
    const dx = target.x - camera.position.x;
    const dy = target.y - camera.position.y;
    const dz = target.z - camera.position.z;
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }

  function focusBot() {
    if (!botGroup.visible) return;
    const p = botGroup.position;
    if (firstPerson) {
      camera.position.set(p.x, p.y + 1.62, p.z);
      yaw = botGroup.rotation.y;
      pitch = 0;
    } else {
      camera.position.set(p.x + 32, p.y + 24, p.z + 32);
      aimAt(new THREE.Vector3(p.x, p.y + 2, p.z));
    }
  }

  function topView() {
    if (!botGroup.visible) return;
    const p = botGroup.position;
    camera.position.set(p.x, p.y + 90, p.z + 0.01);
    yaw = 0; pitch = -1.5;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();