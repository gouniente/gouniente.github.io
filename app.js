// 等下一步建立好 Cloudflare Worker 後，將網址貼到這裡即可啟用網頁一鍵觸發
const WORKER_URL = "https://flickr-to-b2.gou-mail2.workers.dev";

const PAGE_SIZE = 40;
let allImages = [];
let filteredImages = [];
let currentPage = 1;
const selectedIds = new Set();

let currentMode = "b2";
let previewImages = [];
let previewPage = 1;
let previewHasMore = false;
const previewSelected = new Map();

const MOCK_DATA = Array.from({ length: 12 }, (_, i) => {
  const num = 1000 + i;
  const day = String(i + 1).padStart(2, "0");
  return {
    id: `demo_${num}`,
    title: `範例風景攝影 #${i + 1}`,
    album: i % 2 === 0 ? "2026 日本旅行" : "日常隨拍",
    date_taken: `2026-05-${day} 12:00:00`,
    thumb_url: `https://picsum.photos/seed/demo${i}/400/300`,
    full_url: `https://picsum.photos/seed/demo${i}/1600/1200`,
    width: 2048,
    height: 1536
  };
});

async function init() {
  const noteEl = document.getElementById("dataSourceNote");
  try {
    const res = await fetch(`./data/images.json?t=${Date.now()}`);
    if (!res.ok) throw new Error("No JSON");
    allImages = await res.json();
    if (noteEl) noteEl.textContent = "資料來源：data/images.json";
  } catch (err) {
    allImages = MOCK_DATA;
    if (noteEl) noteEl.textContent = "⚠️ 目前顯示為預覽範例資料（待執行 Actions 產生 data/images.json 後自動切換）";
  }

  populateAlbums();
  applyFilters();
  setupSyncPanel();
}

function setupSyncPanel() {
  const saltInput = document.getElementById("saltInput");
  const targetInput = document.getElementById("flickrTargetInput");
  const albumInput = document.getElementById("flickrAlbumInput");
  const badge = document.getElementById("whitelistStatusBadge");
  const triggerBtn = document.getElementById("triggerSyncBtn");
  const fetchPreviewBtn = document.getElementById("fetchPreviewBtn");

  if (!saltInput || !targetInput || !badge || !triggerBtn) return;

  saltInput.value = localStorage.getItem("flickr_whitelist_salt") || "";
  targetInput.value = "83703647@N00";

  function setBadge(type, text) {
    badge.textContent = text;
    if (type === "ok") {
      badge.style.background = "rgba(16, 185, 129, 0.18)";
      badge.style.color = "#34d399";
      badge.style.border = "1px solid #10b981";
    } else if (type === "warn") {
      badge.style.background = "rgba(245, 158, 11, 0.18)";
      badge.style.color = "#fbbf24";
      badge.style.border = "1px solid #f59e0b";
    } else {
      badge.style.background = "rgba(239, 68, 68, 0.18)";
      badge.style.color = "#f87171";
      badge.style.border = "1px solid #ef4444";
    }
  }

  function validateInput() {
    const salt = saltInput.value.trim();
    const rawTarget = targetInput.value.trim();

    if (!rawTarget) {
      badge.style.display = "none";
      triggerBtn.disabled = true;
      if (fetchPreviewBtn) fetchPreviewBtn.disabled = true;
      return;
    }

    badge.style.display = "inline-block";

    if (!salt) {
      setBadge("warn", "⚠️ 請輸入通行 Salt Key（Worker 驗證用）");
      triggerBtn.disabled = true;
      if (fetchPreviewBtn) fetchPreviewBtn.disabled = true;
      return;
    }

    const isValidFormat = /\b\d+@N\d+\b/i.test(rawTarget) || /flickr\.com\//i.test(rawTarget);
    if (isValidFormat) {
      setBadge("ok", "✅ 格式正確，可送出抓圖任務");
      triggerBtn.disabled = false;
      if (fetchPreviewBtn) fetchPreviewBtn.disabled = false;
    } else {
      setBadge("err", "❌ 格式不符：請輸入 Flickr User ID（如 83703647@N00）或網址");
      triggerBtn.disabled = true;
      if (fetchPreviewBtn) fetchPreviewBtn.disabled = true;
    }
  }

  saltInput.addEventListener("input", () => {
    localStorage.setItem("flickr_whitelist_salt", saltInput.value.trim());
    validateInput();
  });

  targetInput.addEventListener("input", validateInput);
  validateInput();

  triggerBtn.addEventListener("click", async () => {
    if (currentMode === "preview" && previewSelected.size > 0) {
      await syncSelectedToB2();
      return;
    }

    const salt = saltInput.value.trim();
    const target = targetInput.value.trim();
    const albumTarget = albumInput ? albumInput.value.trim() : "";

    if (!WORKER_URL) {
      alert(
        "格式驗證通過！\n\n" +
        `目標帳號：${target}\n` +
        `指定相簿：${albumTarget || "全部公開照片"}\n\n` +
        "目前尚未填入 WORKER_URL，你現在可以直接先去 GitHub Actions 分頁按 Run workflow 測試抓圖！"
      );
      return;
    }

    triggerBtn.disabled = true;
    triggerBtn.textContent = "傳送中...";

    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          salt_key: salt,
          target: target,
          album_target: albumTarget
        })
      });
      const data = await res.json();

      if (res.ok) {
        showToast("🚀 任務已送出！雲端正在搬運圖片");
        if (albumInput) albumInput.value = "";
      } else {
        alert(`觸發失敗：${data.error || "Salt Key 錯誤或系統異常"}`);
      }
    } catch (err) {
      alert("無法連線至觸發伺服器，請檢查網路或 WORKER_URL 設定。");
    } finally {
      triggerBtn.textContent = "送出抓圖任務";
      validateInput();
    }
  });

  if (fetchPreviewBtn) {
    fetchPreviewBtn.addEventListener("click", async () => {
      previewPage = 1;
      previewImages = [];
      previewSelected.clear();
      switchMode("preview");
      await fetchFlickrPreview(1);
    });
  }

  document.getElementById("loadMorePreviewBtn")?.addEventListener("click", async () => {
    await fetchFlickrPreview(previewPage + 1);
  });
}

