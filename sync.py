import os
import re
import json
import time
import random
from io import BytesIO
import requests
import boto3
from botocore.config import Config
from PIL import Image

FLICKR_API_KEY = os.environ.get("FLICKR_API_KEY", "").strip()
B2_KEY_ID = os.environ.get("B2_KEY_ID", "").strip()
B2_APP_KEY = os.environ.get("B2_APP_KEY", "").strip()
B2_BUCKET_NAME = os.environ.get("B2_BUCKET_NAME", "").strip()
B2_ENDPOINT = os.environ.get("B2_ENDPOINT", "").strip()
PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")
WHITELIST_SALT = os.environ.get("WHITELIST_SALT", "").strip()
WORKER_PROXY_URL = os.environ.get("WORKER_PROXY_URL", "").strip().rstrip("/")

TARGET_USER = os.environ.get("TARGET_USER", "").strip() or "83703647@N00"
TARGET_ALBUM = os.environ.get("TARGET_ALBUM", "").strip()
MAX_BATCH_SIZE = int(os.environ.get("MAX_BATCH_SIZE", "80"))

DATA_FILE = "data/images.json"
HEADERS = {
    "User-Agent": "FlickrB2Sync/1.0 (Python-Requests)",
    "Accept": "application/json",
}

def flickr_api_call(method, params):
    if not FLICKR_API_KEY:
        raise RuntimeError("找不到 FLICKR_API_KEY，請確認 GitHub Repository Secrets 設定。")

    payload = {
        "method": method,
        "api_key": FLICKR_API_KEY,
        "format": "json",
        "nojsoncallback": 1,
        **params,
    }

    if WORKER_PROXY_URL:
        target_url = f"{WORKER_PROXY_URL}/flickr-api"
        req_headers = {**HEADERS, "X-Salt-Key": WHITELIST_SALT}
    else:
        target_url = "https://flickr.com"
        req_headers = HEADERS

    resp = requests.get(target_url, params=payload, headers=req_headers, timeout=25)
    if not resp.text or not resp.text.strip():
        raise RuntimeError(f"Flickr API 回傳空白 (HTTP {resp.status_code})")

    try:
        data = resp.json()
    except Exception:
        raise RuntimeError(f"Flickr API 回傳非 JSON (HTTP {resp.status_code}): {resp.text[:250]}")

       if data.get("stat") != "ok":
        raise RuntimeError(f"API 回傳異常 ({method}): {json.dumps(data, ensure_ascii=False)}")
    return data

def resolve_user_nsid(target):
    match = re.search(r"\b(\d+@N\d+)\b", target, re.IGNORECASE)
    if match:
        return match.group(1)
    if "flickr.com" in target:
        data = flickr_api_call("flickr.urls.lookupUser", {"url": target})
        return data["user"]["id"]
    raise ValueError(f"無法識別的 Flickr 帳號格式：{target}")

def resolve_album_id(album_input):
    if not album_input:
        return None
    match = re.search(r"/albums/(\d+)", album_input) or re.search(r"/sets/(\d+)", album_input)
    if match:
        return match.group(1)
    if album_input.isdigit():
        return album_input
    raise ValueError(f"無法識別的 Flickr 相簿格式：{album_input}")

def get_b2_client():
    return boto3.client(
        "s3",
        endpoint_url=B2_ENDPOINT,
        aws_access_key_id=B2_KEY_ID,
        aws_secret_access_key=B2_APP_KEY,
        config=Config(signature_version="s3v4"),
    )

def load_existing_images():
    if not os.path.exists(DATA_FILE):
        return []
    with open(DATA_FILE, "r", encoding="utf-8") as f:
        return json.load(f)

def save_images(images):
    os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
    with open(DATA_FILE, "w", encoding="utf-8") as f:
        json.dump(images, f, ensure_ascii=False, indent=2)

