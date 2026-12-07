export default {
  async fetch(request, env) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Salt-Key",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);

    // 功能 A：Flickr API 轉發代理（供 GitHub Actions 繞過機房 IP 導流）
    if (url.pathname === "/flickr-api") {
      const salt = request.headers.get("X-Salt-Key") || "";
      if (!env.SALT_KEY || salt !== env.SALT_KEY) {
        return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
      }

      const flickrUrl = new URL("https://api.flickr.com/services/rest/");
      url.searchParams.forEach((v, k) => flickrUrl.searchParams.set(k, v));

      const resp = await fetch(flickrUrl.toString(), {
        headers: {
          "User-Agent": "FlickrB2Sync/1.0",
          "Accept": "application/json",
        },
      });
      const body = await resp.text();
      return new Response(body, {
        status: resp.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 功能 B：前端網頁請求（取得預覽清單 / 觸發 GitHub Actions）
    if (request.method === "POST") {
      try {
        const body = await request.json();
        const { action, salt_key, target, album_target, raw_urls, page, per_page } = body;

        if (!env.SALT_KEY || salt_key !== env.SALT_KEY) {
          return jsonResponse({ error: "Salt Key 錯誤，拒絕存取" }, 401, corsHeaders);
        }

        // B1：取得 Flickr 預覽小圖清單
        if (action === "list_flickr") {
          if (!env.FLICKR_API_KEY) {
            return jsonResponse({ error: "Worker 尚未設定 FLICKR_API_KEY" }, 500, corsHeaders);
          }

          const currentPage = Number(page) || 1;
          const perPage = Math.min(Number(per_page) || 40, 100);
          const flickrParams = new URLSearchParams({
            api_key: env.FLICKR_API_KEY,
            extras: "url_n,url_m,url_k,date_taken",
            per_page: String(perPage),
            page: String(currentPage),
            format: "json",
            nojsoncallback: "1",
          });

          const albumId = extractAlbumId(album_target);
          if (albumId) {
            flickrParams.set("method", "flickr.photosets.getPhotos");
            flickrParams.set("photoset_id", albumId);
          } else {
            flickrParams.set("method", "flickr.people.getPublicPhotos");
            flickrParams.set("user_id", extractUserId(target) || "83703647@N00");
          }

          const flickrResp = await fetch(`https://api.flickr.com/services/rest/?${flickrParams.toString()}`, {
            headers: { "User-Agent": "FlickrB2Sync/1.0", "Accept": "application/json" },
          });
          const flickrData = await flickrResp.json();
          if (flickrData.stat !== "ok") {
            return jsonResponse({ error: flickrData.message || "Flickr API 錯誤" }, 502, corsHeaders);
          }

          const container = albumId ? flickrData.photoset : flickrData.photos;
          const photos = Array.isArray(container?.photo) ? container.photo : [];
          const items = photos
            .filter((p) => p.url_n || p.url_m)
            .map((p) => ({
              id: p.id,
              title: p.title || "",
              thumb_url: p.url_n || p.url_m,
              full_url: p.url_k || "",
              date_taken: p.datetaken || "",
            }));

          const totalPages = Number(container?.pages) || 1;
          return jsonResponse({ items, has_more: currentPage < totalPages }, 200, corsHeaders);
        }

        // B2：觸發 GitHub Actions 同步任務
        const ghUrl = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/sync.yml/dispatches`;
        const ghResp = await fetch(ghUrl, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${env.GITHUB_PAT}`,
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": "Cloudflare-Worker-Trigger",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ref: "main",
            inputs: {
              target: target || "83703647@N00",
              album_target: album_target || "",
              max_batch: "80",
              raw_urls: raw_urls || "",
            },
          }),
        });

        if (!ghResp.ok) {
          const errText = await ghResp.text();
          return jsonResponse({ error: `GitHub API 錯誤: ${errText}` }, ghResp.status, corsHeaders);
        }

        return jsonResponse({ ok: true, message: "Workflow dispatched" }, 200, corsHeaders);
      } catch (err) {
        return jsonResponse({ error: err.message }, 500, corsHeaders);
      }
    }

    return new Response("Worker is running.", { headers: corsHeaders });
  },
};

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function extractUserId(input) {
  if (!input) return "";
  const match = input.trim().match(/\b\d+@N\d+\b/i);
  return match ? match[0] : input.trim();
}

function extractAlbumId(input) {
  if (!input) return "";
  const trimmed = input.trim();
  const match = trimmed.match(/albums\/(\d+)|sets\/(\d+)/i);
  if (match) return match[1] || match[2];
  return /^\d+$/.test(trimmed) ? trimmed : "";
}