function populateAlbums() {
  const albumSelect = document.getElementById("albumSelect");
  if (!albumSelect) return;
  const albums = [...new Set(allImages.map(img => img.album).filter(Boolean))];
  albums.forEach(album => {
    const opt = document.createElement("option");
    opt.value = album;
    opt.textContent = album;
    albumSelect.appendChild(opt);
  });
}

function applyFilters() {
  const searchEl = document.getElementById("searchInput");
  const albumEl = document.getElementById("albumSelect");
  const sortEl = document.getElementById("sortSelect");

  const keyword = searchEl ? searchEl.value.trim().toLowerCase() : "";
  const selectedAlbum = albumEl ? albumEl.value : "ALL";
  const sortOrder = sortEl ? sortEl.value : "newest";

  filteredImages = allImages.filter(img => {
    const matchAlbum = selectedAlbum === "ALL" || img.album === selectedAlbum;
    const matchKeyword = !keyword ||
      (img.title && img.title.toLowerCase().includes(keyword)) ||
      (img.id && img.id.toLowerCase().includes(keyword));
    return matchAlbum && matchKeyword;
  });

  const ts = img => Date.parse((img.date_taken || "").replace(" ", "T")) || 0;
  filteredImages = [...filteredImages].sort((a, b) =>
    sortOrder === "oldest" ? ts(a) - ts(b) : ts(b) - ts(a)
  );

  const badgeEl = document.getElementById("totalBadge");
  if (badgeEl) badgeEl.textContent = `共 ${allImages.length} 張`;
  currentPage = 1;
  renderGallery();
}

