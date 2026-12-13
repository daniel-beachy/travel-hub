"""Run fli or stays exactly like their own CLIs, then add what Google sent that the libraries drop.

    python -I py/th_py.py fli flights PDX CUN 2030-03-03 ... --format json
    python -I py/th_py.py stays search Lisbon --check-in ... --format json

- `fli flights`: adds `price_insights` from the search page: Google's typical price
  range for similar trips at that time of year (`low`, `high`), its usual price,
  the lowest price now, and the route's recent price history when Google includes it.
- `stays search`: adds per hotel `deal_pct` (Google's "N% less than usual", negative
  for "more than usual"), `deal_text`, and `display_price_with_taxes` (Google's nightly
  price including taxes and fees).

If anything about the extras fails (Google changed its page), the library's own
output is printed unchanged, so the hub never loses prices because of this file.
"""

from __future__ import annotations

import contextlib
import io
import json
import re
import sys
from datetime import UTC, datetime
from typing import Any

captured: list[Any] = []


def run_cli(entry, argv: list[str]) -> tuple[int, str]:
    out = io.StringIO()
    sys.argv = argv
    code = 0
    with contextlib.redirect_stdout(out):
        try:
            result = entry()
            code = result if isinstance(result, int) else 0
        except SystemExit as e:
            code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
    return code, out.getvalue()


def money(v: Any) -> float | None:
    if isinstance(v, list) and len(v) > 1 and isinstance(v[1], (int, float)):
        return v[1]
    return None


def flight_insights(inner: Any) -> dict[str, Any] | None:
    block = inner[5] if isinstance(inner, list) and len(inner) > 5 else None
    if not isinstance(block, list) or len(block) < 6:
        return None
    low, high = money(block[4]), money(block[5])
    if low is None or high is None:
        return None
    history = []
    raw = block[10] if len(block) > 10 else None
    if isinstance(raw, list) and raw and isinstance(raw[0], list):
        for point in raw[0]:
            if isinstance(point, list) and len(point) == 2 and all(isinstance(x, (int, float)) for x in point):
                day = datetime.fromtimestamp(point[0] / 1000, UTC).date().isoformat()
                history.append([day, point[1]])
    return {
        "lowest": money(block[1]),
        "usual": money(block[2]),
        "low": low,
        "high": high,
        "history": history,
    }


DEAL = re.compile(r"(\d{1,3})% (less|more) than usual", re.I)
PRICE = re.compile(r"[\d,]+(?:\.\d+)?")


def find_deal(node: Any) -> tuple[int, str] | None:
    if isinstance(node, str):
        m = DEAL.search(node)
        if m:
            pct = int(m.group(1))
            return (pct if m.group(2).lower() == "less" else -pct, m.group(0))
        return None
    if isinstance(node, list):
        for child in node:
            hit = find_deal(child)
            if hit:
                return hit
    return None


def parse_price(s: Any) -> float | None:
    if not isinstance(s, str):
        return None
    m = PRICE.search(s)
    return float(m.group(0).replace(",", "")) if m else None


def hotel_extras(entry: list) -> dict[str, Any]:
    extras: dict[str, Any] = {}
    block = entry[6] if len(entry) > 6 else None
    prices = block[2] if isinstance(block, list) and len(block) > 2 and isinstance(block[2], list) else None
    if prices is None:
        return extras
    deal = find_deal(prices)
    if deal:
        extras["deal_pct"], extras["deal_text"] = deal
    pair = prices[1] if len(prices) > 1 and isinstance(prices[1], list) else None
    if pair and len(pair) >= 2:
        before, after = parse_price(pair[0]), parse_price(pair[1])
        if before and after and after >= before:
            extras["display_price_with_taxes"] = after
    return extras


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: th_py.py fli|stays <args>", file=sys.stderr)
        return 2
    tool, args = argv[0], argv[1:]
    if tool == "fli":
        import fli.search.flights as flights_mod

        original = flights_mod.fetch_payload

        def capture(client, url):
            inner = original(client, url)
            captured.append(inner)
            return inner

        flights_mod.fetch_payload = capture
        from fli.cli import cli

        code, out = run_cli(cli, ["fli", *args])
        try:
            data = json.loads(out)
            if args and args[0] == "flights" and captured and isinstance(data, dict) and data.get("success") is not False:
                insights = flight_insights(captured[0])
                if insights:
                    data["price_insights"] = insights
            out = json.dumps(data)
        except Exception:  # noqa: BLE001 - never lose the library's own output
            pass
        sys.stdout.write(out)
        return code
    if tool == "stays":
        import stays.search.hotels as hotels_mod
        from stays.search.parse.search_parser import _find_hotel_entries

        original = hotels_mod.parse_search_response

        def capture(inner):
            captured.append(inner)
            return original(inner)

        hotels_mod.parse_search_response = capture
        from stays.cli._entry import run

        code, out = run_cli(run, ["stays", *args])
        try:
            data = json.loads(out)
            if captured and isinstance(data, dict) and isinstance(data.get("hotels"), list):
                extras = {}
                for entry in _find_hotel_entries(captured[0]):
                    key = entry[20] if len(entry) > 20 and isinstance(entry[20], str) else None
                    if key:
                        extras[key] = hotel_extras(entry)
                for h in data["hotels"]:
                    h.update(extras.get(h.get("entity_key"), {}))
            out = json.dumps(data)
        except Exception:  # noqa: BLE001
            pass
        sys.stdout.write(out)
        return code
    print(f"unknown tool {tool}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
