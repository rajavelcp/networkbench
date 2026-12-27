"""Writes tests/fixtures/markdown-netbox.json: texts, and what NetBox's own code makes of them.

    pip install markdown==3.11.4 nh3==0.3.8
    python3 scripts/markdown-fixture.py

The versions and the settings are those of NetBox 4.7 (requirements.txt, render_markdown in
utilities/templatetags/builtins/filters.py, utilities/markdown.py, utilities/constants.py). Texts are
the named cases below and random ones made of pieces, with a fixed seed. For a longer search, give a
count, a seed and a file, and read that file in the test instead: 200 1 /tmp/more.json
"""
import json
import random
import re
import sys
from html.parser import HTMLParser

import markdown
import nh3
from markdown.extensions.tables import TableExtension
from markdown.inlinepatterns import SimpleTagPattern


class Strikethrough(markdown.Extension):
    def extendMarkdown(self, md):
        md.inlinePatterns.register(SimpleTagPattern(r"(~{2})(.+?)(~{2})", "del"), "strikethrough", 200)


TAGS = set("a b blockquote br code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i img li ol p pre strong table tbody td th thead tr ul".split())
ATTRIBUTES = {"a": {"href", "title"}, "div": {"class"}, "img": {"alt", "src", "title"}, "td": {"align"}, "th": {"align"}, **{f"h{n}": {"id"} for n in range(1, 7)}}
SCHEMES = set("file ftp ftps http https irc mailto sftp ssh tel telnet tftp vnc xmpp".split())


def netbox(text):
    html = markdown.markdown(text, extensions=["def_list", "fenced_code", Strikethrough(), TableExtension(use_align_attribute=True)])
    return nh3.clean(html, tags=TAGS, attributes=ATTRIBUTES, url_schemes=SCHEMES)


class Tree(HTMLParser):
    """The HTML as [tag, attributes, children]."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.open = [["", {}, []]]

    def handle_starttag(self, tag, attrs):
        node = [tag, {k: v for k, v in attrs if k != "rel"}, []]
        self.open[-1][2].append(node)
        if tag not in ("br", "hr", "img"):
            self.open.append(node)

    def handle_endtag(self, tag):
        if tag not in ("br", "hr", "img"):
            self.open.pop()

    def handle_data(self, data):
        children = self.open[-1][2]
        if children and isinstance(children[-1], str):
            children[-1] += data
        else:
            children.append(data)


def tree(text):
    parser = Tree()
    parser.feed(netbox(text))
    return parser.open[0][2]


T = "| A | B |\n|---|---|\n| 1 | 2 |"
CASES = [
    T, f"text\n{T}", f"{T}\ntext", f"## H\n{T}", f"- x\n{T}", f"```\nx\n```\n{T}", f"{T}\n```\nx\n```", f"{T}\n{T}", f"{T}\n- a", f"{T}\n## H",
    "| A | B |\n|---|---|\n| 1 | 2 | 3 |\n| 1 |", "| A | B |\n|---|\n| 1 | 2 |", "| A | B |\n|\u2014|\u2014|\n| 1 | 2 |", "| A | B |\n|-|:-:|\n| 1 | 2 |",
    "| A | B |\n|---|---|\n| `a|b` | 2 |", "| A | B |\n|---|---|\n| `a\\|b` | 2 |", "| A | B |\n|---|---|\n| a\\|b | 2 |", "| A | B |\n|---|---|\n| a` | b` |",
    "| A | B |\n|---|---|\n| C:\\ | b |", "| A |\n|---|\n| 1 |", "| A |\n|---|\n| 1", "A | B\n--- | --:\n1 | 2", "| A | B |\n|---|---|", "| | |\n|---|---|\n| 1 | 2 |",
    "| A | B |\n|---|---|\n| a<br>b | 10.0.*.1 and 10.*.1 |", "| A | B |\n|\t---\t|---|\n| 1\t| 2 |", "text\n- a\n- b", "text\n1. a\n2. b", "- a\n  - b\n- c", "- a\n    - b\n\n    more\n- c",
    "1. a\n\n    " + T.replace("\n", "\n    "), "    " + T.replace("\n", "\n    "), "> " + T.replace("\n", "\n> "), "text\n---\nmore", "text\n\n---\n\nmore", "Term\n: meaning\n: another",
    "**10.0.*.1", "*a **b** c* ***d*** a_b_c __e__", "~~`a` b~~", "``a ` b``", "\\*a\\* \\| \\q", "<vlan-id> a <b", "a<!-- x -->b", "&lt; &amp; & AT&T", "`&lt;`",
    "[a](https://x.example/b_(c) \"T\") [a](<b c>) [a](javascript:x) ![i](https://x.example/p.png)", "[a](u) [b](v \"T\")", "[r] [t][r] [r][] [none]\n\n[r]: https://x.example/ \"T\"",
    "<https://x.example> <a@x.example> https://x.example", "a  \nb\nc", "```text\n| A |\n  x\n```", "```\nnot closed", "~~~\na\n~~~", "#H\n###### H #", "a\r\nb\r\n\r\nc", "", "  \n \n", "::", ": x",
]
PIECES = ["a", "10.0.1.0/24", "VLAN 10", "`x`", "`a|b`", "**b**", "*i*", "_u_", "a_b_c", "~~s~~", "\\|", "|", "`", "*", "**", "_", "<br>", "<vlan-id>", "&lt;", "&", "<", ">", "[t](https://x.example/a)", "[r]", "\\", "2001:db8::/32", "(x)", "[", "#", "-", "1.", ": "]


def words(r, most):
    return " ".join(r.choice(PIECES) for _ in range(r.randint(1, most)))


def line(r):
    indent = " " * r.choice([0] * 8 + [1, 2, 3, 4, 4, 6, 8])
    kind = r.randrange(12)
    if kind == 0:
        return indent + r.choice("-*+") + " " + words(r, 3)
    if kind == 1:
        return f"{indent}{r.randint(1, 12)}. {words(r, 3)}"
    if kind == 2:
        return r.choice(["# ", "##", "> ", ": ", "[r]: https://x.example/", "---", "***", "===", "```", "``` text"]) + ("" if r.random() < 0.5 else words(r, 2))
    if kind < 7:
        columns = r.choice([1, 2, 2, 3])
        rows = [" | ".join(words(r, 2) for _ in range(columns + r.choice([0, 0, 0, 1, -1]))) for _ in range(r.randint(0, 3))]
        lines = [" | ".join(words(r, 2) for _ in range(columns)), "|".join(r.choice(["---", ":--", "--:", ":-:"]) for _ in range(columns)), *rows]
        return "\n".join(f"{indent}| {row} |" for row in lines)
    return indent + words(r, 5) + r.choice(["", "", "  "])


def main():
    count, seed, path = (int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]) if len(sys.argv) > 3 else (240, 1, "tests/fixtures/markdown-netbox.json")
    r = random.Random(seed)
    texts = list(CASES)
    while len(texts) < len(CASES) + count:
        text = "\n".join(part for _ in range(r.randint(1, 5)) for part in ([line(r)] if r.random() < 0.6 else [line(r), ""]))
        # Runs of four or more * are the one part render.ts reads in its own way.
        if not re.search(r"\*{4}", text):
            texts.append(text)
    with open(path, "w") as out:
        out.write("[\n" + ",\n".join(json.dumps([text, tree(text)], ensure_ascii=False) for text in texts) + "\n]\n")


main()