function renderGallery() {
  const grid = document.getElementById("galleryGrid");
  if (!grid) return;
  grid.innerHTML = "";

  const totalPages = Math.max(1, Math.ceil(filteredImages.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const start = (currentPage - 1) * PAGE_SIZE;
  const pageItems = filteredImages.slice(start, start + PAGE_SIZE);

  const filterStatus = document.getElementById("filterStatus");
  if (filterStatus) {
    filterStatus.textContent = `符合條件共 ${filteredImages.length} 張（本頁顯示 ${pageItems.length} 張）`;
  }

  const pageIndicator = document.getElementById("pageIndicator");
  if (pageIndicator) pageIndicator.textContent = `第 ${currentPage} / ${totalPages} 頁`;

  const prevBtn = document.getElementById("prevPageBtn");
  const nextBtn = document.getElementById("nextPageBtn");
  if (prevBtn) prevBtn.disabled = currentPage <= 1;
  if (nextBtn) nextBtn.disabled = currentPage >= totalPages;

  pageItems.forEach(img => {
    const isSelected = selectedIds.has(img.id);
    const card = document.createElement("div");
    card.className = `card${isSelected ? " selected" : ""}`;

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "thumb-wrap";
    thumbWrap.onclick = () => toggleSelect(img.id);

    const cbWrap = document.createElement("div");
    cbWrap.className = "checkbox-overlay";
    cbWrap.onclick = (e) => e.stopPropagation();

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = isSelected;
    cb.onchange = () => toggleSelect(img.id);
    cbWrap.appendChild(cb);

    const previewBtn = document.createElement("button");
    previewBtn.className = "preview-btn";
    previewBtn.type = "button";
    previewBtn.textContent = "🔍 大圖";
    previewBtn.onclick = (e) => openLightbox(e, img);

    const imageEl = document.createElement("img");
    imageEl.src = img.thumb_url;
    imageEl.alt = img.title || img.id;
    imageEl.loading = "lazy";

    thumbWrap.appendChild(cbWrap);
    thumbWrap.appendChild(previewBtn);
    thumbWrap.appendChild(imageEl);

    const body = document.createElement("div");
    body.className = "card-body";

    const titleEl = document.createElement("div");
    titleEl.className = "card-title";
    titleEl.title = img.title || img.id;
    titleEl.textContent = img.title || img.id;

    const metaEl = document.createElement("div");
    metaEl.className = "card-meta";

    const albumSpan = document.createElement("span");
    albumSpan.textContent = img.album || "未分類";

    const sizeSpan = document.createElement("span");
    sizeSpan.textContent = `${img.width || 2048}px`;

    metaEl.appendChild(albumSpan);
    metaEl.appendChild(sizeSpan);

    const actionsEl = document.createElement("div");
    actionsEl.className = "card-actions";

    const copyUrlBtn = document.createElement("button");
    copyUrlBtn.type = "button";
    copyUrlBtn.textContent = "複製網址";
    copyUrlBtn.onclick = () => copySingle(img.full_url);

    const copyMdBtn = document.createElement("button");
    copyMdBtn.type = "button";
    copyMdBtn.textContent = "MD";
    copyMdBtn.onclick = () => copySingle(`![${img.title || "image"}](${img.full_url})`);

    actionsEl.appendChild(copyUrlBtn);
    actionsEl.appendChild(copyMdBtn);

    body.appendChild(titleEl);
    body.appendChild(metaEl);
    body.appendChild(actionsEl);

    card.appendChild(thumbWrap);
    card.appendChild(body);
    grid.appendChild(card);
  });

  updateBulkBar();
}

function toggleSelect(id) {
  if (selectedIds.has(id)) {
    selectedIds.delete(id);
  } else {
    selectedIds.add(id);
  }
  renderGallery();
}

function clearSelection() {
  selectedIds.clear();
  renderGallery();
}

function updateBulkBar() {
  const bar = document.getElementById("bulkBar");
  const countEl = document.getElementById("selectedCount");
  if (!bar || !countEl) return;
  const count = currentMode === "preview" ? previewSelected.size : selectedIds.size;
  countEl.textContent = count;
  if (count > 0) {
    bar.classList.add("visible");
  } else {
    bar.classList.remove("visible");
  }
}

function switchMode(mode) {
  currentMode = mode;
  document.getElementById("tabB2Btn")?.classList.toggle("active", mode === "b2");
  document.getElementById("tabPreviewBtn")?.classList.toggle("active", mode === "preview");

  const paginationWrap = document.getElementById("paginationWrap");
  const loadMoreWrap = document.getElementById("loadMoreWrap");
  const b2Actions = document.getElementById("b2BulkActions");
  const previewActions = document.getElementById("previewBulkActions");

  if (mode === "b2") {
    if (paginationWrap) paginationWrap.style.display = "flex";
    if (loadMoreWrap) loadMoreWrap.style.display = "none";
    if (b2Actions) b2Actions.style.display = "flex";
    if (previewActions) previewActions.style.display = "none";
    renderGallery();
  } else {
    if (paginationWrap) paginationWrap.style.display = "none";
    if (loadMoreWrap) loadMoreWrap.style.display = previewHasMore ? "flex" : "none";
    if (b2Actions) b2Actions.style.display = "none";
    if (previewActions) previewActions.style.display = "flex";
    renderPreviewGallery();
  }
  updateBulkBar();
}

async function fetchFlickrPreview(page = 1) {
  const salt = document.getElementById("saltInput")?.value.trim() || "";
  const target = document.getElementById("flickrTargetInput")?.value.trim() || "";
  const albumTarget = document.getElementById("flickrAlbumInput")?.value.trim() || "";
  const fetchBtn = document.getElementById("fetchPreviewBtn");
  const loadMoreBtn = document.getElementById("loadMorePreviewBtn");
  const statusEl = document.getElementById("filterStatus");

  if (!WORKER_URL) {
    alert("尚未設定 WORKER_URL");
    return;
  }

  if (fetchBtn) { fetchBtn.disabled = true; fetchBtn.textContent = "載入預覽中..."; }
  if (loadMoreBtn) { loadMoreBtn.disabled = true; loadMoreBtn.textContent = "載入中..."; }
  if (statusEl && page === 1) statusEl.textContent = "正在從 Flickr 取得預覽小圖...";

  try {
    const res = await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "list_flickr",
        salt_key: salt,
        target,
        album_target: albumTarget,
        page,
        per_page: 40
      })
    });
    const data = await res.json();
    if (!res.ok) {
      alert(`取得預覽失敗：${data.error || "Worker 尚未支援 list_flickr 或 Salt Key 錯誤"}`);
      return;
    }

    const items = Array.isArray(data.items) ? data.items : [];
    const existingIds = new Set(previewImages.map(x => x.id));
    items.forEach(item => {
      if (!existingIds.has(item.id)) previewImages.push(item);
    });
    previewPage = page;
    previewHasMore = Boolean(data.has_more);
    renderPreviewGallery();
  } catch (err) {
    alert("無法連線至 Worker 取得預覽清單，請檢查網路或 Worker 設定。");
  } finally {
    if (fetchBtn) { fetchBtn.disabled = false; fetchBtn.textContent = "🔍 取得預覽小圖"; }
    if (loadMoreBtn) { loadMoreBtn.disabled = false; loadMoreBtn.textContent = "載入更多預覽小圖"; }
  }
}

