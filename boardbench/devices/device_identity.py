"""Recognize explicit identification lines received from the device."""

import re

# The first thing an ESP prints after any reset. A crash usually cuts the previous line
# short, so the banner is accepted at the end of a line, not only as a whole line.
ROM = re.compile(r"(?:^|(?<=[^'\"(]))ESP-ROM:(esp32(?:s2|s3|c3|c5|c6|c61|h2|p4)|esp8684)(?:-[a-z0-9]+)*-[0-9]{8}$")
ROM_CLASSIC = re.compile(r"ets [A-Z][a-z]{2} [ 0-9][0-9] 20[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}")
PYTHON = re.compile(
    r"(?P<runtime>MicroPython(?: \(with v2\.0 preview\))?|Adafruit CircuitPython) "
    r"(?P<version>v?[0-9][0-9A-Za-z.+_-]{0,63}) on [0-9]{4}-[0-9]{2}-[0-9]{2}; "
    r"(?P<board>[^;]{1,96}) with (?P<chip>[^;]{1,64})"
)
XIAOZHI = re.compile(
    r"I\s*\([0-9]+\) Board: UUID=[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
    r" SKU=([a-zA-Z0-9][a-zA-Z0-9_./-]{0,79})"
)
APP_INFO = re.compile(r"I\s*\(\d+\) (?:app_init|cpu_start): (Project name|App version|ESP-IDF):\s+([A-Za-z0-9][A-Za-z0-9.+_/-]{0,79})")
APP_FIELDS = {"Project name": "firmware", "App version": "version", "ESP-IDF": "sdk_version"}
FLASH_CONFIG = re.compile(r"I\s*\(\d+\) boot(?:\.esp[0-9a-z]+)?: SPI Flash Size\s*:\s*([1-9]\d{0,3})\s*MB")
PSRAM_DETECTED = re.compile(r"I\s*\(\d+\) esp_psram: Found ([1-9]\d{0,3})\s*MB PSRAM device")
COLOR = re.compile(r"\x1b\[[0-9;]*m")
STARTUP_IDENTITIES = {"ROM 启动标识", "解释器启动标识", "诊断固件启动标识"}


def identify(line):
    if len(line) > 512:
        return None
    line = COLOR.sub("", line).strip()
    if not line.isprintable():
        return None
    rom = ROM.search(line)
    if rom:
        return "ROM 启动标识", {"chip": "ESP32-C2" if rom[1] == "esp8684" else "ESP32-" + rom[1][5:].upper()}
    if ROM_CLASSIC.fullmatch(line):
        return "ROM 启动标识", {"chip": "ESP32"}
    banner = PYTHON.fullmatch(line)
    if banner:
        return "解释器启动标识", {
            "firmware": banner["runtime"] + " " + banner["version"],
            "board": banner["board"], "chip": banner["chip"],
        }
    app = APP_INFO.fullmatch(line)
    if app:
        return "ESP-IDF 应用信息", {APP_FIELDS[app[1]]: app[2]}
    if flash := FLASH_CONFIG.fullmatch(line):
        return "启动日志 · 引导配置", {"flash_bytes": f"{flash[1]} MiB"}
    if psram := PSRAM_DETECTED.fullmatch(line):
        return "启动日志 · PSRAM 探测", {"psram_bytes": f"{psram[1]} MiB"}
    sku = XIAOZHI.fullmatch(line)
    if sku:
        return "小智格式的板型声明", {"board": sku[1]}
    declared = re.fullmatch(r"BoardBenchProbe board: ([A-Za-z0-9][A-Za-z0-9._ /-]{0,79})", line)
    if declared:
        return "诊断固件板型声明", {"board": declared[1].strip()}
    if line == "BoardBenchProbe ready":
        return "诊断固件启动标识", {"firmware": "BoardBenchProbe"}
    return None

# Exact board IDs published in ArduinoCore-avr/boards.txt and CircuitPython's
# adafruit_feather_esp32s3_4mbflash_2mbpsram/mpconfigboard.mk.
USB_BOARDS = {
    (0x2341, 0x0043): "Arduino Uno",
    (0x2A03, 0x0043): "Arduino Uno",
    (0x2341, 0x0042): "Arduino Mega 2560",
    (0x2A03, 0x0042): "Arduino Mega 2560",
    (0x239A, 0x811C): "Adafruit Feather ESP32S3 4MB Flash 2MB PSRAM",
}

# Raspberry Pi's usb-pid registry lists these as CDC firmware interfaces.
USB_SERIAL_INTERFACES = {
    (0x2E8A, 0x0005): "Raspberry Pi MicroPython CDC",
    (0x2E8A, 0x0009): "Raspberry Pi Pico SDK CDC",
    (0x2E8A, 0x000A): "Raspberry Pi Pico SDK CDC",
    (0x2E8A, 0x000B): "Raspberry Pi CircuitPython CDC",
}


def usb_model(port):
    ids = port.get("vid"), port.get("pid")
    pair = "%04X:%04X" % ids if all(type(v) is int for v in ids) else ""
    if ids in USB_BOARDS:
        return "board", USB_BOARDS[ids], f"USB 板型标识 {pair}"
    if ids in USB_SERIAL_INTERFACES:
        return "interface", USB_SERIAL_INTERFACES[ids], f"USB 接口标识 {pair}"
    if ids == (0x1A86, 0x7523):
        bridge = "CH340" if re.search(r"\bCH340\b", port.get("label") or "", re.I) else "CH340/CH341 系列"
    elif ids == (0x10C4, 0xEA60):
        bridge = "CP210x 系列"
    elif ids == (None, None) and re.fullmatch(r"USB-SERIAL CH340(?: \(COM\d+\))?", port.get("label") or "", re.I):
        bridge = "CH340"
    else:
        return None
    return "bridge", bridge, ("USB 串口标识 " + pair).strip()
