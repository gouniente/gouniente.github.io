const PAGE_SIZE = 40;
let allImages = [];
let filteredImages = [];
let currentPage = 1;
const selectedIds = new Set();

const MOCK_DATA = Array.from({ length: 12 }, (_, i) => ({
  id: `demo_${1000 + i}`,
  title: `範例風景攝影 #${i + 1}`,
  album: i % 2 === 0 ? "2026 日本旅行" : "日常隨拍",
  date_taken: `2026-05-${String(i + 1).padStart(2, '0')} 12:00:00`,
  thumb_url: `https://picsum.photos{i}/400/300`,
  full_url: `https://backblazeb2.com{1000 + i}.webp`,
  width: 2048,
  height: 1536
}));

async function init() {
  try {
    const res = await fetch('./data/images.json?t=' + Date.now());
    if (!res.ok) throw new Error('尚未建立 images.json');
    allImages = await res.json();
    document.getElementById('dataSourceNote').textContent = '資料來源：data/images.json';
  } catch (err) {
    allImages = MOCK_DATA;
    document.getElementById('dataSourceNote').innerHTML =
      '⚠️ 目前顯示為<strong>預覽範例資料</strong>（待執行同步產生 <code>data/images.json</code> 後自動切換）';
  }

  populateAlbums();
  applyFilters();
}

function populateAlbums() {
  const albumSelect = document.getElementById('albumSelect');
  const albums = [...new Set(allImages.map(img => img.album).filter(Boolean))];
  albums.forEach(album => {
    const opt = document.createElement('option');
    opt.value = album;
    opt.textContent = album;
    albumSelect.appendChild(opt);
  });
}

function applyFilters() {
  const keyword = document.getElementById('searchInput').value.trim().toLowerCase();
  const selectedAlbum = document.getElementById('albumSelect').value;
  const sortOrder = document.getElementById('sortSelect').value;

  filteredImages = allImages.filter(img => {
    const matchAlbum = selectedAlbum === 'ALL' || img.album === selectedAlbum;
    const matchKeyword = !keyword ||
      (img.title && img.title.toLowerCase().includes(keyword)) ||
      (img.id && img.id.toLowerCase().includes(keyword));
    return matchAlbum && matchKeyword;
  });

  if (sortOrder === 'oldest') {
    filteredImages = [...filteredImages].reverse();
  }

  document.getElementById('totalBadge').textContent = `共 ${allImages.length} 張`;
  currentPage = 1;
  renderGallery();
}

function renderGallery() {
  const grid = document.getElementById('galleryGrid');
  grid.innerHTML = '';

  const totalPages = Math.max(1, Math.ceil(filteredImages.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;

  const start = (currentPage - 1) * PAGE_SIZE;
  const pageItems = filteredImages.slice(start, start + PAGE_SIZE);

  document.getElementById('filterStatus').textContent =
    `符合條件共 ${filteredImages.length} 張（本頁顯示 ${pageItems.length} 張）`;
  document.getElementById('pageIndicator').textContent = `第 ${currentPage} / ${totalPages} 頁`;
  document.getElementById('prevPageBtn').disabled = currentPage <= 1;
  document.getElementById('nextPageBtn').disabled = currentPage >= totalPages;

  pageItems.forEach(img => {
    const isSelected = selectedIds.has(img.id);
    const card = document.createElement('div');
    card.className = `card ${isSelected ? 'selected' : ''}`;
    card.dataset.id = img.id;

    card.innerHTML = `
      <div class="thumb-wrap" onclick="toggleSelect('${img.id}')">
        <div class="checkbox-overlay" onclick="event.stopPropagation()">
          <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="toggleSelect('${img.id}')" />
        </div>
        <button class="preview-btn" onclick="openLightbox(event, '${img.id}')">🔍 大圖</button>
        <img src="${img.thumb_url}" alt="${escapeHtml(img.title || img.id)}" loading="lazy" />
      </div>
      <div class="card-body">
        <div class="card-title" title="${escapeHtml(img.title || img.id)}">${escapeHtml(img.title || img.id)}</div>
        <div class="card-meta">
          <span>${escapeHtml(img.album || '未分類')}</span>
          <span>${img.width || 2048}px</span>
        </div>
        <div class="card-actions">
          <button onclick="copySingle('${img.full_url}')">複製網址</button>
          <button onclick="copySingle('![${escapeHtml(img.title || 'image')}](${img.full_url})')">MD</button>
        </div>
      </div>
    `;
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

document.getElementById('selectPageBtn').addEventListener('click', () => {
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

function clearSelection() {
  selectedIds.clear();
  renderGallery();
}

function updateBulkBar() {
  const bar = document.getElementById('bulkBar');
  const countEl = document.getElementById('selectedCount');
  countEl.textContent = selectedIds.size;
  if (selectedIds.size > 0) {
    bar.classList.add('visible');
  } else {
    bar.classList.remove('visible');
  }
}

function copySingle(text) {
  navigator.clipboard.writeText(text).then(() => {
    showToast('已複製圖片外連網址！');
  });
}

function copySelected(format) {
  const chosen = allImages.filter(img => selectedIds.has(img.id));
  if (!chosen.length) return;

  let output = '';
  if (format === 'url') {
    output = chosen.map(img => img.full_url).join('\n');
  } else if (format === 'markdown') {
    output = chosen.map(img => `![${img.title || img.id}](${img.full_url})`).join('\n');
  } else if (format === 'html') {
    output = chosen.map(img => `<img src="${img.full_url}" alt="${escapeHtml(img.title || img.id)}" loading="lazy">`).join('\n');
  }

  navigator.clipboard.writeText(output).then(() => {
    showToast(`已成功批量複製 ${chosen.length} 張圖片！`);
  });
}

function openLightbox(event, id) {
  event.stopPropagation();
  const img = allImages.find(item => item.id === id);
  if (!img) return;

  document.getElementById('lightboxImg').src = img.full_url;
  document.getElementById('lightboxTitle').textContent = `${img.title || img.id} (${img.album || '未分類'})`;
  document.getElementById('lightboxCopyBtn').onclick = () => copySingle(img.full_url);
  document.getElementById('lightbox').classList.add('open');
}

function closeLightbox(event) {
  if (event.target.id === 'lightbox') {
    document.getElementById('lightbox').classList.remove('open');
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.getElementById('lightbox').classList.remove('open');
  }
});

function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2200);
}

function escapeHtml(str) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(str).replace(/[&<>"']/g, m => map[m]);
}

document.getElementById('searchInput').addEventListener('input', applyFilters);
document.getElementById('albumSelect').addEventListener('change', applyFilters);
document.getElementById('sortSelect').addEventListener('change', applyFilters);
document.getElementById('prevPageBtn').addEventListener('click', () => {
  if (currentPage > 1) { currentPage--; renderGallery(); window.scrollTo(0, 0); }
});
document.getElementById('nextPageBtn').addEventListener('click', () => {
  currentPage++; renderGallery(); window.scrollTo(0, 0);
});

init();
