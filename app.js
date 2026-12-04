// 等下一步建立好 Cloudflare Worker 後，將網址貼到這裡即可啟用網頁一鍵觸發
const WORKER_URL = "https://flickr-to-b2.gou-mail2.workers.dev";

const PAGE_SIZE = 40;
let allImages = [];
let filteredImages = [];
let currentPage = 1;
const selectedIds = new Set();

const MOCK_DATA = Array.from({ length: 12 }, (_, i) => {
  const num = 1000 + i;
  const day = String(i + 1).padStart(2, "0");
  return {
    id: `demo_${num}`,
    title: `範例風景攝影 #${i + 1}`,
    album: i % 2 === 0 ? "2026 日本旅行" : "日常隨拍",
    date_taken: `2026-05-${day} 12:00:00`,
    thumb_url: `https://picsum.photos{i}/400/300`,
    full_url: `https://backblazeb2.com{num}.webp`,
    width: 2048,
    height: 1536
  };
});

async function init() {
  try {
    const res = await fetch(`./data/images.json?t=${Date.now()}`);
    if (!res.ok) throw new Error("No JSON");
    allImages = await res.json();
    const noteEl = document.getElementById("dataSourceNote");
    if (noteEl) noteEl.textContent = "資料來源：data/images.json";
  } catch (err) {
    allImages = MOCK_DATA;
    const noteEl = document.getElementById("dataSourceNote");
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
      return;
    }

    badge.style.display = "inline-block";

    if (!salt) {
      setBadge("warn", "⚠️ 請輸入通行 Salt Key（Worker 驗證用）");
      triggerBtn.disabled = true;
      return;
    }

    const isValidFormat = /\b\d+@N\d+\b/i.test(rawTarget) || rawTarget.includes("://flickr.com");
    if (isValidFormat) {
      setBadge("ok", "✅ 格式正確，可送出抓圖任務");
      triggerBtn.disabled = false;
    } else {
      setBadge("err", "❌ 格式不符：請輸入 Flickr User ID（如 83703647@N00）或網址");
      triggerBtn.disabled = true;
    }
  }

  saltInput.addEventListener("input", () => {
    localStorage.setItem("flickr_whitelist_salt", saltInput.value.trim());
    validateInput();
  });

  targetInput.addEventListener("input", validateInput);
  validateInput();

  triggerBtn.addEventListener("click", async () => {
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

  if (sortOrder === "oldest") {
    filteredImages = [...filteredImages].reverse();
  }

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
  countEl.textContent = selectedIds.size;
  if (selectedIds.size > 0) {
    bar.classList.add("visible");
  } else {
    bar.classList.remove("visible");
  }
}

function copySingle(text) {
  navigator.clipboard.writeText(text).then(() => {
showToast("已複製圖片外連網址！");
});
}
function copySelected(format) {
const chosen = allImages.filter(img => selectedIds.has(img.id));
if (!chosen.length) return;
let output = "";
if (format === "url") {
output = chosen.map(img => img.full_url).join("\n");
} else if (format === "markdown") {
output = chosen.map(img => ![${img.title || img.id}](${img.full_url})).join("\n");
} else if (format === "html") {
output = chosen.map(img => <img src="${img.full_url}" alt="${(img.title || img.id).replace(/"/g, "")}" loading="lazy">).join("\n");
}
navigator.clipboard.writeText(output).then(() => {
showToast(已成功批量複製 ${chosen.length} 張圖片！);
});
}
function openLightbox(event, img) {
event.stopPropagation();
const lb = document.getElementById("lightbox");
if (!lb) return;
document.getElementById("lightboxImg").src = img.full_url;
document.getElementById("lightboxTitle").textContent = ${img.title || img.id} (${img.album || "未分類"});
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
if (allPageSelected) {
selectedIds.delete(img.id);
} else {
selectedIds.add(img.id);
}
});
renderGallery();
});
}
const searchInput = document.getElementById("searchInput");
if (searchInput) searchInput.addEventListener("input", applyFilters);
const albumSelect = document.getElementById("albumSelect");
if (albumSelect) albumSelect.addEventListener("change", applyFilters);
const sortSelect = document.getElementById("sortSelect");
if (sortSelect) sortSelect.addEventListener("change", applyFilters);
const prevPageBtn = document.getElementById("prevPageBtn");
if (prevPageBtn) {
prevPageBtn.addEventListener("click", () => {
if (currentPage > 1) { currentPage--; renderGallery(); window.scrollTo(0, 0); }
});
}
const nextPageBtn = document.getElementById("nextPageBtn");
if (nextPageBtn) {
nextPageBtn.addEventListener("click", () => {
currentPage++; renderGallery(); window.scrollTo(0, 0);
});
}
const lightboxEl = document.getElementById("lightbox");
if (lightboxEl) lightboxEl.addEventListener("click", closeLightbox);
const lightboxCloseBtn = document.getElementById("lightboxCloseBtn");
if (lightboxCloseBtn) {
lightboxCloseBtn.addEventListener("click", () => {
document.getElementById("lightbox").classList.remove("open");
});
}
document.addEventListener("keydown", (e) => {
if (e.key === "Escape") {
const lb = document.getElementById("lightbox");
if (lb) lb.classList.remove("open");
}
});
init();
