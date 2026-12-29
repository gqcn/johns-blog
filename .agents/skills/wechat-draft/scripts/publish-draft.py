#!/usr/bin/env python3
"""Upsert a single- or multi-article WeChat MP draft from skill preview directories.

Uses the already-logged-in Chrome session for mp.weixin.qq.com.
Declares every article as original, turns on 赞赏, sets 创作来源 to
个人观点，仅供参考, and sets 留言 to 已关注的人可以留言 + 自动精选留言.
Puts each article in an existing 合集 when the source path matches.
Does not publish / mass-send.
"""
from __future__ import annotations

import argparse
import hashlib
import html as html_lib
import json
import os
import random
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

import requests
from Crypto.Cipher import AES
from Crypto.Util.Padding import unpad

HERE = Path(__file__).resolve().parent
SKILL_ROOT = HERE.parent
PREVIEW_ROOT = SKILL_ROOT / "preview"


def repo_root() -> Path:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            cwd=HERE,
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        if out:
            return Path(out)
    except (OSError, subprocess.CalledProcessError):
        pass
    return HERE.parents[3]


REPO = repo_root()
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
# Normalized crop boxes on a 2.35:1 cover (origin top-left, 0–1).
CROP_BOXES = {
    "2.35_1": (0.0, 0.0, 1.0, 1.0),
    "1_1": (0.287037, 0.0, 0.712963, 1.0),
    "16_9": (0.122, 0.0, 0.878, 1.0),
    "3_4": (0.3405, 0.0, 0.6595, 1.0),
}
TITLE_MAX = 64
DIGEST_MAX = 120
AUTHOR_MAX = 16
CAPTION_MAX_WIDTH = 22.0
CAPTION_MAX_CHARS = 36
APPMSG_TYPE = 77
MAX_MULTI_ARTICLES = 8
# Editor claim_source_list: 4 is 「个人观点，仅供参考」.
CLAIM_SOURCE_PERSONAL = 4
# Longer prefixes first. Titles must already exist on the account.
ALBUM_BY_PREFIX = (
    ("docs/docs/1000-AI技术/100-技术专栏/100-AI Infra千卡集群实战/", "AI Infra千卡集群实战"),
    ("docs/docs/1000-AI技术/200-应用开发/200-开发工具与插件/", "AI技术-开发工具"),
    ("docs/docs/1000-AI技术/200-应用开发/", "AI技术-应用开发"),
    ("docs/docs/1000-AI技术/600-训练微调/", "AI技术-训练微调"),
    ("docs/docs/1000-AI技术/600-推理服务/", "AI技术-推理服务"),
    ("docs/docs/8000-生活笔记/100-户外/", "户外运动"),
    ("blog/", "碎言碎语"),
)


