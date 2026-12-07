import argparse
import html
import re
import sys
import time
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_BYTES = 8 * 1024 * 1024
MAX_TEXT = 100_000
BLOCK = set("address article aside blockquote br dd div dl dt figcaption footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table td th tr ul".split())
OMIT = {"script", "style", "noscript", "svg", "template", "nav", "footer", "aside"}


def web_url(value):
    parts = urlsplit(value)
    return parts.scheme in {"http", "https"} and bool(parts.hostname) and parts.username is None


class WebRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not web_url(newurl):
            raise ValueError("Перенаправление ведёт за пределы HTTP(S).")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.body = []
        self.main = []
        self.in_body = False
        self.main_tags = []
        self.hidden = []

    def boundary(self, tag):
        if tag in BLOCK and self.in_body and not self.hidden:
            self.body.append("\n")
            if self.main_tags:
                self.main.append("\n")

    def handle_starttag(self, tag, attrs):
        if tag == "body":
            self.in_body = True
        if tag in OMIT:
            self.hidden.append(tag)
        if tag in {"main", "article"} and not self.hidden:
            self.main_tags.append(tag)
        self.boundary(tag)

    def handle_endtag(self, tag):
        self.boundary(tag)
        if self.hidden and self.hidden[-1] == tag:
            self.hidden.pop()
        if self.main_tags and self.main_tags[-1] == tag:
            self.main_tags.pop()
        if tag == "body":
            self.in_body = False

    def handle_data(self, data):
        if self.in_body and not self.hidden:
            self.body.append(data)
            if self.main_tags:
                self.main.append(data)

    def extract(self):
        def clean(chunks):
            lines = (" ".join(line.split()) for line in "".join(chunks).splitlines())
            return "\n".join(line for line in lines if line)
        main = clean(self.main)
        return main if len(main) >= 200 else clean(self.body)


def read_export(source):
    category = "Без категории"
    title = ""
    fence = 0
    for line in source.splitlines():
        boundary = re.match(r"^(~{3,})(?:text)?\s*$", line)
        if boundary:
            size = len(boundary[1])
            if not fence:
                fence = size
            elif size >= fence:
                fence = 0
            continue
        if fence:
            continue
        if line.startswith("## "):
            category = line[3:].strip()
        elif line.startswith("### "):
            title = line[4:].strip()
        elif line.startswith("Источник: "):
            url = re.sub(r"""\\([\\<>&\x60*_[\]#!|~])""", r"\1", line.removeprefix("Источник: ").strip())
            if web_url(url):
                yield category, title or url, url


def fetch_text(opener, url):
    request = Request(url, headers={"User-Agent": "DiaPageTextExporter/1.0", "Accept": "text/html,application/xhtml+xml"})
    with opener.open(request, timeout=15) as response:
        if response.headers.get_content_type() not in {"text/html", "application/xhtml+xml"}:
            raise ValueError("По ссылке пришёл файл вместо HTML.")
        raw = response.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("HTML больше 8 МиБ.")
        charset = response.headers.get_content_charset()
    if not charset:
        match = re.search(rb"""charset\s*=\s*['"]?([-\w]+)""", raw[:4096], re.I)
        charset = match[1].decode("ascii") if match else "utf-8-sig"
    page = Page()
    page.feed(raw.decode(charset, errors="replace"))
    page.close()
    text = page.extract()
    if not text:
        raise ValueError("В HTML нет доступного текста. Возможно, страница загружает его через JavaScript.")
    return text


def markdown_block(text):
    longest = max((len(run) for run in re.findall(r"~{3,}", text)), default=2)
    fence = "~" * (longest + 1)
    return f"{fence}text\n{text}\n{fence}\n"


def main():
    parser = argparse.ArgumentParser(description="Скачать текст страниц из Markdown-экспорта Dia.")
    parser.add_argument("input", nargs="?", type=Path, help="Существующий Markdown, выгруженный из Dia")
    parser.add_argument("--limit", type=int, help="Обработать только первые N ссылок")
    args = parser.parse_args()
    if args.limit is not None and args.limit < 1:
        parser.error("--limit должен быть больше нуля")
    source = args.input
    if source is None:
        entered = input("Перетащи Markdown из Dia в это окно и нажми Enter:\n> ").strip().strip('"')
        if not entered:
            return 0
        source = Path(entered)
    rows = list(read_export(source.read_text(encoding="utf-8-sig")))[:args.limit]
    if not rows:
        raise ValueError("В файле нет ссылок со строкой «Источник:» из экспорта Dia.")

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    output = source.with_name(f"{source.stem}-text-{stamp}.md")
    opener = build_opener(WebRedirect())
    cached = {}
    copied = 0
    with output.open("x", encoding="utf-8") as target:
        target.write("# Текст страниц из Dia\n")
        last_category = None
        for index, (category, title, url) in enumerate(rows, 1):
            if category != last_category:
                target.write(f"\n## {category}\n")
                last_category = category
            target.write(f"\n### {title}\n\nИсточник: {html.escape(url, quote=False)}\n\n")
            if url not in cached:
                if cached:
                    time.sleep(1)
                try:
                    cached[url] = (fetch_text(opener, url), None)
                except (OSError, ValueError, LookupError) as error:
                    cached[url] = (None, str(error))
            text, error = cached[url]
            if error is not None:
                target.write("Пропущено: " + html.escape(" ".join(error.split())) + "\n")
            else:
                if len(text) > MAX_TEXT:
                    target.write(f"Сохранены первые {MAX_TEXT:,} символов.\n\n")
                target.write(markdown_block(text[:MAX_TEXT]))
                copied += 1
            target.flush()
            print(f"[{index}/{len(rows)}] {'Текст сохранён' if error is None else 'Пропущено'}", flush=True)
    print(f"\nФайл: {output}\nПолучен текст: {copied} из {len(rows)}.")
    return 0 if copied else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, EOFError) as error:
        print(f"Ошибка: {error}", file=sys.stderr)
        sys.exit(1)

