import json
import os
from datetime import timedelta, timezone
from io import BytesIO

import boto3
from botocore.config import Config
from PIL import Image

B2_KEY_ID = os.environ.get("B2_KEY_ID", "").strip()
B2_APP_KEY = os.environ.get("B2_APP_KEY", "").strip()
B2_BUCKET = os.environ.get("B2_BUCKET_NAME", "").strip()
B2_ENDPOINT = os.environ.get("B2_ENDPOINT", "").strip()
PUBLIC_URL = os.environ.get("PUBLIC_BASE_URL", "").strip().rstrip("/")

APPLY_BACKFILL = os.environ.get("APPLY_BACKFILL", "false").strip().lower() == "true"
DELETE_EXTRA_B2 = os.environ.get("DELETE_EXTRA_B2", "false").strip().lower() == "true"
BACKFILL_ALBUM = os.environ.get("BACKFILL_ALBUM", "").strip() or "B2 補錄"
DATA_FILE = "data/images.json"
TZ_TAIPEI = timezone(timedelta(hours=8))


def list_b2_webp_objects(s3):
    """列出 B2 bucket 內所有 .webp 物件，回傳 {id: metadata} 字典。"""
    paginator = s3.get_paginator("list_objects_v2")
    objects = {}
    skipped = 0
    for page in paginator.paginate(Bucket=B2_BUCKET):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if not key.lower().endswith(".webp"):
                skipped += 1
                continue
            pid = os.path.splitext(os.path.basename(key))[0]
            objects[pid] = {
                "key": key,
                "last_modified": obj["LastModified"],
                "size": obj["Size"],
            }
    return objects, skipped


def read_image_size(s3, key):
    """從 B2 讀取圖片檔並取得實際寬高，失敗時回傳 (0, 0)。"""
    try:
        resp = s3.get_object(Bucket=B2_BUCKET, Key=key)
        data = resp["Body"].read()
        with Image.open(BytesIO(data)) as img:
            return img.size
    except Exception as exc:
        print(f"⚠️ 無法讀取尺寸 {key}: {exc}")
        return 0, 0


def delete_b2_objects(s3, keys):
    """批次刪除 B2 中指定的物件，回傳成功刪除筆數。"""
    deleted = 0
    for i in range(0, len(keys), 1000):
        chunk = keys[i : i + 1000]
        resp = s3.delete_objects(
            Bucket=B2_BUCKET,
            Delete={"Objects": [{"Key": k} for k in chunk], "Quiet": False},
        )
        deleted += len(resp.get("Deleted", []))
        for err in resp.get("Errors", []):
            print(f"⚠️ 刪除失敗 {err.get('Key')}: {err.get('Message')}")
    return deleted


def format_summary(
    b2_count,
    json_count,
    skipped,
    missing_in_json,
    missing_in_b2,
    backfilled_count,
    deleted_count,
):
    """產生可同時輸出至 console 與 GitHub Actions Summary 的報告文字。"""
    lines = [
        "## B2 與 data/images.json 差異檢查結果",
        "",
        f"- **B2 `.webp` 物件數**：{b2_count}（略過非 webp：{skipped}）",
        f"- **`data/images.json` 筆數**：{json_count}",
        f"- **B2 有、但 `images.json` 沒有**：{len(missing_in_json)} 筆",
        f"- **`images.json` 有、但 B2 沒有**：{len(missing_in_b2)} 筆",
    ]
    if APPLY_BACKFILL:
        lines.append(f"- **本次補寫回 `images.json`**：{backfilled_count} 筆")
    if DELETE_EXTRA_B2:
        lines.append(f"- **本次從 B2 刪除多餘檔案**：{deleted_count} 筆")

    if missing_in_json:
        lines.extend(["", "### B2 多出的檔案（前 100 筆）"])
        for pid in missing_in_json[:100]:
            lines.append(f"- `{pid}.webp`")
        if len(missing_in_json) > 100:
            lines.append(f"- ... 另有 {len(missing_in_json) - 100} 筆")

    if missing_in_b2:
        lines.extend(["", "### images.json 多出的紀錄（前 100 筆）"])
        for pid in missing_in_b2[:100]:
            lines.append(f"- `{pid}`")
        if len(missing_in_b2) > 100:
            lines.append(f"- ... 另有 {len(missing_in_b2) - 100} 筆")

    return "\n".join(lines) + "\n"


def main():
    if APPLY_BACKFILL and DELETE_EXTRA_B2:
        raise ValueError("apply_backfill 與 delete_extra_b2 不能同時啟用，請擇一執行")

    existing = json.load(open(DATA_FILE, "r", encoding="utf-8")) if os.path.exists(DATA_FILE) else []
    json_ids = {item["id"] for item in existing if "id" in item}

    s3 = boto3.client(
        "s3",
        endpoint_url=B2_ENDPOINT,
        aws_access_key_id=B2_KEY_ID,
        aws_secret_access_key=B2_APP_KEY,
        config=Config(signature_version="s3v4"),
    )

    b2_map, skipped = list_b2_webp_objects(s3)
    b2_ids = set(b2_map.keys())

    missing_in_json = sorted(
        b2_ids - json_ids,
        key=lambda pid: b2_map[pid]["last_modified"],
        reverse=True,
    )
    missing_in_b2 = sorted(json_ids - b2_ids)

    backfilled = []
    deleted_count = 0
    if APPLY_BACKFILL and missing_in_json:
        for i, pid in enumerate(missing_in_json, 1):
            meta = b2_map[pid]
            key = meta["key"]
            full_url = f"{PUBLIC_URL}/{key}"
            w, h = read_image_size(s3, key)
            dt_local = meta["last_modified"].astimezone(TZ_TAIPEI).strftime("%Y-%m-%d %H:%M:%S")
            print(f"[{i}/{len(missing_in_json)}] 補錄 {pid} ({w}x{h})")
            backfilled.append({
                "id": pid,
                "title": pid,
                "album": BACKFILL_ALBUM,
                "owner_nsid": "",
                "date_taken": dt_local,
                "thumb_url": full_url,
                "full_url": full_url,
                "width": w,
                "height": h,
            })

        os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
        with open(DATA_FILE, "w", encoding="utf-8") as f:
            json.dump(backfilled + existing, f, ensure_ascii=False, indent=2)
    elif DELETE_EXTRA_B2 and missing_in_json:
        keys_to_delete = [b2_map[pid]["key"] for pid in missing_in_json]
        print(f"🗑️ 準備從 B2 刪除 {len(keys_to_delete)} 個多餘檔案...")
        deleted_count = delete_b2_objects(s3, keys_to_delete)
        print(f"🗑️ 已刪除 {deleted_count} 個 B2 檔案")

    report = format_summary(
        b2_count=len(b2_map),
        json_count=len(existing),
        skipped=skipped,
        missing_in_json=missing_in_json,
        missing_in_b2=missing_in_b2,
        backfilled_count=len(backfilled),
        deleted_count=deleted_count,
    )
    print(report)

    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as f:
            f.write(report)


if __name__ == "__main__":
    main()