function renderPreviewGallery() {
  if (currentMode !== "preview") return;
  const grid = document.getElementById("galleryGrid");
  const statusEl = document.getElementById("filterStatus");
  const loadMoreWrap = document.getElementById("loadMoreWrap");
  if (!grid) return;

  if (statusEl) {
    statusEl.textContent = `Flickr 預覽：已載入 ${previewImages.length} 張（可上下滑動並勾選轉存至 B2）`;
  }
  if (loadMoreWrap) {
    loadMoreWrap.style.display = previewHasMore ? "flex" : "none";
  }

  grid.innerHTML = "";
  if (previewImages.length === 0) {
    grid.innerHTML = `<div style="grid-column: 1/-1; text-align:center; padding: 48px; color: var(--text-muted);">尚無預覽圖片，請在上方輸入帳號或相簿後點擊「🔍 取得預覽小圖」</div>`;
    updateBulkBar();
    return;
  }

  const syncedIds = new Set(allImages.map(x => x.id));
  previewImages.forEach(img => {
    const isSelected = previewSelected.has(img.id);
    const isSynced = syncedIds.has(img.id);
    const card = document.createElement("div");
    card.className = `card${isSelected ? " selected" : ""}`;

    card.innerHTML = `
      <div class="thumb-wrap">
        <div class="checkbox-overlay">
          <input type="checkbox" ${isSelected ? "checked" : ""} />
        </div>
        <button class="preview-btn">🔍 預覽</button>
        ${isSynced ? `<span class="badge-synced">已存在 B2</span>` : ""}
        <img src="${img.thumb_url}" alt="${img.title || img.id}" loading="lazy" />
      </div>
      <div class="card-body">
        <div class="card-title" title="${img.title || img.id}">${img.title || "(無標題)"}</div>
        <div class="card-meta">
          <span>ID: ${img.id}</span>
          <span>${img.date_taken ? img.date_taken.slice(0, 10) : ""}</span>
        </div>
      </div>
    `;

    const checkbox = card.querySelector('input[type="checkbox"]');
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) previewSelected.set(img.id, img.full_url || img.thumb_url);
      else previewSelected.delete(img.id);
      card.classList.toggle("selected", checkbox.checked);
      updateBulkBar();
    });

    card.querySelector(".thumb-wrap").addEventListener("click", (e) => {
      if (e.target.closest(".checkbox-overlay") || e.target.closest(".preview-btn")) return;
      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event("change"));
    });

    card.querySelector(".preview-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      openLightbox(e, { title: img.title || img.id, full_url: img.full_url || img.thumb_url });
    });

    grid.appendChild(card);
  });

  updateBulkBar();
}

