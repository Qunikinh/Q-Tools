(() => {
  "use strict";

  const MAX_BYTES = 30 * 1024 * 1024;
  const TARGET_LABELS = { "480p": "480p", "720p": "720p", "1080p": "1080p", "2k": "2K" };

  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("fileInput");
  const sourcePreview = document.getElementById("sourcePreview");
  const sourceMeta = document.getElementById("sourceMeta");
  const sourceName = document.getElementById("sourceName");
  const sourceDims = document.getElementById("sourceDims");
  const emptyState = document.getElementById("emptyState");
  const replaceBtn = document.getElementById("replaceBtn");

  const targetGroup = document.getElementById("targetGroup");
  const processBtn = document.getElementById("processBtn");
  const processLabel = processBtn.querySelector(".btn-label");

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
    sourceUrl: null,
    resultUrl: null,
    target: "1080p",
    busy: false,
    dragDepth: 0,
    toastTimer: null,
  };

  function showToast(message) {
    window.clearTimeout(state.toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    state.toastTimer = window.setTimeout(() => {
      toast.hidden = true;
    }, 3600);
  }

  function setLive(message) {
    liveStatus.textContent = message;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "";
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatDims(w, h) {
    return `${w} × ${h}`;
  }

  function setTarget(target) {
    if (!(target in TARGET_LABELS)) return;
    state.target = target;
    targetGroup.querySelectorAll("button").forEach((button) => {
      const active = button.dataset.target === target;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function setBusy(isBusy) {
    state.busy = isBusy;
    processBtn.disabled = isBusy || !state.file;
    processBtn.classList.toggle("is-busy", isBusy);
    processLabel.textContent = isBusy ? "处理中" : "开始处理";
    busy.hidden = !isBusy;
    replaceBtn.disabled = isBusy;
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
      state.sourceUrl = url;

      sourcePreview.src = url;
      sourcePreview.alt = file.name;
      sourcePreview.hidden = false;
      emptyState.hidden = true;
      dropzone.classList.add("has-image");
      replaceBtn.hidden = false;

      sourceName.textContent = file.name;
      sourceName.title = file.name;
      sourceDims.textContent = `${formatDims(probe.naturalWidth, probe.naturalHeight)} · ${formatBytes(file.size)}`;
      sourceMeta.hidden = false;

      resetResult();
      setBusy(false);
      setLive(`已选择 ${file.name}`);
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      showToast("无法读取这张图片");
    };
    probe.src = url;
  }

  async function processImage() {
    if (!state.file || state.busy) return;
    const file = state.file;
    const target = state.target;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 180000);

    const form = new FormData();
    form.append("file", file, file.name);
    form.append("target", target);

    setBusy(true);
    resetResult();
    setLive("正在处理图片");

    try {
      const response = await fetch("api/upscale", {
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
      resultPreview.alt = `${file.name} 处理结果`;
      resultPreview.hidden = false;
      resultEmpty.hidden = true;

      const isAi = engine.startsWith("realesr");
      engineBadge.textContent = isAi ? "AI" : "Lanczos";
      engineBadge.title = engine;
      engineBadge.classList.toggle("is-lanczos", !isAi);
      resultDims.textContent = width && height ? formatDims(width, height) : "";
      resultTime.textContent = elapsed ? `${(elapsed / 1000).toFixed(1)}s` : "";
      resultMeta.hidden = false;

      const stem = file.name.replace(/\.[^.]+$/, "") || "image";
      downloadBtn.href = state.resultUrl;
      downloadBtn.download = `${stem}_${TARGET_LABELS[target]}.png`;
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

  dropzone.addEventListener("click", () => fileInput.click());

  dropzone.addEventListener("keydown", (event) => {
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

  targetGroup.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-target]");
    if (!button || state.busy) return;
    setTarget(button.dataset.target);
  });

  processBtn.addEventListener("click", processImage);

  window.addEventListener("beforeunload", () => {
    if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  });

  setTarget("1080p");
  setBusy(false);
})();
