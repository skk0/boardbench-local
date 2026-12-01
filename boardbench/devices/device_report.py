"""Parse the vendor-independent, receive-only device configuration snapshot."""

import json
import re

FIELDS = {
    "manufacturer": "品牌", "board": "板型", "board_id": "板型 ID",
    "hardware_revision": "硬件版本", "chip": "主控", "firmware": "固件",
    "version": "固件版本", "sdk_version": "开发框架",
    "flash_bytes": "Flash", "ram_bytes": "RAM", "psram_bytes": "PSRAM",
}
CAPACITIES = {"flash_bytes", "ram_bytes", "psram_bytes"}
SOURCE = "设备上报"
BASES = {"configured": "固件配置", "detected": "板端探测"}
PERIPHERAL_STATES = {"configured": "固件配置", "detected": "设备检测到", "absent": "设备声明未安装", "unknown": "未知"}
PART_ID = re.compile(r"[a-z0-9][a-z0-9_.-]{0,39}")
UNKNOWN = {"unknown", "n/a", "未知"}


def _text(value, limit=80):
    if isinstance(value, str):
        value = value.strip()
        if value.isprintable() and len(value) <= limit:
            return value
    return ""


def capacity(value):
    if type(value) is not int or not 0 <= value <= 2**53 - 1:
        return ""
    if value:
        for size, unit in ((2**30, "GiB"), (2**20, "MiB"), (2**10, "KiB")):
            if value % size == 0:
                return f"{value // size} {unit}"
    return f"{value} B"


def _peripherals(entries):
    parts = {}
    if not isinstance(entries, list):
        return parts
    for item in entries[:32]:
        if not isinstance(item, dict):
            continue
        part_id = item.get("id")
        if not isinstance(part_id, str) or not PART_ID.fullmatch(part_id) or part_id in parts:
            continue
        state = _text(item.get("status"))
        model = _text(item.get("model"))
        parts[part_id] = {
            "id": part_id, "name": _text(item.get("name")) or part_id,
            "model": model, "details": _text(item.get("details"), 120),
            "status": PERIPHERAL_STATES.get(state, "未知"),
        }
    return parts


def parse_device_report(line):
    line = line.strip()
    if not line.startswith("{") or len(line) > 4095 or len(line.encode("utf-8", "replace")) > 4095:
        return None
    try:
        data = json.loads(line)
    except (ValueError, RecursionError):
        return None
    if (not isinstance(data, dict) or type(data.get("bb")) is not int
            or data["bb"] != 1 or data.get("type") != "device"):
        return None
    sources = data.get("sources")
    if not isinstance(sources, dict):
        sources = {}
    fields = {}
    for key in FIELDS:
        value = capacity(data.get(key)) if key in CAPACITIES else _text(data.get(key))
        if value and value.casefold() not in UNKNOWN:
            basis = BASES.get(_text(sources.get(key)))
            fields[key] = (value, f"{SOURCE} · {basis}" if basis else SOURCE)
    peripherals = data.get("peripherals")
    parts = _peripherals(peripherals)
    return (fields, parts) if fields or parts or peripherals == [] else None
