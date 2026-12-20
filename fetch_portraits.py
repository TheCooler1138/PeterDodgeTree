import argparse
import json
import os
import re
import time
import urllib.parse
import urllib.request

PEOPLE_DIR = "people"
IMAGES_DIR = "images"
REPORT_FILE = "photo_matches_report.txt"
USER_AGENT = "PeterDodgeTreePortraitFetcher/1.0 (https://github.com)"

REGISTER_RE = re.compile(
    r'^(registerFamilyUnit\(\s*"([^"]+)"\s*,\s*)(\[.*\])(\s*\)\s*;?\s*)$',
    re.DOTALL,
)

IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")


def slugify(name: str) -> str:
    cleaned = re.sub(r"\(.*?\)", "", name or "unknown").strip().lower()
    cleaned = re.sub(r"[^a-z0-9]+", "_", cleaned).strip("_")
    return cleaned or "unknown_person"


def extract_years(birth: str, death: str) -> list[str]:
    years = re.findall(r"\b(1[0-9]{3}|20[0-2][0-9])\b", f"{birth} {death}")
    return list(dict.fromkeys(years))


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def search_wikimedia_portrait(name: str, birth: str, death: str) -> dict | None:
    """Search Wikimedia Commons for a matching portrait image."""
    clean_name = re.sub(r"\(.*?\)", "", name).strip()
    years = extract_years(birth, death)

    queries = [f'"{clean_name}" portrait', f'"{clean_name}"']
    if years:
        queries.insert(0, f'"{clean_name}" {years[0]}')

    for query in queries:
        params = urllib.parse.urlencode(
            {
                "action": "query",
                "format": "json",
                "generator": "search",
                "gsrsearch": f"filetype:bitmap {query}",
                "gsrnamespace": 6,  # File: namespace on Wikimedia Commons
                "gsrlimit": 5,
                "prop": "imageinfo",
                "iiprop": "url|size|extmetadata",
                "iiurlwidth": 400,
            }
        )
        api_url = f"https://wikimedia.org?{params}"

        try:
            data = fetch_json(api_url)
        except Exception as exc:
            print(f"    [!] Search error for {clean_name}: {exc}")
            time.sleep(2)
            continue

        pages = data.get("query", {}).get("pages", {})
        for page in pages.values():
            title = page.get("title", "")
            info_list = page.get("imageinfo", [])
            if not info_list:
                continue

            info = info_list[0]
            img_url = info.get("thumburl") or info.get("url")
            if not img_url or not any(
                img_url.lower().split("?")[0].endswith(ext) for ext in IMAGE_EXTENSIONS
            ):
                continue

            # Require the full name to appear in the file title or description
            meta = info.get("extmetadata", {})
            desc = meta.get("ImageDescription", {}).get("value", "")
            haystack = f"{title} {desc}".lower()

            if clean_name.lower() in haystack:
                return {
                    "url": img_url,
                    "title": title,
                    "description_url": info.get("descriptionurl", ""),
                }

        time.sleep(1.2)  # Polite rate-limit delay

    return None


def download_image(url: str, dest_path: str) -> bool:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read()
        with open(dest_path, "wb") as f:
            f.write(data)
        return True
    except Exception as exc:
        print(f"    [!] Failed downloading {url}: {exc}")
        return False


def main():
    parser = argparse.ArgumentParser(
        description="Fetch Wikimedia Commons portraits for people/*.js files."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Search and log matches without downloading images or modifying .js files.",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Re-search even if a person already has a photo field set.",
    )
    args = parser.parse_args()

    if not os.path.isdir(PEOPLE_DIR):
        print(f"Error: '{PEOPLE_DIR}/' folder not found in current directory.")
        return

    os.makedirs(IMAGES_DIR, exist_ok=True)
    checked_ids = set()
    match_cache: dict[str, str] = {}
    report_lines = []

    js_files = sorted(f for f in os.listdir(PEOPLE_DIR) if f.endswith(".js"))
    print(f"Scanning {len(js_files)} file(s) in {PEOPLE_DIR}/...")

    for fname in js_files:
        fpath = os.path.join(PEOPLE_DIR, fname)
        with open(fpath, "r", encoding="utf-8") as f:
            raw_text = f.read()

        m = REGISTER_RE.match(raw_text)
        if not m:
            print(f"  [Skip] Unrecognized format in {fname}")
            continue

        prefix, source_name, json_blob, suffix = m.groups()
        try:
            records = json.loads(json_blob)
        except json.JSONDecodeError as exc:
            print(f"  [Skip] JSON error in {fname}: {exc}")
            continue

        file_changed = False

        for person in records:
            pid = person.get("id", "")
            name = person.get("name", "").strip()
            if not pid or not name:
                continue

            # Reuse result if this person appears in both parent and child files
            if pid in match_cache:
                if person.get("photo") != match_cache[pid]:
                    person["photo"] = match_cache[pid]
                    file_changed = True
                continue

            if not args.overwrite and person.get("photo"):
                continue

            if pid in checked_ids:
                continue
            checked_ids.add(pid)

            print(f"  Searching: {name} ({person.get('birth', '?')} - {person.get('death', '?')})")
            match = search_wikimedia_portrait(
                name, person.get("birth", ""), person.get("death", "")
            )

            if not match:
                continue

            ext = os.path.splitext(match["url"].split("?")[0])[1].lower() or ".jpg"
            rel_photo_path = f"{IMAGES_DIR}/{slugify(name)}{ext}"

            print(f"    -> Match found: {match['title']}")
            report_lines.append(
                f"{name} ({pid})\n"
                f"  File: {rel_photo_path}\n"
                f"  Source: {match['description_url']}\n"
            )

            if not args.dry_run:
                if download_image(match["url"], rel_photo_path):
                    person["photo"] = rel_photo_path
                    match_cache[pid] = rel_photo_path
                    file_changed = True
                    print(f"    -> Saved to {rel_photo_path}")

        if file_changed and not args.dry_run:
            updated_js = f"{prefix}{json.dumps(records, indent=2)}{suffix}"
            with open(fpath, "w", encoding="utf-8") as f:
                f.write(updated_js)
            print(f"  [Updated] {fname}")

    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        if report_lines:
            f.write("\n".join(report_lines))
        else:
            f.write("No matching portraits found.\n")

    print(f"\nFinished! Review matches in {REPORT_FILE}.")


if __name__ == "__main__":
    main()
