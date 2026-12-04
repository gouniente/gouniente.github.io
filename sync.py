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
    # 組合顯示用的網址（自動遮罩 api_key 保護安全）
    safe_params = "&".join(f"{k}={'***' if k == 'api_key' else v}" for k, v in payload.items())
    print(f"📡 呼叫 Flickr API: https://flickr.com?{safe_params}")

    resp = requests.get("https://flickr.com", params=payload, timeout=25)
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
