(() => {
  "use strict";

  const MAX_BYTES = 30 * 1024 * 1024;
  const MAX_BOXES = 16;

  const editorStage = document.getElementById("editorStage");
  const fileInput = document.getElementById("fileInput");
  const emptyState = document.getElementById("emptyState");
  const canvasViewport = document.getElementById("canvasViewport");
  const canvas = document.getElementById("editorCanvas");
  const canvasHint = document.getElementById("canvasHint");
  const replaceBtn = document.getElementById("replaceBtn");

  const selectionCount = document.getElementById("selectionCount");
  const undoBtn = document.getElementById("undoBtn");
  const clearBtn = document.getElementById("clearBtn");
  const eraseBtn = document.getElementById("eraseBtn");
  const eraseLabel = eraseBtn.querySelector(".btn-label");

  const resultEmpty = document.getElementById("resultEmpty");
  const resultPreview = document.getElementById("resultPreview");
  const resultMeta = document.getElementById("resultMeta");
  const resultDims = document.getElementById("resultDims");
  const resultTime = document.getElementById("resultTime");
  const engineBadge = document.getElementById("engineBadge");
  const downloadBtn = document.getElementById("downloadBtn");
  const busy = document.getElementById("busy");
  const toast = document.getElementById("toast");
  const liveStatus = document.getElementById("liveStatus");

  const state = {
    file: null,
    image: null,
    sourceUrl: null,
    boxes: [],
    draft: null,
    busy: false,
    scale: 1,
    fitScale: 1,
    zoom: 1,
    dpr: 1,
    resultUrl: null,
    dragDepth: 0,
    panStart: null,
    hintTimer: null,
    toastTimer: null,
    fitFrame: 0,
  };

  const ctx = canvas.getContext("2d");

  function setLive(message) {
    liveStatus.textContent = message;
  }

  function showToast(message) {
    window.clearTimeout(state.toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    state.toastTimer = window.setTimeout(() => {
      toast.hidden = true;
    }, 3600);
  }

  function formatDims(w, h) {
    return `${w} × ${h}`;
  }

  function updateControls() {
    const count = state.boxes.length;
    selectionCount.textContent = `${count} 个选区`;
    selectionCount.classList.toggle("has-selection", count > 0);
    undoBtn.disabled = state.busy || count === 0;
    clearBtn.disabled = state.busy || count === 0;
    eraseBtn.disabled = state.busy || !state.image || count === 0;
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    editorStage.classList.toggle("is-busy", isBusy);
    eraseBtn.classList.toggle("is-busy", isBusy);
    eraseLabel.textContent = isBusy ? "处理中" : "清除选区";
    busy.hidden = !isBusy;
    replaceBtn.disabled = isBusy;
    updateControls();
  }

  function showHint() {
    window.clearTimeout(state.hintTimer);
    canvasHint.hidden = false;
    canvasHint.classList.remove("is-hidden");
    state.hintTimer = window.setTimeout(() => {
      canvasHint.classList.add("is-hidden");
    }, 3200);
  }

  function hideHint() {
    window.clearTimeout(state.hintTimer);
    canvasHint.classList.add("is-hidden");
  }

  function resetResult() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
    resultPreview.hidden = true;
    resultPreview.removeAttribute("src");
    resultMeta.hidden = true;
    downloadBtn.hidden = true;
    downloadBtn.removeAttribute("href");
    resultEmpty.hidden = false;
  }

  function draw() {
    if (!state.image) return;
    const image = state.image;
    const dpr = state.dpr;
    const s = state.scale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, image.naturalWidth, image.naturalHeight);

    const line = 1.5 / s;
    const dash = [6 / s, 4 / s];

    const paint = (box, draft) => {
      const x = box[0] * image.naturalWidth;
      const y = box[1] * image.naturalHeight;
      const w = (box[2] - box[0]) * image.naturalWidth;
      const h = (box[3] - box[1]) * image.naturalHeight;
      if (w <= 0 || h <= 0) return;

      const ink = getComputedStyle(document.body).color || "currentColor";
      ctx.save();
      ctx.fillStyle = ink;
      ctx.globalAlpha = draft ? 0.06 : 0.12;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = draft ? 0.55 : 0.9;
      ctx.strokeStyle = ink;
      ctx.lineWidth = line;
      ctx.setLineDash(dash);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      ctx.restore();
    };

    state.boxes.forEach((box) => paint(box, false));
    if (state.draft) paint(state.draft, true);
  }

  function fitCanvas() {
    if (!state.image || canvasViewport.hidden) return;
    const availW = Math.max(80, canvasViewport.clientWidth);
    const availH = Math.max(80, canvasViewport.clientHeight);
    const fit = Math.min(1, availW / state.image.naturalWidth, availH / state.image.naturalHeight);
    if (!Number.isFinite(fit) || fit <= 0) return;
    state.fitScale = fit;
    const displayW = Math.max(1, Math.floor(state.image.naturalWidth * fit * state.zoom));
    const displayH = Math.max(1, Math.floor(state.image.naturalHeight * fit * state.zoom));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    state.scale = displayW / state.image.naturalWidth;
    state.dpr = dpr;
    canvas.width = Math.max(1, Math.round(displayW * dpr));
    canvas.height = Math.max(1, Math.round(displayH * dpr));
    canvas.style.width = `${displayW}px`;
    canvas.style.height = `${displayH}px`;
    canvasViewport.classList.toggle("is-zoomed", state.zoom > 1.01);
    if (state.zoom <= 1.01) {
      canvasViewport.scrollLeft = 0;
      canvasViewport.scrollTop = 0;
    }
    draw();
  }

  function scheduleFit() {
    if (!state.image) return;
    window.cancelAnimationFrame(state.fitFrame);
    state.fitFrame = window.requestAnimationFrame(fitCanvas);
  }

  function toNormalized(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }

  function currentDraft() {
    if (!state.draft) return null;
    const { x1, y1, x2, y2 } = state.draft;
    return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  }

  function acceptFile(file) {
    if (state.busy) {
      showToast("正在处理，请稍候");
      return;
    }
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      showToast("请选择图片文件");
      return;
    }
    if (file.size > MAX_BYTES) {
      showToast("文件超过 30 MB 限制");
      return;
    }

    const url = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      if (!probe.naturalWidth || !probe.naturalHeight) {
        URL.revokeObjectURL(url);
        showToast("无法读取这张图片");
        return;
      }
      if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
      state.file = file;
      state.image = probe;
      state.sourceUrl = url;
      state.boxes = [];
      state.draft = null;
      state.zoom = 1;
      state.panStart = null;

      emptyState.hidden = true;
      canvasViewport.hidden = false;
      editorStage.classList.add("has-image");
      editorStage.removeAttribute("role");
      editorStage.tabIndex = -1;
      replaceBtn.hidden = false;

      resetResult();
      updateControls();
      fitCanvas();
      showHint();
      setLive(`已选择 ${file.name}，拖动框选文字`);
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      showToast("无法读取这张图片");
    };
    probe.src = url;
  }

  async function erase() {
    if (!state.image || !state.file || state.busy || state.boxes.length === 0) return;

    const file = state.file;
    const boxes = state.boxes.map((box) => box.map((v) => Math.round(v * 1e6) / 1e6));
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 180000);

    const form = new FormData();
    form.append("file", file, file.name);
    form.append("boxes", JSON.stringify(boxes));

    resetResult();
    setBusy(true);
    hideHint();
    setLive("正在清除选区文字");

    try {
      const response = await fetch("api/erase", {
        method: "POST",
        body: form,
        signal: controller.signal,
      });

      if (!response.ok) {
        let message = "处理失败，请重试";
        try {
          const payload = await response.json();
          if (payload && typeof payload.detail === "string") message = payload.detail;
        } catch {}
        throw new Error(message);
      }

      const blob = await response.blob();
      if (!blob.size) throw new Error("返回结果为空");

      const width = Number(response.headers.get("X-Output-Width")) || 0;
      const height = Number(response.headers.get("X-Output-Height")) || 0;
      const elapsed = Number(response.headers.get("X-Elapsed-Ms")) || 0;
      const engine = response.headers.get("X-Engine") || "";

      if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = URL.createObjectURL(blob);
      resultPreview.src = state.resultUrl;
      resultPreview.alt = `${file.name} 清除选区后的图片`;
      resultPreview.hidden = false;
      resultEmpty.hidden = true;

      const isAi = engine.startsWith("lama");
      engineBadge.textContent = isAi ? "AI" : "OpenCV";
      engineBadge.title = engine;
      engineBadge.classList.toggle("is-lanczos", !isAi);
      resultDims.textContent = width && height ? formatDims(width, height) : "";
      resultTime.textContent = elapsed ? `${(elapsed / 1000).toFixed(1)}s` : "";
      resultMeta.hidden = false;

      const stem = file.name.replace(/\.[^.]+$/, "") || "image";
      downloadBtn.href = state.resultUrl;
      downloadBtn.download = `${stem}_cleaned.png`;
      downloadBtn.hidden = false;

      setLive(`处理完成：${width} × ${height}`);
    } catch (error) {
      if (error && error.name === "AbortError") {
        showToast("处理超时，请重试");
      } else {
        showToast(error && error.message ? error.message : "处理失败，请重试");
      }
      setLive("处理失败");
    } finally {
      window.clearTimeout(timeout);
      setBusy(false);
    }
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (!state.image || state.busy) return;
    if (event.button === 1) {
      event.preventDefault();
      state.panStart = {
        x: event.clientX,
        y: event.clientY,
        left: canvasViewport.scrollLeft,
        top: canvasViewport.scrollTop,
      };
      canvas.setPointerCapture(event.pointerId);
      canvasViewport.classList.add("is-panning");
      return;
    }
    if (event.button !== 0) return;
    event.preventDefault();
    const point = toNormalized(event);
    state.draft = { x1: point.x, y1: point.y, x2: point.x, y2: point.y };
    canvas.setPointerCapture(event.pointerId);
    draw();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (state.panStart) {
      event.preventDefault();
      canvasViewport.scrollLeft = state.panStart.left - (event.clientX - state.panStart.x);
      canvasViewport.scrollTop = state.panStart.top - (event.clientY - state.panStart.y);
      return;
    }
    if (!state.draft || state.busy) return;
    event.preventDefault();
    const point = toNormalized(event);
    state.draft.x2 = point.x;
    state.draft.y2 = point.y;
    draw();
  });

  function finishDraft(event) {
    if (!state.draft || !state.image) return;
    const box = currentDraft();
    state.draft = null;
    if (box) {
      const minW = 8 / state.image.naturalWidth;
      const minH = 8 / state.image.naturalHeight;
      if (box[2] - box[0] >= minW && box[3] - box[1] >= minH) {
        if (state.boxes.length >= MAX_BOXES) {
          showToast(`最多 ${MAX_BOXES} 个选区`);
        } else {
          state.boxes.push(box);
          hideHint();
          updateControls();
          setLive(`已添加 ${state.boxes.length} 个选区`);
        }
      }
    }
    if (event && canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    draw();
  }

  function finishPointer(event) {
    if (state.panStart) {
      state.panStart = null;
      canvasViewport.classList.remove("is-panning");
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      return;
    }
    finishDraft(event);
  }

  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", () => {
    state.draft = null;
    state.panStart = null;
    canvasViewport.classList.remove("is-panning");
    draw();
  });
  canvas.addEventListener("mousedown", (event) => {
    if (event.button === 1) event.preventDefault();
  });
  canvas.addEventListener("auxclick", (event) => {
    if (event.button === 1) event.preventDefault();
  });

  canvasViewport.addEventListener(
    "wheel",
    (event) => {
      if (!state.image || state.busy) return;
      event.preventDefault();
      const oldWidth = canvas.clientWidth;
      const oldHeight = canvas.clientHeight;
      if (!oldWidth || !oldHeight) return;
      const rect = canvasViewport.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const xRatio = (canvasViewport.scrollLeft + cursorX) / oldWidth;
      const yRatio = (canvasViewport.scrollTop + cursorY) / oldHeight;
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
      const next = Math.max(1, Math.min(4, state.zoom * factor));
      if (Math.abs(next - state.zoom) < 0.01) return;
      state.zoom = next;
      fitCanvas();
      requestAnimationFrame(() => {
        canvasViewport.scrollLeft = xRatio * canvas.clientWidth - cursorX;
        canvasViewport.scrollTop = yRatio * canvas.clientHeight - cursorY;
      });
    },
    { passive: false }
  );

  undoBtn.addEventListener("click", () => {
    if (state.busy) return;
    state.boxes.pop();
    updateControls();
    draw();
  });

  clearBtn.addEventListener("click", () => {
    if (state.busy) return;
    state.boxes = [];
    state.draft = null;
    updateControls();
    draw();
  });

  eraseBtn.addEventListener("click", erase);

  editorStage.addEventListener("click", () => {
    if (!state.image) fileInput.click();
  });

  editorStage.addEventListener("keydown", (event) => {
    if (state.image) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) acceptFile(file);
    fileInput.value = "";
  });

  replaceBtn.addEventListener("click", () => fileInput.click());

  ["dragenter", "dragover", "dragleave", "drop"].forEach((type) => {
    editorStage.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  });

  editorStage.addEventListener("dragenter", () => {
    state.dragDepth += 1;
    editorStage.classList.add("is-dragging");
  });

  editorStage.addEventListener("dragleave", () => {
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) editorStage.classList.remove("is-dragging");
  });

  editorStage.addEventListener("drop", (event) => {
    state.dragDepth = 0;
    editorStage.classList.remove("is-dragging");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) acceptFile(file);
  });

  const resizeObserver = new ResizeObserver(scheduleFit);
  resizeObserver.observe(editorStage);
  window.addEventListener("resize", () => {
    if (!state.image) return;
    state.zoom = 1;
    scheduleFit();
  });

  const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
  if (colorScheme.addEventListener) {
    colorScheme.addEventListener("change", draw);
  }

  window.addEventListener("beforeunload", () => {
    if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  });

  updateControls();
})();
