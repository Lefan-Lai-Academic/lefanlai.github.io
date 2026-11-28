(() => {
  const project = document.querySelector("[data-project-expanded]");
  if (!project) return;

  const details = project.querySelector("[data-project-details]");
  const open = project.querySelector("[data-project-open]");
  const back = project.querySelector("[data-project-back]");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  function setExpanded(expanded, navigate = false) {
    project.dataset.projectExpanded = String(expanded);
    details.hidden = !expanded;
    open.hidden = expanded;
    open.setAttribute("aria-expanded", String(expanded));
    if (!navigate) return;

    (expanded ? back : open).focus({ preventScroll: true });
    (expanded ? details : project).scrollIntoView({
      behavior: reducedMotion.matches ? "auto" : "smooth",
      block: "start",
    });
  }

  open.addEventListener("click", () => setExpanded(true, true));
  back.addEventListener("click", () => setExpanded(false, true));
  window.atlasProjects = { showOverview: () => setExpanded(false) };

  const puzzle = project.querySelector("[data-project-puzzle]");
  const stage = puzzle.querySelector("[data-spatial-stage]");
  const scene = puzzle.querySelector("[data-spatial-canvas]").getContext("2d");
  const turn = puzzle.querySelector("[data-spatial-turn]");
  const feedback = puzzle.querySelector("[data-spatial-feedback]");
  const choices = [...puzzle.querySelectorAll("[data-spatial-choice]")];
  const miniMaps = choices.map((choice) => choice.querySelector("canvas").getContext("2d"));
  if (!scene || miniMaps.some((map) => !map)) return;

  const outline = [
    [-2.75, 0.1], [-2.47, -0.85], [-1.82, -1.44], [-0.8, -1.68],
    [-0.3, -2.02], [0.7, -1.98], [1.51, -1.53], [2.13, -1.02],
    [2.66, -0.43], [2.78, 0.41], [2.21, 1.09], [1.38, 1.38],
    [0.75, 1.77], [-0.26, 1.72], [-1.13, 1.48], [-2.06, 1.18],
    [-2.6, 0.73],
  ];
  const trail = [
    [-1.55, 0.48], [-1.18, 0.9], [-0.59, 0.82], [-0.29, 0.48],
    [0.11, 0.26], [0.79, 0.38], [1.57, 0.55],
  ];
  const northSpur = [[0.11, 0.26], [0.43, -0.02], [0.69, -0.59], [0.45, -1.06]];
  const landmarks = [
    { x: -1.55, z: 0.48, radius: 0.76, height: 0.38, shape: "ring", color: "#f2ac86" },
    { x: 0.45, z: -1.06, radius: 0.92, height: 0.61, shape: "triangle", color: "#f7db90" },
    { x: 1.57, z: 0.55, radius: 0.69, height: 0.33, shape: "diamond", color: "#b7e6c4" },
  ];
  // The arrays assign the three symbols to the same positions in each overhead map.
  const mapOrders = [[2, 1, 0], [0, 1, 2], [1, 0, 2]];
  const matchingMap = mapOrders.findIndex((order) => order.every((symbol, index) => symbol === index));
  const radians = Math.PI / 180;
  const initialView = { yaw: -23, elevation: 43 };
  let camera = { ...initialView };
  let drag = null;
  let motionFrame = 0;

  function prepareCanvas(context) {
    const { canvas } = context;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return null;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    return { width, height };
  }

  function path(context, points, { fill, stroke, width = 1, closed = true } = {}) {
    context.beginPath();
    points.forEach(([x, y], index) => {
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    if (closed) context.closePath();
    if (fill) {
      context.fillStyle = fill;
      context.fill();
    }
    if (stroke) {
      context.strokeStyle = stroke;
      context.lineWidth = width;
      context.stroke();
    }
  }

  function compass(context, x, y, scale) {
    context.fillStyle = "#bcd7c4";
    context.font = `${Math.max(7, 9 * scale)}px Georgia, serif`;
    context.textAlign = "center";
    context.textBaseline = "bottom";
    context.fillText("N", x, y - 3 * scale);
    path(context, [[x, y - 2 * scale], [x, y + 5 * scale]], {
      stroke: "#bcd7c4", width: 0.85, closed: false,
    });
  }

  function symbol(context, x, y, size, { shape, color }) {
    context.beginPath();
    context.arc(x, y, size * 1.4, 0, 2 * Math.PI);
    context.fillStyle = "#23423a";
    context.fill();
    if (shape === "ring") {
      context.beginPath();
      context.arc(x, y, size * 0.77, 0, 2 * Math.PI);
      context.strokeStyle = color;
      context.lineWidth = Math.max(1, size * 0.34);
      context.stroke();
      return;
    }
    const points = shape === "triangle"
      ? [[x, y - size], [x + size * 0.93, y + size * 0.77], [x - size * 0.93, y + size * 0.77]]
      : [[x, y - size], [x + size * 0.82, y], [x, y + size], [x - size * 0.82, y]];
    path(context, points, { fill: color });
  }

  function renderScene() {
    const size = prepareCanvas(scene);
    if (!size) return;

    const { width, height } = size;
    const scale = Math.min(width / 6.85, height / 4.9);
    const yaw = camera.yaw * radians;
    const elevation = camera.elevation * radians;
    const sinYaw = Math.sin(yaw);
    const cosYaw = Math.cos(yaw);
    const sinElevation = Math.sin(elevation);
    const cosElevation = Math.cos(elevation);
    const projectPoint = (x, z, y = 0) => {
      const across = x * cosYaw - z * sinYaw;
      const toward = x * sinYaw + z * cosYaw;
      return [
        width * 0.5 + across * scale,
        height * 0.54 + (toward * sinElevation - y * cosElevation) * scale,
        toward * cosElevation + y * sinElevation,
      ];
    };

    function terrace(polygon, top, bottom, colors) {
      const upper = polygon.map(([x, z]) => projectPoint(x, z, top));
      const lower = polygon.map(([x, z]) => projectPoint(x, z, bottom));
      for (let index = 0; index < upper.length; index++) {
        const next = (index + 1) % upper.length;
        if (upper[next][0] < upper[index][0]) {
          path(scene, [upper[index], upper[next], lower[next], lower[index]], {
            fill: colors.side, stroke: colors.edge, width: 0.55,
          });
        }
      }
      path(scene, upper, { fill: colors.top, stroke: colors.edge, width: 0.8 });
    }

    [1.12, 1.23, 1.35].forEach((ring) => {
      path(scene, outline.map(([x, z]) => projectPoint(x * ring, z * ring, -0.36)), {
        stroke: "#9dbba033", width: 0.8,
      });
    });

    terrace(outline, -0.17, -0.37, { top: "#476859", side: "#2d4b42", edge: "#79917a" });
    terrace(outline, 0, -0.17, { top: "#72917a", side: "#4f7361", edge: "#a1b59a" });
    path(scene, outline.map(([x, z]) => projectPoint(x * 0.9, z * 0.9, 0.003)), {
      stroke: "#b5c5a68c", width: 0.75,
    });

    scene.setLineDash([2, 3]);
    [trail, northSpur].forEach((route) => {
      path(scene, route.map(([x, z]) => projectPoint(x, z, 0.012)), {
        stroke: "#f5d7a2", width: 1.35, closed: false,
      });
    });
    scene.setLineDash([]);

    const sorted = landmarks
      .map((landmark) => ({ ...landmark, depth: projectPoint(landmark.x, landmark.z)[2] }))
      .sort((a, b) => a.depth - b.depth);
    sorted.forEach((landmark) => {
      const { x, z, radius, height: peak } = landmark;
      const layers = [
        { size: 1, top: 0.29, fill: "#90a889", side: "#6e9170" },
        { size: 0.73, top: 0.63, fill: "#a5ba97", side: "#82a482" },
        { size: 0.44, top: 1, fill: "#c0cb9f", side: "#99ac82" },
      ];
      let previousHeight = 0;
      layers.forEach((layer) => {
        const ridge = outline.filter((_, index) => index % 2 === 0).map(([ox, oz]) => [
          x + ox * radius * layer.size * 0.4,
          z + oz * radius * layer.size * 0.48,
        ]);
        terrace(ridge, peak * layer.top, previousHeight, {
          top: layer.fill, side: layer.side, edge: "#c4cca67c",
        });
        previousHeight = peak * layer.top;
      });
    });

    sorted.forEach((landmark) => {
      const { x, z, height: peak } = landmark;
      const base = projectPoint(x, z, peak);
      const pin = projectPoint(x, z, peak + 0.54);
      path(scene, [base, pin], { stroke: landmark.color, width: 1, closed: false });
      symbol(scene, pin[0], pin[1], Math.max(5, scale * 0.125), landmark);
    });
    const north = projectPoint(0, -2.38, 0);
    compass(scene, north[0], north[1], 1);
  }

  function renderMiniMaps() {
    miniMaps.forEach((context, mapIndex) => {
      const size = prepareCanvas(context);
      if (!size) return;
      const { width, height } = size;
      const scale = Math.min((width - 4) / 6.4, (height - 8) / 4.35);
      if (scale <= 0) return;
      const projectPoint = (x, z) => [width * 0.5 + x * scale, height * 0.58 + z * scale];
      path(context, outline.map(([x, z]) => projectPoint(x, z)), {
        fill: "#436b57", stroke: "#89a892", width: 0.85,
      });
      landmarks.forEach(({ x, z }, index) => {
        const [mx, my] = projectPoint(x, z);
        symbol(context, mx, my, Math.max(2.1, scale * 0.37), landmarks[mapOrders[mapIndex][index]]);
      });
      const [northX, northY] = projectPoint(0, -2.23);
      compass(context, northX, northY, 0.73);
    });
  }

  function moveCamera(next, animate = false) {
    cancelAnimationFrame(motionFrame);
    if (!animate || reducedMotion.matches) {
      camera = next;
      renderScene();
      return;
    }

    const start = { ...camera };
    const started = performance.now();
    const yawChange = ((next.yaw - start.yaw + 180) % 360 + 360) % 360 - 180;
    function frame(now) {
      const progress = Math.min(1, (now - started) / 420);
      const eased = 1 - (1 - progress) ** 3;
      camera = {
        yaw: start.yaw + yawChange * eased,
        elevation: start.elevation + (next.elevation - start.elevation) * eased,
      };
      renderScene();
      if (progress < 1) motionFrame = requestAnimationFrame(frame);
    }
    motionFrame = requestAnimationFrame(frame);
  }

  stage.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    cancelAnimationFrame(motionFrame);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: { ...camera } };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add("is-dragging");
    if (event.pointerType === "mouse") stage.focus({ preventScroll: true });
  });

  stage.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    // Move the near side of the terrain with the pointer.
    moveCamera({
      yaw: drag.camera.yaw - (event.clientX - drag.x) * 0.65,
      elevation: Math.max(18, Math.min(90, drag.camera.elevation + (event.clientY - drag.y) * 0.4)),
    });
  });

  function finishDrag(event) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    stage.classList.remove("is-dragging");
  }

  stage.addEventListener("pointerup", finishDrag);
  stage.addEventListener("pointercancel", finishDrag);
  stage.addEventListener("lostpointercapture", finishDrag);

  stage.addEventListener("keydown", (event) => {
    const next = { ...camera };
    switch (event.key) {
      case "ArrowLeft": next.yaw += 15; break;
      case "ArrowRight": next.yaw -= 15; break;
      case "ArrowUp": next.elevation = Math.max(18, next.elevation - 10); break;
      case "ArrowDown": next.elevation = Math.min(90, next.elevation + 10); break;
      case "Home": Object.assign(next, initialView); break;
      default: return;
    }
    event.preventDefault();
    moveCamera(next);
  });

  turn.addEventListener("click", () => {
    moveCamera({ yaw: camera.yaw + 90, elevation: initialView.elevation }, true);
  });

  choices.forEach((choice, index) => {
    choice.addEventListener("click", () => {
      const correct = index === matchingMap;
      choices.forEach((button) => {
        const selected = button === choice;
        button.setAttribute("aria-pressed", String(selected));
        if (selected) button.dataset.result = correct ? "match" : "miss";
        else delete button.dataset.result;
      });
      feedback.textContent = correct
        ? "Correct. The three landmarks match."
        : "Try again. Use north to orient the map.";
      if (correct) moveCamera({ yaw: 0, elevation: 90 }, true);
    });
  });

  puzzle.hidden = false;
  const observer = new ResizeObserver(() => {
    renderScene();
    renderMiniMaps();
  });
  observer.observe(stage);
  miniMaps.forEach(({ canvas }) => observer.observe(canvas));
})();
