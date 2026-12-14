(() => {
  "use strict";

  const searchInput = document.getElementById("searchInput");
  const toolGrid = document.getElementById("toolGrid");
  const emptyResults = document.getElementById("emptyResults");
  const loadError = document.getElementById("loadError");

  let tools = [];

  function renderTools() {
    toolGrid.replaceChildren();
    tools.forEach((tool) => {
      const card = document.createElement("a");
      card.className = "tool-card";
      card.href = tool.href || `/tools/${tool.slug}/`;
      card.title = tool.description || tool.name;
      card.dataset.search = [
        tool.name,
        tool.subtitle,
        tool.description,
        ...(tool.tags || []),
      ]
        .join(" ")
        .toLowerCase();

      const icon = document.createElement("span");
      icon.className = "tool-icon";
      const image = document.createElement("img");
      image.src = tool.icon_url;
      image.alt = "";
      image.loading = "lazy";
      icon.append(image);

      const name = document.createElement("span");
      name.className = "tool-name";
      name.textContent = tool.name;

      card.append(icon, name);
      toolGrid.append(card);
    });
    applyFilter();
  }

  function applyFilter() {
    const query = searchInput.value.trim().toLowerCase();
    let visible = 0;
    for (const card of toolGrid.querySelectorAll(".tool-card")) {
      const show = !query || card.dataset.search.includes(query);
      card.hidden = !show;
      if (show) visible += 1;
    }
    emptyResults.hidden = visible !== 0 || tools.length === 0;
  }

  async function loadTools() {
    try {
      const response = await fetch("/api/tools", {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      tools = await response.json();
      renderTools();
    } catch (error) {
      console.error(error);
      loadError.hidden = false;
    }
  }

  searchInput.addEventListener("input", applyFilter);

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const typing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable);

    if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      searchInput.focus();
      return;
    }
    if (event.key === "Escape" && target === searchInput) {
      searchInput.value = "";
      applyFilter();
      searchInput.blur();
    }
  });

  loadTools();
})();