def chrome_cookies() -> dict[str, str]:
    password = subprocess.run(
        ["security", "find-generic-password", "-w", "-s", "Chrome Safe Storage", "-a", "Chrome"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    key = hashlib.pbkdf2_hmac("sha1", password.encode(), b"saltysalt", 1003, dklen=16)
    src = Path(
        os.environ.get(
            "WECHAT_MP_COOKIE_DB",
            str(Path.home() / "Library/Application Support/Google/Chrome/Default/Cookies"),
        )
    )
    if not src.exists():
        raise RuntimeError(f"Chrome cookie DB not found: {src}")
    tmp = tempfile.mktemp(suffix=".db")
    shutil.copy2(src, tmp)
    con = sqlite3.connect(tmp)
    rows = con.execute(
        "select host_key, name, encrypted_value from cookies "
        "where host_key in ('mp.weixin.qq.com', '.mp.weixin.qq.com')"
    ).fetchall()
    con.close()
    os.remove(tmp)
    cookies: dict[str, str] = {}
    for _host, name, ev in rows:
        if not ev or not ev.startswith(b"v10"):
            continue
        cipher = AES.new(key, AES.MODE_CBC, iv=b" " * 16)
        pt = unpad(cipher.decrypt(ev[3:]), 16)
        raw = (pt[32:] if len(pt) > 32 else pt).decode("ascii", "ignore")
        # Cookie headers reject control characters. Drop that cookie so a
        # corrupted value cannot block the rest of the Chrome session.
        if raw and all(32 <= ord(ch) < 127 for ch in raw):
            cookies[name] = raw
    return cookies


def session_with_token():
    cookies = chrome_cookies()
    if "slave_user" not in cookies or "slave_sid" not in cookies:
        raise RuntimeError(
            "WeChat MP cookies missing; open https://mp.weixin.qq.com in Chrome and login"
        )
    sess = requests.Session()
    sess.headers.update(
        {
            "User-Agent": UA,
            "Referer": "https://mp.weixin.qq.com/",
            "Origin": "https://mp.weixin.qq.com",
        }
    )
    for n, v in cookies.items():
        sess.cookies.set(n, v, domain="mp.weixin.qq.com", path="/")
    r = sess.get("https://mp.weixin.qq.com/", allow_redirects=True, timeout=20)
    r.raise_for_status()
    token_m = re.search(r"token=(\d+)", r.url)
    ticket_m = re.search(r'ticket:\s*"([0-9a-f]+)"', r.text)
    if not token_m:
        token_m = re.search(r"token=(\d+)", r.text)
    if not token_m or not ticket_m:
        raise RuntimeError(
            "WeChat MP session expired; open https://mp.weixin.qq.com in Chrome and login again"
        )
    return sess, token_m.group(1), ticket_m.group(1), cookies["slave_user"]


def upload_image(sess, token, ticket, slave_user, path: Path, scene: int = 8) -> tuple[str, str]:
    params = {
        "action": "upload_material",
        "f": "json",
        "scene": scene,
        "writetype": "doublewrite",
        "groupid": 1,
        "ticket_id": slave_user,
        "ticket": ticket,
        "svr_time": str(int(time.time())),
        "token": token,
        "lang": "zh_CN",
        "seq": str(int(time.time() * 1000)),
    }
    suffix = path.suffix.lower()
    mime = {".png": "image/png", ".gif": "image/gif"}.get(suffix, "image/jpeg")
    with path.open("rb") as f:
        r = sess.post(
            "https://mp.weixin.qq.com/cgi-bin/filetransfer",
            params=params,
            files={"file": (path.name, f, mime)},
            timeout=60,
        )
    data = r.json()
    if data.get("base_resp", {}).get("ret") != 0:
        raise RuntimeError(f"upload failed {path.name}: {data}")
    cdn = data["cdn_url"].replace("\\/", "/")
    if cdn.startswith("http://"):
        cdn = "https://" + cdn[len("http://") :]
    return str(data["content"]), cdn


def crop_boxes(fileid: str) -> list[dict]:
    boxes = []
    for ratio, (x1, y1, x2, y2) in CROP_BOXES.items():
        boxes.append(
            {
                "ratio": ratio,
                "x1": x1,
                "y1": y1,
                "x2": x2,
                "y2": y2,
                "file_id": int(fileid) if str(fileid).isdigit() else fileid,
            }
        )
    for extra in ("video", "finder"):
        boxes.append({"ratio": extra, "x1": 0, "y1": 0, "x2": 0, "y2": 0, "file_id": 0})
    return boxes


def crop_cover(sess, token, fileid: str, cdn: str) -> tuple[str, str]:
    """Ask MP to cut 2.35:1 and 1:1 covers. Fall back to the original CDN."""
    size_list = crop_boxes(fileid)[:2]
    payload = {
        "token": token,
        "lang": "zh_CN",
        "f": "json",
        "ajax": 1,
        "imgurl": cdn,
        "size_count": 2,
        "list": json.dumps(size_list, ensure_ascii=False),
    }
    r = sess.post(
        "https://mp.weixin.qq.com/cgi-bin/cropimage",
        params={"action": "crop_multi", "token": token, "lang": "zh_CN", "f": "json", "ajax": 1},
        data=payload,
        timeout=30,
    )
    try:
        data = r.json()
    except ValueError:
        return cdn, cdn
    if data.get("base_resp", {}).get("ret") not in (0, "0", None):
        return cdn, cdn
    urls = []
    for key in ("result", "list", "cdn_url_list"):
        val = data.get(key)
        if isinstance(val, list):
            urls = val
            break
    cropped = []
    for item in urls:
        if isinstance(item, str) and item.startswith("http"):
            cropped.append(item.replace("\\/", "/"))
        elif isinstance(item, dict):
            u = item.get("cdn_url") or item.get("url") or ""
            if u:
                cropped.append(u.replace("\\/", "/"))
    if len(cropped) >= 2:
        return cropped[0], cropped[1]
    return cdn, cdn


def _normalize_draft(item: dict) -> dict:
    app_id = item.get("app_id") or item.get("appmsgid") or item.get("appMsgId")
    multi = item.get("multi_item") or []
    multi_titles = [
        (m.get("title") or "").strip() for m in multi if isinstance(m, dict) and m.get("title")
    ]
    return {
        "appmsgid": app_id,
        "title": (item.get("title") or (multi_titles[0] if multi_titles else "")).strip(),
        "multi_titles": multi_titles,
        "data_seq": item.get("data_seq") or 0,
        "copyright_type": item.get("copyright_type"),
    }


def list_drafts(sess, token, *, query: str = "", limit: int = 50) -> list[dict]:
    items: list[dict] = []
    begin = 0
    page = 10
    while begin < limit:
        r = sess.get(
            "https://mp.weixin.qq.com/cgi-bin/appmsg",
            params={
                "begin": begin,
                "count": page,
                "type": APPMSG_TYPE,
                "action": "list_card",
                "query": query,
                "token": token,
                "lang": "zh_CN",
                "f": "json",
                "ajax": 1,
            },
            timeout=20,
        )
        data = r.json()
        ret = data.get("base_resp", {}).get("ret")
        if ret not in (0, "0", None):
            raise RuntimeError(f"list drafts failed: {data.get('base_resp')}")
        info = data.get("app_msg_info") or {}
        batch = info.get("item") or []
        if not batch:
            r2 = sess.get(
                "https://mp.weixin.qq.com/cgi-bin/appmsg",
                params={
                    "action": "list_ex",
                    "begin": begin,
                    "count": page,
                    "query": query,
                    "type": APPMSG_TYPE,
                    "token": token,
                    "lang": "zh_CN",
                    "f": "json",
                    "ajax": 1,
                },
                timeout=20,
            )
            batch = r2.json().get("app_msg_list") or []
        if not batch:
            break
        items.extend(_normalize_draft(x) for x in batch)
        if len(batch) < page:
            break
        begin += page
        time.sleep(0.2)
    return items


def find_existing(
    sess, token, title: str, app_msg_id: str | int | None
) -> tuple[str | None, str | int]:
    want = title[:TITLE_MAX]
    drafts = list_drafts(sess, token, query="")
    if app_msg_id:
        sid = str(app_msg_id)
        for item in drafts:
            if str(item.get("appmsgid")) == sid:
                return sid, item.get("data_seq") or 0
    for item in drafts:
        if item.get("appmsgid") and item.get("title") == want:
            return str(item["appmsgid"]), item.get("data_seq") or 0
    return None, 0


def original_article_type(source_markdown: str) -> int:
    p = "/" + source_markdown.replace("\\", "/").lstrip("/")
    if "/blog/" in p or "/8000-生活笔记/" in p:
        return 17
    return 8


def album_title_for_source(source_markdown: str) -> str | None:
    """Match a repo-relative article path to an existing 合集 title."""
    p = source_markdown.replace("\\", "/").lstrip("/")
    for prefix, title in ALBUM_BY_PREFIX:
        if p.startswith(prefix) or f"/{prefix}" in f"/{p}":
            return title
    return None


def list_albums(sess, token) -> list[dict]:
    items: list[dict] = []
    begin = 0
    page = 20
    while True:
        r = sess.get(
            "https://mp.weixin.qq.com/cgi-bin/appmsgalbummgr",
            params={
                "action": "list",
                "begin": begin,
                "count": page,
                "type": 0,
                "token": token,
                "lang": "zh_CN",
                "f": "json",
                "ajax": 1,
            },
            timeout=20,
        )
        data = r.json()
        ret = data.get("base_resp", {}).get("ret")
        if ret not in (0, "0", None):
            raise RuntimeError(f"list albums failed: {data.get('base_resp')}")
        batch = (data.get("list_resp") or {}).get("items") or []
        if not batch:
            break
        items.extend(batch)
        if len(batch) < page:
            break
        begin += page
        time.sleep(0.2)
    return items


def resolve_album(
    sess, token, source_markdown: str, albums: list[dict] | None = None
) -> dict | None:
    """Return the account album for this article, or None when no rule matches.

    A matched title that is missing from the account is an error. Omitting the
    field on save leaves an existing album in place; sending an empty list
    would clear it.
    """
    title = album_title_for_source(source_markdown)
    if not title:
        return None
    pool = albums if albums is not None else list_albums(sess, token)
    for album in pool:
        if (album.get("title") or "").strip() == title and album.get("id"):
            return album
    raise RuntimeError(f"合集「{title}」不在公众号里，请先在后台建好同名合集")


def album_form_value(album: dict) -> str:
    album_id = str(album["id"])
    # id stays a string. These ids are longer than 2^53, so a JS number
    # would round them. Python's JSON encoder writes the full decimal.
    info = {
        "id": album_id,
        "title": album.get("title") or "",
        "album_id": int(album_id) if album_id.isdigit() else album_id,
        "tagSource": 0,
    }
    return json.dumps({"appmsg_album_infos": [info]}, ensure_ascii=False)


def reward_writer_id(sess, token) -> str:
    r = sess.get(
        "https://mp.weixin.qq.com/acct/writermgr",
        params={
            "action": "get_writer_list",
            "token": token,
            "lang": "zh_CN",
            "f": "json",
            "ajax": 1,
        },
        timeout=20,
    )
    data = r.json()
    ret = data.get("base_resp", {}).get("ret")
    if ret not in (0, "0", None):
        raise RuntimeError(f"reward writers failed: {data.get('base_resp')}")
    writers = (data.get("pageinfo") or {}).get("writerlist") or []
    enabled = [w for w in writers if w.get("can_reward") in (1, "1", True) and w.get("writerid")]
    if not enabled:
        raise RuntimeError("公众号没有可开启赞赏的作者，请先在后台开通赞赏")
    return str(enabled[0]["writerid"])


def save_draft(
    sess,
    token,
    *,
    app_msg_id: str | None,
    data_seq: str | int,
    articles: list[dict],
) -> dict:
    if not articles:
        raise ValueError("articles must not be empty")
    if len(articles) > MAX_MULTI_ARTICLES:
        raise ValueError(f"WeChat MP supports at most {MAX_MULTI_ARTICLES} articles per draft")
    updating = bool(app_msg_id)
    data: dict[str, object] = {
        "token": token,
        "lang": "zh_CN",
        "f": "json",
        "ajax": 1,
        "random": random.random(),
        "AppMsgId": app_msg_id or "",
        "count": len(articles),
        "articlenum": len(articles),
        "data_seq": data_seq or 0,
        "operate_from": "Chrome",
        "isnew": 0 if updating else 1,
    }
    for idx, item in enumerate(articles):
        s = str(idx)
        fileid = item["fileid"]
        if fileid:
            boxes = crop_boxes(fileid)
            crop_payload = json.dumps(
                {"crop_list": boxes, "crop_list_percent": boxes}, ensure_ascii=False
            )
        else:
            crop_payload = ""
        # Headline (idx == 0) displays 2.35:1; sub-articles (idx >= 1) display 1:1 in push cards.
        primary_cdn = item["cdn"] if idx == 0 else (item["cdn_11"] or item["cdn"])
        data.update(
            {
                f"title{s}": item["title"],
                f"digest{s}": item["digest"],
                f"author{s}": item["author"],
                f"content{s}": item["content"],
                f"fileid{s}": fileid,
                f"cdn_url{s}": primary_cdn,
                f"cdn_url_back{s}": item["cdn"],
                f"cdn_url_1_1{s}": item["cdn_11"],
                f"cdn_url_235_1{s}": item["cdn_235"],
                f"cdn_1_1_url{s}": item["cdn_11"],
                f"cdn_235_1_url{s}": item["cdn_235"],
                f"crop_list{s}": crop_payload,
                f"music_id{s}": "",
                f"video_id{s}": "",
                f"show_cover_pic{s}": 0,
                f"copyright_type{s}": 1,
                f"is_original{s}": 1,
                f"need_open_comment{s}": 1,
                f"only_fans_can_comment{s}": 1,
                f"only_fans_days_can_comment{s}": 0,
                f"reply_flag{s}": 3,
                f"sourceurl{s}": item["source_url"],
                f"fee{s}": 0,
                f"is_cartoon_copyright{s}": 0,
                f"can_reward{s}": 1,
                f"writerid{s}": item["writer_id"],
                f"pay_gifts_count{s}": 0,
                f"auto_elect_comment{s}": 1,
                f"auto_elect_reply{s}": 1,
                f"insert_ad_mode{s}": 0,
                f"categories_list{s}[]": 0,
                f"applyori{s}": 1,
                f"source_item{s}": 0,
                f"reprint_permission_flag{s}": 0,
                f"free_content{s}": "",
                f"platform{s}": "",
                f"reprint_confirm{s}": 1,
                f"original_article_type{s}": item["article_type"],
                f"ori_white_list{s}": "",
                f"video_desc{s}": "",
                f"multi_item_list{s}": "",
                f"guide_words{s}": "",
                f"is_share_copyright{s}": 0,
                f"share_copyright_url{s}": "",
                f"claim_source_type{s}": CLAIM_SOURCE_PERSONAL,
                f"is_user_no_claim_source{s}": 0,
            }
        )
        if item["album"]:
            data[f"appmsg_album_info{s}"] = album_form_value(item["album"])
    sub = "update" if updating else "create"
    url = (
        "https://mp.weixin.qq.com/cgi-bin/operate_appmsg"
        f"?t=ajax-response&sub={sub}&type={APPMSG_TYPE}&token={token}&lang=zh_CN"
    )
    r = sess.post(url, data=data, timeout=180)
    r.raise_for_status()
    return r.json()


def save_error(result: dict) -> str:
    """WeChat puts the real failure in top-level ret/msg. base_resp.ret can stay 0."""
    base = (result.get("base_resp") or {}).get("ret")
    top = result.get("ret")
    msg = str(result.get("msg") or "").strip()
    parts: list[str] = []
    if base not in (0, "0", None):
        err_msg = str((result.get("base_resp") or {}).get("err_msg") or "").strip()
        parts.append(f"base_resp.ret={base} {err_msg}".strip())
    if top not in (None, "", 0, "0"):
        parts.append(f"ret={top}")
    if msg and (parts or "无法保存" in msg):
        parts.append(msg)
    return "; ".join(parts)


def run_generate(
    md_path: Path, *, no_cover: bool = False, captions: Path | None = None
) -> Path:
    cmd = ["node", str(HERE / "generate.mjs")]
    if no_cover:
        cmd.append("--no-cover")
    if captions is not None:
        cmd.extend(["--captions", str(captions)])
    cmd.append(str(md_path))
    subprocess.run(cmd, check=True, cwd=str(REPO))
    raw = md_path.read_text(encoding="utf-8")
    m = re.search(r'^slug:\s*"([^"]+)"', raw, re.M) or re.search(r"^slug:\s*(.+)$", raw, re.M)
    slug = (m.group(1).strip().strip('"').lstrip("/") if m else "article")
    slug = re.sub(r"[^a-z0-9-]", "-", slug, flags=re.I)
    out = PREVIEW_ROOT / slug
    if not (out / "wechat-body.html").exists():
        raise RuntimeError(f"generate.mjs did not write {out / 'wechat-body.html'}")
    return out


def _caption_visual_width(text: str) -> float:
    width = sum(0.5 if ord(ch) <= 0x7F else 1.0 for ch in text)
    return round(width * 2) / 2


def _validate_preview_captions(preview: Path, meta: dict, body_html: str) -> None:
    issues: list[str] = []
    if meta.get("captionIssues"):
        for item in meta["captionIssues"]:
            issues.append(
                f"{item.get('href') or item.get('index')}: {item.get('caption', '')} ({'; '.join(item.get('errors') or [])})"
            )
    else:
        for m in re.finditer(r"<img\b[^>]*?/>\s*<p\b[^>]*>([\s\S]*?)</p>", body_html, re.I):
            cap = html_lib.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip()
            if not cap:
                continue
            w = _caption_visual_width(cap)
            if w > CAPTION_MAX_WIDTH or len(cap) > CAPTION_MAX_CHARS or re.search(r"(?:…|\.{3,})\s*$", cap):
                issues.append(f'"{cap}" ({w}字宽/{len(cap)}字符)')
    if issues:
        detail = "\n  - ".join(issues[:8])
        raise RuntimeError(
            f"预览目录 {preview.name} 存在未精简的过长图片图注（上限 <= {int(CAPTION_MAX_WIDTH)} 等效汉字宽且禁止省略号），"
            f"请先在 {preview / 'captions.json'} 写入精简图题并重跑 generate.mjs:\n  - {detail}"
        )


def _validate_preview_styles(preview: Path, body_html: str) -> None:
    quoted = re.findall(r'\bstyle="([^"]*(?:\'|&#39;|&#x27;|&apos;)[^"]*)"', body_html, re.I)
    if quoted:
        raise RuntimeError(
            f"预览目录 {preview.name} 的 wechat-body.html 存在 {len(quoted)} 处含单引号/实体引号的 style 属性"
            f"（微信多图文二次保存会整条清空为 style=\"\"，导致行内代码与代码块高亮丢失），"
            f"请用最新 generate.mjs 重新生成。示例: {quoted[0][:80]}"
        )
    empty = re.findall(r'\bstyle=""', body_html, re.I)
    if empty:
        raise RuntimeError(
            f"预览目录 {preview.name} 的 wechat-body.html 存在 {len(empty)} 处空的 style=\"\" 属性，请重新生成"
        )


def _check_server_filtered_styles(result: dict, entries: list[dict]) -> None:
    filtered = result.get("filter_content_html") or []
    problems: list[str] = []
    for idx, item in enumerate(filtered):
        if not isinstance(item, dict):
            continue
        content = item.get("content") or ""
        if not content:
            continue
        label = entries[idx]["title"][:28] if idx < len(entries) else f"article[{idx}]"
        empty_count = len(re.findall(r'\bstyle=""', content, re.I))
        entity_quotes = len(
            re.findall(r'\bstyle="[^"]*(?:&#39;|&#x27;|&apos;)[^"]*"', content, re.I)
        )
        if empty_count or entity_quotes:
            problems.append(
                f"[{idx + 1}] {label}: style=\"\"={empty_count}, &#39;-in-style={entity_quotes}"
            )
    if problems:
        detail = "; ".join(problems)
        raise RuntimeError(
            f"微信服务端 filter_content_html 检测到 style 被清空或含实体引号（多图文二次保存将丢失代码高亮）: {detail}"
        )


def compose_cover(image: Path, dest: Path) -> None:
    cmd = [
        "node",
        str(HERE / "compose-cover.mjs"),
        "--image",
        str(image),
        "--out",
        str(dest),
    ]
    subprocess.run(cmd, check=True, cwd=str(REPO))


def replace_local_images(html: str, mapping: dict[str, str]) -> str:
    out = html
    for name, cdn in mapping.items():
        out = out.replace(f'src="images/{name}"', f'src="{cdn}"')
        out = out.replace(f"src='images/{name}'", f'src="{cdn}"')
        out = out.replace(f"src=\"images/{quote(name)}\"", f'src="{cdn}"')
    return out


def preview_dir_from_arg(
    value: Path, *, no_cover: bool = False, captions: Path | None = None
) -> Path:
    if value.is_dir():
        return value
    if value.suffix.lower() == ".md":
        return run_generate(value, no_cover=no_cover, captions=captions)
    raise RuntimeError(f"expected a markdown file or preview directory: {value}")


def cmd_list(sess, token) -> None:
    drafts = list_drafts(sess, token, query="")
    if not drafts:
        print("DRAFTS 0")
        return
    print(f"DRAFTS {len(drafts)}")
    for item in drafts:
        item_id = item.get("app_id") or item.get("appmsgid") or item.get("appMsgId")
        multi_titles = item.get("multi_titles") or []
        if len(multi_titles) > 1:
            joined = " | ".join(t.replace("\n", " ") for t in multi_titles)
            print(f"{item_id}\t[{len(multi_titles)}篇] {joined}")
        else:
            title = (item.get("title") or "").replace("\n", " ")
            print(f"{item_id}\t{title}")


def _load_preview(preview: Path, *, cover: Path | None, no_cover: bool) -> dict:
    meta_path = preview / "meta.json"
    html_path = preview / "wechat-body.html"
    img_dir = preview / "images"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    html = html_path.read_text(encoding="utf-8")
    _validate_preview_captions(preview, meta, html)
    _validate_preview_styles(preview, html)
    title = (meta.get("title") or preview.name)[:TITLE_MAX]
    digest = (meta.get("digest") or title)[:DIGEST_MAX]
    author = (meta.get("author") or "John Guo")[:AUTHOR_MAX]
    source_url = meta.get("url") or ""
    source_md = meta.get("sourceMarkdown") or ""
    article_type = original_article_type(source_md)

    cover_path = cover
    if cover_path is None and not no_cover:
        candidate = img_dir / "cover-235.jpg"
        if candidate.exists():
            cover_path = candidate
    if not no_cover and (cover_path is None or not cover_path.exists()):
        raise RuntimeError(
            f"cover image missing in {preview}: pass --cover or place images/cover-235.jpg in the preview dir"
        )
    if cover_path is not None and cover_path.resolve() != (img_dir / "cover-235.jpg").resolve():
        compose_cover(cover_path, img_dir / "cover-235.jpg")
        cover_path = img_dir / "cover-235.jpg"

    return {
        "preview": preview,
        "meta_path": meta_path,
        "img_dir": img_dir,
        "meta": meta,
        "html": html,
        "title": title,
        "digest": digest,
        "author": author,
        "source_url": source_url,
        "source_md": source_md,
        "article_type": article_type,
        "cover_path": cover_path,
    }


def _upload_article_assets(
    sess,
    token: str,
    ticket: str,
    slave_user: str,
    entry: dict,
    *,
    prefix: str = "",
) -> dict:
    img_dir: Path = entry["img_dir"]
    html: str = entry["html"]
    cover_path: Path | None = entry["cover_path"]
    if cover_path is not None:
        cover_id, cover_cdn = upload_image(sess, token, ticket, slave_user, cover_path, scene=1)
        cdn_235, cdn_11 = crop_cover(sess, token, cover_id, cover_cdn)
        square = img_dir / "cover-11.jpg"
        # cropimage often fails and both URLs stay the wide cover, so the 1:1
        # frame letterboxes. Upload the local center square when that happens.
        if square.exists() and (cdn_11 == cover_cdn or cdn_11 == cdn_235):
            _square_id, cdn_11 = upload_image(sess, token, ticket, slave_user, square, scene=1)
            print(f"{prefix}cover-11", _square_id)
        print(f"{prefix}cover", cover_id)
    else:
        cover_id, cover_cdn, cdn_235, cdn_11 = "", "", "", ""
        print(f"{prefix}cover (none)")

    names = sorted(
        p.name
        for p in img_dir.iterdir()
        if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".gif"}
        and p.name not in {"cover-235.jpg", "cover-11.jpg"}
        and (
            f'src="images/{p.name}"' in html
            or f"src='images/{p.name}'" in html
            or f'src="images/{quote(p.name)}"' in html
        )
    )
    mapping: dict[str, str] = {}
    for i, name in enumerate(names, 1):
        _fid, cdn = upload_image(sess, token, ticket, slave_user, img_dir / name, scene=8)
        mapping[name] = cdn
        print(f"{prefix}img {i}/{len(names)} {name}")
        time.sleep(0.15)
    html = replace_local_images(html, mapping)
    missing = re.findall(r'src="images/[^"]+"', html)
    if missing:
        raise RuntimeError(f"unreplaced images in {entry['preview'].name}: {missing}")
    print(f"{prefix}content bytes", len(html.encode("utf-8")))
    return {
        "title": entry["title"],
        "author": entry["author"],
        "digest": entry["digest"],
        "content": html,
        "fileid": cover_id,
        "cdn": cover_cdn,
        "cdn_235": cdn_235,
        "cdn_11": cdn_11,
        "source_url": entry["source_url"],
        "article_type": entry["article_type"],
        "writer_id": entry["writer_id"],
        "album": entry["album"],
    }


def publish(
    previews: list[Path], *, cover: Path | None, no_cover: bool, dry_run: bool
) -> None:
    if not previews:
        raise RuntimeError("at least one preview directory is required")
    if len(previews) > MAX_MULTI_ARTICLES:
        raise RuntimeError(
            f"WeChat MP supports at most {MAX_MULTI_ARTICLES} articles in one draft (got {len(previews)})"
        )
    if len(previews) > 1 and cover is not None:
        raise RuntimeError("--cover can only be used with a single article")

    entries = [
        _load_preview(p, cover=(cover if len(previews) == 1 else None), no_cover=no_cover)
        for p in previews
    ]

    sess, token, ticket, slave_user = session_with_token()
    print("logged in as", slave_user, "token", token)

    head = entries[0]
    existing, data_seq = find_existing(
        sess, token, head["title"], (head["meta"].get("draft") or {}).get("appMsgId")
    )
    print("existing draft", existing or "(none)", "data_seq", data_seq, "count", len(entries))

    writer_id = reward_writer_id(sess, token)
    print("reward 1 writer", writer_id)
    print("claim_source", CLAIM_SOURCE_PERSONAL, "个人观点，仅供参考")
    print("comment open=1 only_fans=1 auto_elect=1")

    albums_cache: list[dict] | None = None
    for idx, entry in enumerate(entries):
        entry["writer_id"] = writer_id
        if album_title_for_source(entry["source_md"]) and albums_cache is None:
            albums_cache = list_albums(sess, token)
        entry["album"] = resolve_album(sess, token, entry["source_md"], albums=albums_cache)
        tag = f"[{idx + 1}/{len(entries)}] " if len(entries) > 1 else ""
        if entry["album"]:
            print(f"{tag}album", entry["album"].get("title"), entry["album"].get("id"))
        else:
            print(f"{tag}album (none)")
        if dry_run:
            print(f"{tag}DRY_RUN title", entry["title"])
            print(f"{tag}DRY_RUN cover", entry["cover_path"] or "(none)")
            print(f"{tag}DRY_RUN original", 1, "article_type", entry["article_type"])

    if dry_run:
        return

    payload_articles: list[dict] = []
    for idx, entry in enumerate(entries):
        prefix = f"[{idx + 1}/{len(entries)}] " if len(entries) > 1 else ""
        if len(entries) > 1:
            print(f"{prefix}uploading {entry['title']}")
        payload_articles.append(
            _upload_article_assets(sess, token, ticket, slave_user, entry, prefix=prefix)
        )

    result = save_draft(
        sess,
        token,
        app_msg_id=existing,
        data_seq=data_seq,
        articles=payload_articles,
    )
    err = save_error(result)
    if err and existing and "320002" in err:
        print("stale draft", existing, err, "; creating a new draft")
        existing = None
        result = save_draft(
            sess,
            token,
            app_msg_id=None,
            data_seq=0,
            articles=payload_articles,
        )
        err = save_error(result)
    (head["preview"] / "draft-result.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2)[:8000],
        encoding="utf-8",
    )
    app_msg_id = result.get("appMsgId") or existing
    print("ret", result.get("ret", result.get("base_resp", {}).get("ret")), "appMsgId", app_msg_id)
    if err:
        print("errmsg", err)
        raise SystemExit(1)
    _check_server_filtered_styles(result, entries)
    print(
        "style_check OK",
        f"articles={len(result.get('filter_content_html') or [])}",
        "empty_style=0",
        "quoted_style=0",
    )

    parsed_id = int(app_msg_id) if str(app_msg_id).isdigit() else app_msg_id
    for idx, entry in enumerate(entries):
        meta = entry["meta"]
        meta["cover"] = "images/cover-235.jpg" if entry["cover_path"] is not None else ""
        draft_info = {
            "appMsgId": parsed_id,
            "status": "saved",
            "account": slave_user,
            "original": True,
            "updated": bool(existing),
            "reward": True,
            "claimSourceType": CLAIM_SOURCE_PERSONAL,
            "onlyFansCanComment": True,
            "autoElectComment": True,
            "album": (entry["album"].get("title") if entry["album"] else None),
        }
        if len(entries) > 1:
            draft_info["multiCount"] = len(entries)
            draft_info["multiIndex"] = idx
        meta["draft"] = draft_info
        entry["meta_path"].write_text(
            json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    print("DRAFT_OK", app_msg_id, "update" if existing else "create", f"count={len(entries)}")
    print(
        f"https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type={APPMSG_TYPE}"
        f"&appmsgid={app_msg_id}&token={token}&lang=zh_CN"
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Upsert a single- or multi-article WeChat MP original draft"
    )
    parser.add_argument(
        "targets",
        nargs="*",
        help="One or more Markdown articles or wechat-preview directories (2-8 targets create a multi-article draft)",
    )
    parser.add_argument("--cover", type=Path, help="Source illustration to compose into cover-235.jpg")
    parser.add_argument("--no-cover", action="store_true", help="Save draft without a cover image")
    parser.add_argument("--captions", type=Path, help="JSON file mapping image keys to concise captions")
    parser.add_argument("--list", action="store_true", help="List current drafts and exit")
    parser.add_argument("--dry-run", action="store_true", help="Login and match drafts, do not save")
    args = parser.parse_args()

    if args.list:
        sess, token, _ticket, slave_user = session_with_token()
        print("logged in as", slave_user, "token", token)
        cmd_list(sess, token)
        return
    if not args.targets:
        parser.error("at least one target markdown or preview directory is required")
    captions = args.captions.resolve() if args.captions else None
    previews: list[Path] = []
    for raw in args.targets:
        target = Path(raw)
        if not target.is_absolute():
            target = (Path.cwd() / target).resolve()
        previews.append(preview_dir_from_arg(target, no_cover=args.no_cover, captions=captions))
    cover = args.cover.resolve() if args.cover else None
    publish(previews, cover=cover, no_cover=args.no_cover, dry_run=args.dry_run)


if __name__ == "__main__":
    main()
