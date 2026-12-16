(() => {
  "use strict";

  const MAX_BYTES = 30 * 1024 * 1024;
  const MAX_ZOOM = 4;
  const ALPHA_CROP_THRESHOLD = 32;

  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("fileInput");
  const emptyState = document.getElementById("emptyState");
  const sourceViewport = document.getElementById("sourceViewport");
  const sourcePreview = document.getElementById("sourcePreview");
  const sourceCanvasWrap = document.getElementById("sourceCanvasWrap");
  const keepOverlay = document.getElementById("keepOverlay");
  const replaceBtn = document.getElementById("replaceBtn");

  const resultEmpty = document.getElementById("resultEmpty");
  const resultViewport = document.getElementById("resultViewport");
  const resultCanvasWrap = document.getElementById("resultCanvasWrap");
  const resultCanvas = document.getElementById("resultCanvas");
  const downloadBtn = document.getElementById("downloadBtn");
  const busy = document.getElementById("busy");
  const busyLabel = busy.querySelector(".busy-label");
  const cutoutBtn = document.getElementById("cutoutBtn");
  const cutoutLabel = cutoutBtn.querySelector(".btn-label");
  const brushSize = document.getElementById("brushSize");
  const brushValue = document.getElementById("brushValue");
  const resetBtn = document.getElementById("resetBtn");
  const toast = document.getElementById("toast");
  const liveStatus = document.getElementById("liveStatus");

  const sourceView = {
    stage: "keep",
    viewport: sourceViewport,
    wrap: sourceCanvasWrap,
    width: 0,
    height: 0,
    fitScale: 1,
    zoom: 1,
    panStart: null,
    draw: null,
  };
  const resultView = {
    stage: "remove",
    viewport: resultViewport,
    wrap: resultCanvasWrap,
    width: 0,
    height: 0,
    fitScale: 1,
    zoom: 1,
    panStart: null,
    draw: null,
  };

  const state = {
    file: null,
    sourceUrl: null,
    sourceImage: null,
    sourceCanvas: null,
    sourceCtx: null,
    keepCtx: null,
    resultCtx: null,
    resultBitmap: null,
    resultReady: false,
    downloadUrl: null,
    downloadName: "",
    downloadVersion: 0,
    busy: false,
    dragDepth: 0,
    toastTimer: null,
  };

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

  function updateControls() {
    cutoutBtn.disabled = state.busy || !state.file;
    cutoutBtn.classList.toggle("is-busy", state.busy);
    cutoutLabel.textContent = state.busy
      ? "处理中"
      : state.resultReady
        ? "重新抠图"
        : "开始抠图";
    cutoutBtn.title = state.resultReady
      ? "使用模型再优化一遍当前涂抹后的图片，优化边缘"
      : "开始抠图";
    brushSize.disabled = !state.resultReady || state.busy;
    resetBtn.disabled = !state.resultReady || state.busy;
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    busy.hidden = !isBusy;
    replaceBtn.disabled = isBusy;
    updateControls();
  }

  function revokeDownload() {
    if (state.downloadUrl) {
      URL.revokeObjectURL(state.downloadUrl);
      state.downloadUrl = null;
    }
    state.downloadVersion += 1;
    downloadBtn.hidden = true;
    downloadBtn.removeAttribute("href");
  }

  function setDownloadBlob(blob) {
    if (!blob) return;
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
    state.downloadUrl = URL.createObjectURL(blob);
    downloadBtn.href = state.downloadUrl;
    downloadBtn.download = state.downloadName;
    downloadBtn.hidden = false;
  }

  function downloadBounds() {
    const width = resultCanvas.width;
    const height = resultCanvas.height;
    const data = state.resultCtx.getImageData(0, 0, width, height).data;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (data[row + x * 4 + 3] > ALPHA_CROP_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return { x: 0, y: 0, width, height };
    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  function makeDownloadBlob() {
    const bounds = downloadBounds();
    const output = document.createElement("canvas");
    output.width = bounds.width;
    output.height = bounds.height;
    output.getContext("2d").drawImage(
      resultCanvas,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      0,
      0,
      bounds.width,
      bounds.height
    );
    return new Promise((resolve) => output.toBlob(resolve, "image/png"));
  }

  function updateDownload() {
    if (!state.resultReady) return;
    const version = ++state.downloadVersion;
    makeDownloadBlob().then((blob) => {
      if (!blob || version !== state.downloadVersion || !state.resultReady) return;
      setDownloadBlob(blob);
    });
  }

  function fitView(view) {
    if (!view.width || !view.height || view.viewport.hidden) return;
    const width = Math.max(40, view.viewport.clientWidth);
    const height = Math.max(40, view.viewport.clientHeight);
    view.fitScale = Math.min(1, width / view.width, height / view.height);
    applyZoom(view, view.zoom);
  }

  function applyZoom(view, zoom) {
    view.zoom = Math.max(1, Math.min(MAX_ZOOM, zoom));
    const width = Math.max(1, Math.round(view.width * view.fitScale * view.zoom));
    const height = Math.max(1, Math.round(view.height * view.fitScale * view.zoom));
    view.wrap.style.width = `${width}px`;
    view.wrap.style.height = `${height}px`;
    view.viewport.classList.toggle("is-zoomed", view.zoom > 1.01);
    if (view.zoom <= 1.01) {
      view.viewport.scrollLeft = 0;
      view.viewport.scrollTop = 0;
    }
  }

  function imagePoint(view, event) {
    const rect = view.wrap.getBoundingClientRect();
    return {
      x: Math.min(view.width - 1, Math.max(0, (event.clientX - rect.left) / rect.width * view.width)),
      y: Math.min(view.height - 1, Math.max(0, (event.clientY - rect.top) / rect.height * view.height)),
    };
  }

  function clearKeepOverlay() {
    if (!state.keepCtx) return;
    state.keepCtx.clearRect(0, 0, keepOverlay.width, keepOverlay.height);
  }

  function prepareSourceCanvas(width, height) {
    if (!state.sourceImage) return;
    let canvas = state.sourceCanvas;
    if (!canvas) {
      canvas = document.createElement("canvas");
      state.sourceCanvas = canvas;
    }
    canvas.width = width;
    canvas.height = height;
    state.sourceCtx = canvas.getContext("2d", { willReadFrequently: true });
    state.sourceCtx.clearRect(0, 0, width, height);
    state.sourceCtx.drawImage(state.sourceImage, 0, 0, width, height);

    keepOverlay.width = width;
    keepOverlay.height = height;
    state.keepCtx = keepOverlay.getContext("2d");
    clearKeepOverlay();

    sourceView.width = width;
    sourceView.height = height;
    sourceView.zoom = 1;
    sourcePreview.hidden = false;
    sourceViewport.hidden = false;
    fitView(sourceView);
  }

  function clearResult() {
    revokeDownload();
    if (state.resultBitmap) {
      state.resultBitmap.close?.();
      state.resultBitmap = null;
    }
    state.resultReady = false;
    resultViewport.hidden = true;
    resultEmpty.hidden = false;
    clearKeepOverlay();
    updateControls();
  }

  function beginResult(bitmap, blob, file) {
    if (state.resultBitmap) state.resultBitmap.close?.();
    state.resultBitmap = bitmap;
    state.resultReady = true;
    state.downloadName = `${file.name.replace(/\.[^.]+$/, "") || "image"}_cutout.png`;

    resultCanvas.width = bitmap.width;
    resultCanvas.height = bitmap.height;
    state.resultCtx = resultCanvas.getContext("2d", { willReadFrequently: true });
    state.resultCtx.drawImage(bitmap, 0, 0);

    prepareSourceCanvas(bitmap.width, bitmap.height);
    resultView.width = bitmap.width;
    resultView.height = bitmap.height;
    resultView.zoom = 1;
    resultViewport.hidden = false;
    resultEmpty.hidden = true;
    fitView(resultView);

    revokeDownload();
    updateDownload();
    updateControls();
  }

  function acceptFile(file) {
    if (state.busy) {
      showToast("正在处理，请稍候");
      return;
    }
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      showToast("输入的不是图片，无法处理");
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
        showToast("输入的不是图片，无法处理");
        return;
      }
      if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
      state.file = file;
      state.sourceUrl = url;
      state.sourceImage = probe;
      sourcePreview.src = url;
      sourcePreview.alt = file.name;
      emptyState.hidden = true;
      dropzone.classList.add("has-image");
      replaceBtn.hidden = false;
      clearResult();
      prepareSourceCanvas(probe.naturalWidth, probe.naturalHeight);
      setBusy(false);
      cutout();
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      showToast("输入的不是图片，无法处理");
    };
    probe.src = url;
  }

  async function cutout() {
    if (!state.file || state.busy) return;
    const file = state.file;
    const form = new FormData();
    form.append("file", file, file.name);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 180000);

    clearResult();
    setBusy(true);
    busyLabel.textContent = "抠图中";
    setLive("正在抠取人物");

    try {
      const response = await fetch("api/cutout", {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = "抠图失败，请重试";
        try {
          const payload = await response.json();
          if (payload && typeof payload.detail === "string") message = payload.detail;
        } catch {}
        throw new Error(message);
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error("返回结果为空");
      const bitmap = await createImageBitmap(blob);
      beginResult(bitmap, blob, file);
      setLive("抠取完成，可在原图保留或新图去除细节");
    } catch (error) {
      if (error && error.name === "AbortError") {
        showToast("处理超时，请重试");
      } else {
        showToast(error && error.message ? error.message : "抠图失败，请重试");
      }
      setLive("抠图失败");
    } finally {
      window.clearTimeout(timeout);
      setBusy(false);
    }
  }

  function distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function drawKeepStroke(from, to) {
    if (!state.keepCtx) return;
    const radius = Number(brushSize.value) / 2;
    const ctx = state.keepCtx;
    ctx.save();
    ctx.strokeStyle = "rgba(128, 128, 128, 0.38)";
    ctx.fillStyle = "rgba(128, 128, 128, 0.38)";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = radius * 2;
    if (Math.hypot(to.x - from.x, to.y - from.y) < 0.5) {
      ctx.beginPath();
      ctx.arc(from.x, from.y, radius, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function applyBrush(stage, from, to) {
    if (!state.resultReady || !state.resultCtx) return;
    const radius = Number(brushSize.value) / 2;
    const feather = Math.max(1.5, radius * 0.25);
    const minX = Math.max(0, Math.floor(Math.min(from.x, to.x) - radius - 1));
    const maxX = Math.min(state.resultCtx.canvas.width, Math.ceil(Math.max(from.x, to.x) + radius + 1));
    const minY = Math.max(0, Math.floor(Math.min(from.y, to.y) - radius - 1));
    const maxY = Math.min(state.resultCtx.canvas.height, Math.ceil(Math.max(from.y, to.y) + radius + 1));
    const width = maxX - minX;
    const height = maxY - minY;
    if (width <= 0 || height <= 0) return;

    const imageData = state.resultCtx.getImageData(minX, minY, width, height);
    const data = imageData.data;
    let sourceData = null;
    if (stage === "keep") {
      sourceData = state.sourceCtx.getImageData(minX, minY, width, height).data;
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = minX + x + 0.5;
        const py = minY + y + 0.5;
        const distance = distanceToSegment(px, py, from.x, from.y, to.x, to.y);
        if (distance >= radius) continue;
        const weight = Math.min(1, Math.max(0, (radius - distance) / feather));
        if (weight <= 0) continue;
        const i = (y * width + x) * 4;
        if (stage === "remove") {
          data[i + 3] = Math.round(data[i + 3] * (1 - weight));
        } else if (sourceData[i + 3] > 0) {
          data[i] = sourceData[i];
          data[i + 1] = sourceData[i + 1];
          data[i + 2] = sourceData[i + 2];
          data[i + 3] = Math.max(data[i + 3], Math.round(sourceData[i + 3] * weight));
        }
      }
    }
    state.resultCtx.putImageData(imageData, minX, minY);
    if (stage === "keep") drawKeepStroke(from, to);
  }

  function setupView(view) {
    view.viewport.addEventListener(
      "wheel",
      (event) => {
        if (!view.width || !view.height) return;
        event.preventDefault();
        const oldWidth = view.wrap.clientWidth;
        const oldHeight = view.wrap.clientHeight;
        if (!oldWidth || !oldHeight) return;
        const rect = view.viewport.getBoundingClientRect();
        const cursorX = event.clientX - rect.left;
        const cursorY = event.clientY - rect.top;
        const xRatio = (view.viewport.scrollLeft + cursorX) / oldWidth;
        const yRatio = (view.viewport.scrollTop + cursorY) / oldHeight;
        const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
        const next = Math.max(1, Math.min(MAX_ZOOM, view.zoom * factor));
        if (Math.abs(next - view.zoom) < 0.01) return;
        applyZoom(view, next);
        requestAnimationFrame(() => {
          view.viewport.scrollLeft = xRatio * view.wrap.clientWidth - cursorX;
          view.viewport.scrollTop = yRatio * view.wrap.clientHeight - cursorY;
        });
      },
      { passive: false }
    );

    view.wrap.addEventListener("pointerdown", (event) => {
      if (!view.width || !view.height) return;
      if (event.button === 1) {
        event.preventDefault();
        view.panStart = {
          x: event.clientX,
          y: event.clientY,
          left: view.viewport.scrollLeft,
          top: view.viewport.scrollTop,
        };
        view.wrap.setPointerCapture(event.pointerId);
        view.viewport.classList.add("is-panning");
        return;
      }
      if (event.button !== 0 || !state.resultReady || state.busy) return;
      event.preventDefault();
      const point = imagePoint(view, event);
      view.draw = { x: point.x, y: point.y };
      view.wrap.setPointerCapture(event.pointerId);
      applyBrush(view.stage, point, point);
    });

    view.wrap.addEventListener("pointermove", (event) => {
      if (view.panStart) {
        event.preventDefault();
        view.viewport.scrollLeft = view.panStart.left - (event.clientX - view.panStart.x);
        view.viewport.scrollTop = view.panStart.top - (event.clientY - view.panStart.y);
        return;
      }
      if (!view.draw) return;
      event.preventDefault();
      const point = imagePoint(view, event);
      applyBrush(view.stage, view.draw, point);
      view.draw = point;
    });

    view.wrap.addEventListener("pointerup", (event) => {
      if (view.panStart) {
        view.panStart = null;
        view.viewport.classList.remove("is-panning");
        if (view.wrap.hasPointerCapture(event.pointerId)) view.wrap.releasePointerCapture(event.pointerId);
        return;
      }
      if (view.draw) {
        view.draw = null;
        if (view.wrap.hasPointerCapture(event.pointerId)) view.wrap.releasePointerCapture(event.pointerId);
        updateDownload();
      }
    });

    view.wrap.addEventListener("pointercancel", () => {
      view.panStart = null;
      view.draw = null;
      view.viewport.classList.remove("is-panning");
    });
    view.wrap.addEventListener("mousedown", (event) => {
      if (event.button === 1) event.preventDefault();
    });
    view.wrap.addEventListener("auxclick", (event) => {
      if (event.button === 1) event.preventDefault();
    });
  }

  function resetEdits() {
    if (!state.resultReady || !state.resultBitmap) return;
    state.resultCtx.clearRect(0, 0, resultCanvas.width, resultCanvas.height);
    state.resultCtx.drawImage(state.resultBitmap, 0, 0);
    clearKeepOverlay();
    updateDownload();
  }

  async function refine() {
    if (!state.resultReady || state.busy) return;
    const sourceBlob = await new Promise((resolve) =>
      resultCanvas.toBlob(resolve, "image/png")
    );
    if (!sourceBlob) return;
    const form = new FormData();
    form.append("file", sourceBlob, "current.png");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 180000);

    setBusy(true);
    busyLabel.textContent = "优化边缘中";
    setLive("正在优化边缘");
    try {
      const response = await fetch("api/refine", {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = "优化边缘失败，请重试";
        try {
          const payload = await response.json();
          if (payload && typeof payload.detail === "string") message = payload.detail;
        } catch {}
        throw new Error(message);
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error("返回结果为空");
      const bitmap = await createImageBitmap(blob);
      beginResult(bitmap, blob, state.file);
      setLive("边缘优化完成");
    } catch (error) {
      if (error && error.name === "AbortError") {
        showToast("处理超时，请重试");
      } else {
        showToast(error && error.message ? error.message : "优化边缘失败，请重试");
      }
      setLive("优化失败");
    } finally {
      window.clearTimeout(timeout);
      setBusy(false);
    }
  }

  dropzone.addEventListener("click", () => {
    if (!state.file && !state.busy) fileInput.click();
  });

  dropzone.addEventListener("keydown", (event) => {
    if (state.file) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!state.busy) fileInput.click();
    }
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) acceptFile(file);
    fileInput.value = "";
  });

  replaceBtn.addEventListener("click", () => fileInput.click());
  cutoutBtn.addEventListener("click", () => {
    if (state.resultReady) {
      refine();
    } else {
      cutout();
    }
  });
  resetBtn.addEventListener("click", resetEdits);

  brushSize.addEventListener("input", () => {
    brushValue.textContent = brushSize.value;
  });

  ["dragenter", "dragover", "dragleave", "drop"].forEach((type) => {
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  });

  dropzone.addEventListener("dragenter", () => {
    state.dragDepth += 1;
    dropzone.classList.add("is-dragging");
  });

  dropzone.addEventListener("dragleave", () => {
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) dropzone.classList.remove("is-dragging");
  });

  dropzone.addEventListener("drop", (event) => {
    state.dragDepth = 0;
    dropzone.classList.remove("is-dragging");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) acceptFile(file);
  });

  window.addEventListener("resize", () => {
    for (const view of [sourceView, resultView]) {
      if (!view.width) continue;
      view.zoom = 1;
      fitView(view);
    }
  });

  window.addEventListener("beforeunload", () => {
    if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
    state.resultBitmap?.close?.();
  });

  setupView(sourceView);
  setupView(resultView);
  updateControls();
})();