function selectAllPreview() {
  previewImages.forEach(img => previewSelected.set(img.id, img.full_url || img.thumb_url));
  renderPreviewGallery();
}

function clearPreviewSelection() {
  previewSelected.clear();
  renderPreviewGallery();
}

async function syncSelectedToB2() {
  if (previewSelected.size === 0) return;
  const salt = document.getElementById("saltInput")?.value.trim() || "";
  const btn = document.getElementById("syncSelectedBtn");
  if (!salt) { alert("請先輸入通行 Salt Key"); return; }
  if (!WORKER_URL) { alert("尚未設定 WORKER_URL"); return; }

  const rawUrls = Array.from(previewSelected.values()).join("\n");
  if (btn) { btn.disabled = true; btn.textContent = "送出中..."; }

  try {
    const res = await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ salt_key: salt, raw_urls: rawUrls })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`🚀 已送出 ${previewSelected.size} 張圖片轉存至 B2！`);
      previewSelected.clear();
      renderPreviewGallery();
    } else {
      alert(`轉存失敗：${data.error || "Salt Key 錯誤或系統異常"}`);
    }
  } catch (err) {
    alert("無法連線至觸發伺服器，請檢查網路或 WORKER_URL 設定。");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "🚀 轉存選取項目至 B2"; }
  }
}

function copySingle(text) {
  navigator.clipboard.writeText(text)
    .then(() => showToast("已複製圖片外連網址！"))
    .catch(() => showToast("複製失敗，請檢查瀏覽器權限"));
}

function copySelected(format) {
  const chosen = allImages.filter(img => selectedIds.has(img.id));
  if (!chosen.length) return;
  const name = img => (img.title || img.id);
  let output = "";
  if (format === "url") {
    output = chosen.map(img => img.full_url).join("\n");
  } else if (format === "markdown") {
    output = chosen.map(img => `![${name(img)}](${img.full_url})`).join("\n");
  } else if (format === "html") {
    output = chosen.map(img =>
      `<img src="${img.full_url}" alt="${name(img).replace(/"/g, "&quot;")}" loading="lazy">`
    ).join("\n");
  }
  navigator.clipboard.writeText(output)
    .then(() => showToast(`已成功批量複製 ${chosen.length} 張圖片！`))
    .catch(() => showToast("複製失敗，請檢查瀏覽器權限"));
}

function openLightbox(event, img) {
  event.stopPropagation();
  const lb = document.getElementById("lightbox");
  if (!lb) return;
  document.getElementById("lightboxImg").src = img.full_url;
  document.getElementById("lightboxTitle").textContent = `${img.title || img.id} (${img.album || "未分類"})`;
  document.getElementById("lightboxCopyBtn").onclick = () => copySingle(img.full_url);
  lb.classList.add("open");
}

function closeLightbox(event) {
  if (event && event.target && event.target.id === "lightbox") {
    document.getElementById("lightbox").classList.remove("open");
  }
}

function showToast(msg) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2500);
}

const selectPageBtn = document.getElementById("selectPageBtn");
if (selectPageBtn) {
  selectPageBtn.addEventListener("click", () => {
    const start = (currentPage - 1) * PAGE_SIZE;
    const pageItems = filteredImages.slice(start, start + PAGE_SIZE);
    const allPageSelected = pageItems.every(img => selectedIds.has(img.id));
    pageItems.forEach(img => {
      if (allPageSelected) selectedIds.delete(img.id);
      else selectedIds.add(img.id);
    });
    renderGallery();
  });
}

document.getElementById("searchInput")?.addEventListener("input", applyFilters);
document.getElementById("albumSelect")?.addEventListener("change", applyFilters);
document.getElementById("sortSelect")?.addEventListener("change", applyFilters);

document.getElementById("prevPageBtn")?.addEventListener("click", () => {
  if (currentPage > 1) { currentPage--; renderGallery(); window.scrollTo(0, 0); }
});
document.getElementById("nextPageBtn")?.addEventListener("click", () => {
  currentPage++; renderGallery(); window.scrollTo(0, 0);
});

document.getElementById("lightbox")?.addEventListener("click", closeLightbox);
document.getElementById("lightboxCloseBtn")?.addEventListener("click", () => {
  document.getElementById("lightbox").classList.remove("open");
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.getElementById("lightbox")?.classList.remove("open");
});

init();
