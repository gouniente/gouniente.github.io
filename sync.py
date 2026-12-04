import os, re, json, time, random
from io import BytesIO
import requests
import boto3
from botocore.config import Config
from PIL import Image

API_KEY = os.environ.get("FLICKR_API_KEY", "").strip()
B2_KEY_ID = os.environ.get("B2_KEY_ID", "").strip()
B2_APP_KEY = os.environ.get("B2_APP_KEY", "").strip()
B2_BUCKET = os.environ.get("B2_BUCKET_NAME", "").strip()
B2_ENDPOINT = os.environ.get("B2_ENDPOINT", "").strip()
PUBLIC_URL = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")

TARGET_USER = os.environ.get("TARGET_USER", "").strip() or "83703647@N00"
TARGET_ALBUM = os.environ.get("TARGET_ALBUM", "").strip()
MAX_BATCH = int(os.environ.get("MAX_BATCH_SIZE", "80"))
DATA_FILE = "data/images.json"

def flickr_call(method, params):
    payload = {
        "method": method,
        "api_key": API_KEY,
        "format": "json",
        "nojsoncallback": 1,
        **params,
    }
    safe_params = "&".join(f"{k}={'***' if k == 'api_key' else v}" for k, v in payload.items())
    print(f"📡 呼叫 Flickr API: https://api.flickr.com/services/rest/?{safe_params}")
    resp = requests.get("https://api.flickr.com/services/rest/", params=payload, timeout=25)
    data = resp.json()
    if data.get("stat") != "ok":
        raise RuntimeError(f"Flickr API 錯誤 ({method}): {data.get('message')}")
    return data

def resolve_user(target):
    m = re.search(r"\b(\d+@N\d+)\b", target, re.I)
    if m:
        return m.group(1)
    if "flickr.com" in target:
        return flickr_call("flickr.urls.lookupUser", {"url": target})["user"]["id"]
    raise ValueError(f"無效帳號格式：{target}")

def resolve_album(album):
    if not album:
        return None
    m = re.search(r"/(?:albums|sets)/(\d+)", album)
    return m.group(1) if m else (album if album.isdigit() else None)
def fetch_photos(nsid, album_id):
    extras = "url_n,url_m,url_k,url_h,url_o,date_taken"
    photos, title, page = [], "全部公開相片", 1
    if album_id:
        info = flickr_call("flickr.photosets.getInfo", {"photoset_id": album_id, "user_id": nsid})
        title = info["photoset"]["title"]["_content"]
        while True:
            res = flickr_call("flickr.photosets.getPhotos", {"photoset_id": album_id, "user_id": nsid, "extras": extras, "per_page": 500, "page": page})
            photos.extend(res["photoset"]["photo"])
            if page >= int(res["photoset"]["pages"]):
                break
            page += 1
    else:
        while True:
            res = flickr_call("flickr.people.getPublicPhotos", {"user_id": nsid, "extras": extras, "per_page": 500, "page": page})
            photos.extend(res["photos"]["photo"])
            # 只要收集到的照片數已經超過單次上限，就不用繼續往後翻頁
            if len(photos) >= MAX_BATCH or page >= int(res["photos"]["pages"]):
                break
            page += 1
    return photos, title

def upload_b2(s3, url, pid):
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    resp = requests.get(url, headers=headers, timeout=30)
    if resp.status_code in (429, 403):
        raise ConnectionAbortedError(f"觸發限流 HTTP {resp.status_code}")
    resp.raise_for_status()
    img = Image.open(BytesIO(resp.content))
    if img.mode in ("RGBA", "P"):
        img = img.convert("RGB")
    w, h = img.size
    buf = BytesIO()
    img.save(buf, format="WEBP", quality=100, method=4)
    buf.seek(0)
    key = f"{pid}.webp"
    s3.put_object(Bucket=B2_BUCKET, Key=key, Body=buf, ContentType="image/webp", CacheControl="public, max-age=31536000")
    return f"{PUBLIC_URL}/{key}", w, h

def main():
    print("🚀 開始執行 Flickr 搬運腳本...")
    nsid = resolve_user(TARGET_USER)
    album_id = resolve_album(TARGET_ALBUM)
    existing = json.load(open(DATA_FILE, "r", encoding="utf-8")) if os.path.exists(DATA_FILE) else []
    seen = {x["id"] for x in existing}
    raw, album_title = fetch_photos(nsid, album_id)
    todo = [p for p in raw if p["id"] not in seen][:MAX_BATCH]
    print(f"帳號 {nsid} 共 {len(raw)} 張，本次待搬運 {len(todo)} 張")
    if not todo:
        return
    s3 = boto3.client("s3", endpoint_url=B2_ENDPOINT, aws_access_key_id=B2_KEY_ID, aws_secret_access_key=B2_APP_KEY, config=Config(signature_version="s3v4"))
    added = []
    for i, p in enumerate(todo, 1):
        src = p.get("url_k") or p.get("url_h") or p.get("url_o")
        thumb = p.get("url_n") or p.get("url_m") or src
        if not src:
            continue
        try:
            print(f"[{i}/{len(todo)}] 搬運 {p['id']}")
            full_url, w, h = upload_b2(s3, src, p["id"])
            added.append({"id": p["id"], "title": p.get("title") or p["id"], "album": album_title, "owner_nsid": nsid, "date_taken": p.get("datetaken", ""), "thumb_url": thumb, "full_url": full_url, "width": w, "height": h})
            if i < len(todo):
                time.sleep(random.uniform(2.5, 4.5))
        except ConnectionAbortedError as e:
            print(e)
            break
        except Exception as e:
            print(f"失敗 {p['id']}: {e}")
    if added:
        os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
        json.dump(added + existing, open(DATA_FILE, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        print(f"成功新增 {len(added)} 張！")

if __name__ == "__main__":
    main()
