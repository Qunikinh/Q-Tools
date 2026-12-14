(() => {
  "use strict";

  const MAX_BYTES = 30 * 1024 * 1024;
  const MIN_BOX_PX = 10;
  const MAX_ZOOM = 4;

  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("fileInput");
  const emptyState = document.getElementById("emptyState");
  const imageViewport = document.getElementById("imageViewport");
  const imageCanvas = document.getElementById("imageCanvas");
  const sourcePreview = document.getElementById("sourcePreview");
  const boxOverlay = document.getElementById("boxOverlay");
  const drawBox = document.getElementById("drawBox");
  const replaceBtn = document.getElementById("replaceBtn");

  const rightTitle = document.getElementById("rightTitle");
  const boxCount = document.getElementById("boxCount");
  const repairStage = document.getElementById("repairStage");
  const repairEmpty = document.getElementById("repairEmpty");
  const repairList = document.getElementById("repairList");
  const resultView = document.getElementById("resultView");
  const resultPreview = document.getElementById("resultPreview");
  const editBtn = document.getElementById("editBtn");
  const downloadBtn = document.getElementById("downloadBtn");
  const busy = document.getElementById("busy");
  const toast = document.getElementById("toast");
  const liveStatus = document.getElementById("liveStatus");

  const styleTools = document.getElementById("styleTools");
  const fontSelect = document.getElementById("fontSelect");
  const sizeInput = document.getElementById("sizeInput");
  const weightSelect = document.getElementById("weightSelect");
  const colorInput = document.getElementById("colorInput");
  const italicInput = document.getElementById("italicInput");
  const verticalInput = document.getElementById("verticalInput");
  const generateBtn = document.getElementById("generateBtn");

  const state = {
    file: null,
    sourceUrl: null,
    resultUrl: null,
    imageWidth: 0,
    imageHeight: 0,
    fitScale: 1,
    zoom: 1,
    boxes: [],
    fonts: [],
    selected: -1,
    busy: false,
    dragDepth: 0,
    drawStart: null,
    panStart: null,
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
    }, 3800);
  }

  function setEmptyTitle(text) {
    const title = repairEmpty.querySelector(".empty-title");
    if (title) title.textContent = text;
  }

  function setRightTitle(text) {
    rightTitle.textContent = text;
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    busy.hidden = !isBusy;
    replaceBtn.disabled = isBusy;
    generateBtn.disabled = isBusy || state.selected < 0 || !state.boxes.length;
    styleTools.classList.toggle("is-disabled", isBusy || state.selected < 0);
    syncToolbar();
  }

  function revokeResult() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
    resultPreview.removeAttribute("src");
    resultView.hidden = true;
    downloadBtn.hidden = true;
    downloadBtn.removeAttribute("href");
    editBtn.hidden = true;
    generateBtn.hidden = false;
    setRightTitle("编辑文字");
  }

  function clearEditor() {
    revokeResult();
    state.boxes = [];
    state.fonts = [];
    state.selected = -1;
    state.zoom = 1;
    repairList.replaceChildren();
    repairList.hidden = true;
    resultView.hidden = true;
    repairEmpty.hidden = false;
    setEmptyTitle("上传后自动识别文字");
    boxCount.textContent = "0 处";
    boxOverlay.replaceChildren();
    drawBox.hidden = true;
    styleTools.classList.add("is-disabled");
    generateBtn.disabled = true;
    fontSelect.replaceChildren();
    setRightTitle("编辑文字");
    syncToolbar();
  }

  function setSource(file, url, image) {
    if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
    state.file = file;
    state.sourceUrl = url;
    state.imageWidth = image.naturalWidth;
    state.imageHeight = image.naturalHeight;
    state.zoom = 1;
    sourcePreview.src = url;
    sourcePreview.alt = file.name;
    emptyState.hidden = true;
    imageViewport.hidden = false;
    dropzone.classList.add("has-image");
    replaceBtn.hidden = false;
    requestAnimationFrame(layoutImage);
  }

  function layoutImage() {
    if (!state.imageWidth || !state.imageHeight || imageViewport.hidden) return;
    const width = Math.max(40, imageViewport.clientWidth);
    const height = Math.max(40, imageViewport.clientHeight);
    state.fitScale = Math.min(1, width / state.imageWidth, height / state.imageHeight);
    applyZoom(state.zoom);
  }

  function applyZoom(zoom) {
    state.zoom = Math.max(1, Math.min(MAX_ZOOM, zoom));
    const width = Math.max(1, Math.round(state.imageWidth * state.fitScale * state.zoom));
    const height = Math.max(1, Math.round(state.imageHeight * state.fitScale * state.zoom));
    imageCanvas.style.width = `${width}px`;
    imageCanvas.style.height = `${height}px`;
    imageViewport.classList.toggle("is-zoomed", state.zoom > 1.01);
    if (state.zoom <= 1.01) {
      imageViewport.scrollLeft = 0;
      imageViewport.scrollTop = 0;
    }
    renderOverlay();
  }

  function positionLabel(box) {
    const horizontal = box.x < 0.33 ? "左" : box.x > 0.66 ? "右" : "中";
    const vertical = box.y < 0.33 ? "上" : box.y > 0.66 ? "下" : "中";
    return `${horizontal}${vertical}`;
  }

  function renderOverlay() {
    boxOverlay.replaceChildren();
    state.boxes.forEach((box, index) => {
      const marker = document.createElement("div");
      marker.className = "auto-box";
      marker.classList.toggle("is-selected", index === state.selected);
      marker.style.left = `${box.x * 100}%`;
      marker.style.top = `${box.y * 100}%`;
      marker.style.width = `${box.w * 100}%`;
      marker.style.height = `${box.h * 100}%`;
      const number = document.createElement("span");
      number.className = "box-number";
      number.textContent = String(index + 1);
      marker.append(number);
      boxOverlay.append(marker);
    });
  }

  function renderFontOptions() {
    fontSelect.replaceChildren();
    for (const font of state.fonts) {
      const option = document.createElement("option");
      option.value = font;
      option.textContent = font;
      fontSelect.append(option);
    }
  }

  function applyCardStyle(index) {
    const box = state.boxes[index];
    const card = repairList.children[index];
    if (!box || !card) return;
    const textarea = card.querySelector(".repair-text");
    const styleLine = card.querySelector(".repair-style-line");
    const swatch = card.querySelector(".repair-swatch");
    const badge = card.querySelector(".repair-orientation");

    textarea.style.fontFamily = `"${box.font}", serif`;
    textarea.style.fontWeight = String(box.weight);
    textarea.style.fontStyle = box.italic ? "italic" : "normal";
    textarea.style.color = box.color;
    swatch.style.background = box.color;
    badge.textContent = box.vertical ? "竖排" : "横排";
    styleLine.lastElementChild.textContent = `${box.font} · ${box.weight} · ${box.size}px`;
  }

  function syncToolbar() {
    const box = state.boxes[state.selected];
    const enabled = Boolean(box) && !state.busy && resultView.hidden;
    for (const control of [fontSelect, sizeInput, weightSelect, colorInput, italicInput, verticalInput]) {
      control.disabled = !enabled;
    }
    styleTools.classList.toggle("is-disabled", !enabled);
    generateBtn.disabled = !enabled;
    if (!box) return;
    fontSelect.value = box.font;
    sizeInput.value = String(box.size);
    weightSelect.value = String(box.weight);
    colorInput.value = box.color;
    italicInput.checked = Boolean(box.italic);
    verticalInput.checked = Boolean(box.vertical);
  }

  function selectBox(index) {
    state.selected = index;
    for (const [i, card] of [...repairList.children].entries()) {
      card.classList.toggle("is-selected", i === index);
    }
    renderOverlay();
    syncToolbar();
  }

  function renderCards(selected = 0) {
    repairList.replaceChildren();
    state.boxes.forEach((box, index) => {
      const card = document.createElement("div");
      card.className = "repair-card";
      card.dataset.index = String(index);

      const head = document.createElement("div");
      head.className = "repair-card-head";
      const number = document.createElement("span");
      number.className = "repair-card-index";
      number.textContent = String(index + 1).padStart(2, "0");
      const badges = document.createElement("span");
      badges.className = "repair-card-badges";
      const orientation = document.createElement("span");
      orientation.className = "repair-orientation";
      const position = document.createElement("span");
      position.textContent = positionLabel(box);
      const remove = document.createElement("button");
      remove.className = "repair-delete";
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `删除第 ${index + 1} 个文字框`);
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        deleteBox(index);
      });
      badges.append(orientation, position);
      head.append(number, badges, remove);

      const textarea = document.createElement("textarea");
      textarea.className = "repair-text";
      textarea.spellcheck = false;
      textarea.rows = 2;
      textarea.placeholder = "输入文字";
      textarea.value = box.text;
      textarea.setAttribute("aria-label", `第 ${index + 1} 个文字框`);
      textarea.addEventListener("input", () => {
        state.boxes[index].text = textarea.value;
      });

      const styleLine = document.createElement("div");
      styleLine.className = "repair-style-line";
      const swatch = document.createElement("span");
      swatch.className = "repair-swatch";
      const styleText = document.createElement("span");
      styleLine.append(swatch, styleText);

      card.append(head, textarea, styleLine);
      card.addEventListener("click", () => selectBox(index));
      repairList.append(card);
      applyCardStyle(index);
    });

    repairList.hidden = false;
    repairEmpty.hidden = true;
    boxCount.textContent = `${state.boxes.length} 处`;
    setRightTitle("编辑文字");
    const clamped = Math.max(0, Math.min(selected, state.boxes.length - 1));
    selectBox(clamped);
  }

  function deleteBox(index) {
    state.boxes.splice(index, 1);
    if (!state.boxes.length) {
      state.selected = -1;
      repairList.replaceChildren();
      repairList.hidden = true;
      repairEmpty.hidden = false;
      setEmptyTitle("拖拽原图添加文字框");
      boxCount.textContent = "0 处";
      styleTools.classList.add("is-disabled");
      generateBtn.disabled = true;
      renderOverlay();
      syncToolbar();
      return;
    }
    renderCards(Math.min(index, state.boxes.length - 1));
  }

  function addManualBox(box) {
    const previous = state.boxes[state.selected];
    const vertical = box.h * state.imageHeight > box.w * state.imageWidth * 1.5;
    const heightPx = box.h * state.imageHeight;
    state.boxes.push({
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      text: "",
      font: previous ? previous.font : "Noto Serif CJK SC",
      size: Math.max(8, Math.min(400, Math.round(heightPx * 0.82))),
      weight: previous ? previous.weight : 400,
      italic: false,
      vertical,
      color: previous ? previous.color : "#000000",
      confidence: 1,
    });
    renderCards(state.boxes.length - 1);
    setLive("已添加文字框");
  }

  function currentDrawBox() {
    if (!state.drawStart) return null;
    const { x1, y1, x2, y2 } = state.drawStart;
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.abs(x2 - x1),
      h: Math.abs(y2 - y1),
    };
  }

  function imagePoint(event) {
    const rect = imageCanvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }

  function drawDraft() {
    const box = currentDrawBox();
    if (!box) return;
    drawBox.hidden = false;
    drawBox.style.left = `${box.x * 100}%`;
    drawBox.style.top = `${box.y * 100}%`;
    drawBox.style.width = `${box.w * 100}%`;
    drawBox.style.height = `${box.h * 100}%`;
  }

  imageCanvas.addEventListener("pointerdown", (event) => {
    if (!state.file || state.busy) return;
    if (event.button === 1) {
      event.preventDefault();
      state.panStart = {
        x: event.clientX,
        y: event.clientY,
        left: imageViewport.scrollLeft,
        top: imageViewport.scrollTop,
      };
      imageCanvas.setPointerCapture(event.pointerId);
      imageViewport.classList.add("is-panning");
      return;
    }
    if (event.button !== 0 || !resultView.hidden) return;
    event.preventDefault();
    const point = imagePoint(event);
    state.drawStart = { x1: point.x, y1: point.y, x2: point.x, y2: point.y };
    imageCanvas.setPointerCapture(event.pointerId);
    drawDraft();
  });

  imageCanvas.addEventListener("pointermove", (event) => {
    if (state.panStart) {
      event.preventDefault();
      imageViewport.scrollLeft = state.panStart.left - (event.clientX - state.panStart.x);
      imageViewport.scrollTop = state.panStart.top - (event.clientY - state.panStart.y);
      return;
    }
    if (!state.drawStart) return;
    event.preventDefault();
    const point = imagePoint(event);
    state.drawStart.x2 = point.x;
    state.drawStart.y2 = point.y;
    drawDraft();
  });

  function finishDraw(event) {
    if (!state.drawStart) return;
    const box = currentDrawBox();
    state.drawStart = null;
    drawBox.hidden = true;
    if (event && imageCanvas.hasPointerCapture(event.pointerId)) {
      imageCanvas.releasePointerCapture(event.pointerId);
    }
    if (!box) return;
    if (box.w * state.imageWidth < MIN_BOX_PX || box.h * state.imageHeight < MIN_BOX_PX) return;
    addManualBox(box);
  }

  function finishPointer(event) {
    if (state.panStart) {
      state.panStart = null;
      imageViewport.classList.remove("is-panning");
      if (imageCanvas.hasPointerCapture(event.pointerId)) {
        imageCanvas.releasePointerCapture(event.pointerId);
      }
      return;
    }
    finishDraw(event);
  }

  imageCanvas.addEventListener("pointerup", finishPointer);
  imageCanvas.addEventListener("pointercancel", () => {
    state.drawStart = null;
    state.panStart = null;
    drawBox.hidden = true;
    imageViewport.classList.remove("is-panning");
  });
  imageCanvas.addEventListener("mousedown", (event) => {
    if (event.button === 1) event.preventDefault();
  });
  imageCanvas.addEventListener("auxclick", (event) => {
    if (event.button === 1) event.preventDefault();
  });

  imageViewport.addEventListener(
    "wheel",
    (event) => {
      if (!state.file || state.busy) return;
      event.preventDefault();
      const oldWidth = imageCanvas.clientWidth;
      const oldHeight = imageCanvas.clientHeight;
      if (!oldWidth || !oldHeight) return;
      const rect = imageViewport.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const xRatio = (imageViewport.scrollLeft + cursorX) / oldWidth;
      const yRatio = (imageViewport.scrollTop + cursorY) / oldHeight;
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
      const next = Math.max(1, Math.min(MAX_ZOOM, state.zoom * factor));
      if (Math.abs(next - state.zoom) < 0.01) return;
      applyZoom(next);
      requestAnimationFrame(() => {
        imageViewport.scrollLeft = xRatio * imageCanvas.clientWidth - cursorX;
        imageViewport.scrollTop = yRatio * imageCanvas.clientHeight - cursorY;
      });
    },
    { passive: false }
  );

  function editSelected(update) {
    const box = state.boxes[state.selected];
    if (!box) return;
    update(box);
    applyCardStyle(state.selected);
    syncToolbar();
  }

  fontSelect.addEventListener("change", () => editSelected((box) => {
    box.font = fontSelect.value;
  }));
  sizeInput.addEventListener("change", () => editSelected((box) => {
    box.size = Math.max(8, Math.min(400, Number(sizeInput.value) || 32));
  }));
  weightSelect.addEventListener("change", () => editSelected((box) => {
    box.weight = Number(weightSelect.value) === 700 ? 700 : 400;
  }));
  colorInput.addEventListener("input", () => editSelected((box) => {
    box.color = colorInput.value;
  }));
  italicInput.addEventListener("change", () => editSelected((box) => {
    box.italic = italicInput.checked;
  }));
  verticalInput.addEventListener("change", () => editSelected((box) => {
    box.vertical = verticalInput.checked;
  }));

  async function analyze(file) {
    const form = new FormData();
    form.append("file", file, file.name);
    setBusy(true);

    try {
      const response = await fetch("api/analyze", { method: "POST", body: form });
      if (!response.ok) {
        let message = "文字识别失败，请重试";
        try {
          const payload = await response.json();
          if (payload && typeof payload.detail === "string") message = payload.detail;
        } catch {}
        throw new Error(message);
      }
      const data = await response.json();
      state.imageWidth = Number(data.width) || state.imageWidth;
      state.imageHeight = Number(data.height) || state.imageHeight;
      state.fonts = Array.isArray(data.fonts) ? data.fonts : [];
      state.boxes = Array.isArray(data.boxes) ? data.boxes : [];
      renderFontOptions();
      if (!state.boxes.length) {
        setEmptyTitle("未识别到文字，可在原图拖拽添加");
        repairEmpty.hidden = false;
        boxCount.textContent = "0 处";
        showToast("未识别到文字，可在原图拖拽添加");
        return;
      }
      renderCards(0);
      setLive(`已识别 ${state.boxes.length} 处文字`);
    } catch (error) {
      setEmptyTitle("文字识别失败，请重试");
      repairEmpty.hidden = false;
      showToast(error && error.message ? error.message : "文字识别失败，请重试");
    } finally {
      setBusy(false);
      layoutImage();
    }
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
    const image = new Image();
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) {
        URL.revokeObjectURL(url);
        showToast("输入的不是图片，无法处理");
        return;
      }
      setSource(file, url, image);
      clearEditor();
      setEmptyTitle("正在识别文字…");
      analyze(file);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      showToast("输入的不是图片，无法处理");
    };
    image.src = url;
  }

  async function generate() {
    if (!state.file || !state.boxes.length || state.busy) return;
    const form = new FormData();
    form.append("file", state.file, state.file.name);
    form.append("boxes", JSON.stringify(state.boxes));
    setBusy(true);

    try {
      const response = await fetch("api/render", { method: "POST", body: form });
      if (!response.ok) {
        let message = "生成新图失败，请重试";
        try {
          const payload = await response.json();
          if (payload && typeof payload.detail === "string") message = payload.detail;
        } catch {}
        throw new Error(message);
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error("返回结果为空");

      revokeResult();
      state.resultUrl = URL.createObjectURL(blob);
      resultPreview.src = state.resultUrl;
      resultPreview.alt = `${state.file.name} 处理结果`;
      resultView.hidden = false;
      repairList.hidden = true;
      repairEmpty.hidden = true;
      setRightTitle("处理结果");
      downloadBtn.href = state.resultUrl;
      downloadBtn.download = `${(state.file.name.replace(/\.[^.]+$/, "") || "image")}_edited.png`;
      downloadBtn.hidden = false;
      editBtn.hidden = false;
      generateBtn.hidden = true;
      setLive("处理完成");
    } catch (error) {
      showToast(error && error.message ? error.message : "生成新图失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  function backToEdit() {
    resultView.hidden = true;
    repairList.hidden = false;
    repairEmpty.hidden = true;
    editBtn.hidden = true;
    generateBtn.hidden = false;
    setRightTitle("编辑文字");
    syncToolbar();
  }

  generateBtn.addEventListener("click", generate);
  editBtn.addEventListener("click", backToEdit);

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
    if (!state.file) return;
    if (state.zoom > 1.01) {
      state.zoom = 1;
    }
    layoutImage();
  });

  window.addEventListener("beforeunload", () => {
    if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  });

  clearEditor();
})();