def fetch_photo_list(owner_nsid, album_id):
    extras = "url_n,url_m,url_k,url_h,url_o,date_taken"
    photos = []
    album_title = "全部公開相片"

    if album_id:
        info = flickr_api_call("flickr.photosets.getInfo", {"photoset_id": album_id, "user_id": owner_nsid})
        album_title = info["photoset"]["title"]["_content"]
        page = 1
        while True:
            res = flickr_api_call(
                "flickr.photosets.getPhotos",
                {"photoset_id": album_id, "user_id": owner_nsid, "extras": extras, "per_page": 500, "page": page},
            )
            photoset = res["photoset"]
            photos.extend(photoset["photo"])
            if page >= int(photoset["pages"]):
                break
            page += 1
    else:
        page = 1
        while True:
            res = flickr_api_call(
                "flickr.people.getPublicPhotos",
                {"user_id": owner_nsid, "extras": extras, "per_page": 500, "page": page},
            )
            block = res["photos"]
            photos.extend(block["photo"])
            if page >= int(block["pages"]):
                break
            page += 1

    return photos, album_title

def process_and_upload_image(s3_client, photo_url, photo_id):
    img_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    }
    resp = requests.get(photo_url, headers=img_headers, timeout=30)
    if resp.status_code in (429, 403):
        raise ConnectionAbortedError(f"觸發 Flickr CDN 限流 (HTTP {resp.status_code})")
    resp.raise_for_status()

    img = Image.open(BytesIO(resp.content))
    if img.mode in ("RGBA", "P"):
        img = img.convert("RGB")

    width, height = img.size
    out_buffer = BytesIO()
    img.save(out_buffer, format="WEBP", quality=82, method=4)
    out_buffer.seek(0)

    object_key = f"{photo_id}.webp"
    s3_client.put_object(
        Bucket=B2_BUCKET_NAME,
        Key=object_key,
        Body=out_buffer,
        ContentType="image/webp",
        CacheControl="public, max-age=31536000",
    )
    return f"{PUBLIC_BASE_URL}/{object_key}", width, height

def main():
    owner_nsid = resolve_user_nsid(TARGET_USER)
    album_id = resolve_album_id(TARGET_ALBUM)
    print(f"目標 Flickr 帳號：{owner_nsid}（代理模式：{'開啟' if WORKER_PROXY_URL else '關閉'}）")

    existing_images = load_existing_images()
    existing_ids = {item["id"] for item in existing_images}
    print(f"目前圖庫已有 {len(existing_ids)} 張圖片")

    raw_photos, album_title = fetch_photo_list(owner_nsid, album_id)
    new_photos = [p for p in raw_photos if p["id"] not in existing_ids]
    print(f"取得 {len(raw_photos)} 張候選照片，扣除重複後尚有 {len(new_photos)} 張待搬運")

    if not new_photos:
        print("所有照片皆已同步完成！")
        return

    s3_client = get_b2_client()
    added_records = []
    batch = new_photos[:MAX_BATCH_SIZE]

    for idx, p in enumerate(batch, start=1):
        photo_id = p["id"]
        source_url = p.get("url_k") or p.get("url_h") or p.get("url_o")
        thumb_url = p.get("url_n") or p.get("url_m") or source_url
        if not source_url:
            continue

        try:
            print(f"[{idx}/{len(batch)}] 正在搬運 {photo_id} ...")
            full_url, width, height = process_and_upload_image(s3_client, source_url, photo_id)
            added_records.append({
                "id": photo_id,
                "title": p.get("title") or photo_id,
                "album": album_title,
                "owner_nsid": owner_nsid,
                "date_taken": p.get("datetaken", ""),
                "thumb_url": thumb_url,
                "full_url": full_url,
                "width": width,
                "height": height,
            })
            if idx < len(batch):
                time.sleep(random.uniform(2.5, 4.5))
        except ConnectionAbortedError as e:
            print(f"{e}，立即安全中斷並保存進度！")
            break
        except Exception as e:
            print(f"搬運 {photo_id} 失敗：{e}")

    if added_records:
        save_images(added_records + existing_images)
        print(f"成功新增 {len(added_records)} 張圖片至 {DATA_FILE}！")

if __name__ == "__main__":
    main()
