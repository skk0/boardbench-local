import json
import unittest

from boardbench.bench import Bench
from boardbench.devices.device_identity import identify
from boardbench.devices.device_report import parse_device_report


class DeviceIdentityTests(unittest.TestCase):
    def test_repl_formats_and_unrelated_output(self):
        for line, firmware, board, chip in (
            ("MicroPython v1.24.1 on 2024-11-29; Raspberry Pi Pico with RP2040",
             "MicroPython v1.24.1", "Raspberry Pi Pico", "RP2040"),
            ("Adafruit CircuitPython 11.0.0-alpha.1 on 2026-09-24; Adafruit Feather RP2350 with rp2350a",
             "Adafruit CircuitPython 11.0.0-alpha.1", "Adafruit Feather RP2350", "rp2350a"),
        ):
            with self.subTest(line=line):
                self.assertEqual(identify(line)[1], dict(firmware=firmware, board=board, chip=chip))
        for unrelated in ("CP210x USB to UART Bridge", "E (55) Board: SKU=demo",
                          ">>> print('ESP-ROM:esp32s3-20210327')", "ESP-ROM:esp32s99-20210327",
                          "MicroPython v1.2 on 2025-01-01; " + "x" * 500):
            self.assertIsNone(identify(unrelated))

    def test_board_declarations_on_late_attach(self):
        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        sku = "I (125) Board: UUID=00000000-0000-4000-8000-000000000001 SKU=zhengchen/cam"
        self.assertEqual(identify(sku)[1]["board"], "zhengchen/cam")
        b.log("RX", "串口", "BoardBenchProbe ready")
        b.log("RX", "串口", "BoardBenchProbe board: ATK-DNESP32S3B BOX")
        self.assertEqual(b.components.identity["board"]["value"], "ATK-DNESP32S3B BOX")
        self.assertEqual(b.components.identity["firmware"]["value"], "BoardBenchProbe")
        self.assertIsNone(identify("USB-SERIAL CH340 (COM5)"))

    def test_late_join_and_rom_restart(self):
        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        b.log("RX", "串口", '{"bb":1,"part":"mcu","status":"sample","value":"ESP32-S3 | CPU 240 MHz | uptime 4216 ms"}')
        self.assertEqual(set(b.components.identity), {"chip"})
        self.assertEqual(b.components.identity["chip"]["log_id"], b.current_rx_log_id)
        b.log("RX", "串口", '{"bb":1,"part":"camera","status":"absent"}')
        generation = b.connection_id
        b.log("RX", "串口", "ESP-ROM:esp32s3-20210327")
        self.assertEqual(b.connection_id, generation + 1)
        self.assertFalse(b.components.last)
        self.assertEqual(b.tx, 0)

    def test_scoped_rx_only_and_log_provenance(self):
        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        b.log("TX", "串口", "BoardBenchProbe ready")
        self.assertEqual(b.components.identity, {})
        for rom, chip in (("esp32c3-api1-20210207", "ESP32-C3"), ("esp32c6-20220919", "ESP32-C6"),
                          ("esp32s3-20210327", "ESP32-S3")):
            b.log("RX", "串口", "ESP-ROM:" + rom)
            self.assertEqual(b.components.identity["chip"]["value"], chip)
        rom_log = b.current_rx_log_id
        sku = "I (125) Board: UUID=00000000-0000-4000-8000-000000000001 SKU=example-kit"
        b.log("RX", "串口", "\x1b[0;32m" + sku + "\x1b[0m")
        fields = b.components.identity
        self.assertEqual(set(fields), {"chip", "board"})
        self.assertEqual(fields["chip"]["log_id"], rom_log)
        self.assertEqual(fields["board"]["value"], "example-kit")
        self.assertEqual(fields["board"]["log_id"], b.current_rx_log_id)
        b.log("RX", "串口", "ESP-ROM:esp32c6-20220919")
        self.assertNotIn("board", fields)
        b.log("RX", "串口", "BoardBenchProbe ready")
        self.assertEqual(fields["firmware"]["value"], "BoardBenchProbe")
        self.assertEqual(b.profile, "通用串口设备")
        self.assertEqual(b.tx, 0)
        b.new(b.profile)
        self.assertFalse(fields)

    def test_usb_fallback_is_scoped_and_bridge_is_never_the_board(self):
        from boardbench.devices.device_identity import usb_model

        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        for vid, pid, label, field, model in (
            (0x1A86, 0x7523, "USB-SERIAL CH340 (COM5)", "bridge", "CH340"),
            (0x1A86, 0x7523, "USB Serial", "bridge", "CH340/CH341 系列"),
            (0x2E8A, 0x0005, "Board in CDC mode", "interface", "Raspberry Pi MicroPython CDC"),
            (0x239A, 0x811C, "", "board", "Adafruit Feather ESP32S3 4MB Flash 2MB PSRAM"),
        ):
            b.usb_identification = usb_model(dict(vid=vid, pid=pid, label=label))
            b.record_usb_identity()
            self.assertEqual(set(b.device_identity), {field})
            info = b.device_identity[field]
            self.assertEqual(info["value"], model)
            self.assertIn(model, b.db.execute("SELECT message FROM logs WHERE id=?", (info["log_id"],)).fetchone()[0])
        self.assertIsNone(usb_model(dict(vid=0x303A, pid=0x1001, label="USB JTAG/serial")))
        b.log("RX", "串口", "BoardBenchProbe board: actual-board")
        self.assertEqual(b.device_identity["board"]["value"], "actual-board")
        b.log("RX", "串口", "ESP-ROM:esp32s3-20210327")
        self.assertEqual(b.device_identity["board"], info)
        b.new(b.profile)
        self.assertFalse(b.device_identity)

    def test_model_notices_are_scoped_deduplicated_and_reference_rx(self):
        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        line = 'I (200) camera: Detected OV2640 camera'
        b.log("TX", "串口", line)
        b.log("RX", "串口", 'E (200) camera: Detected OV5640 camera')
        original = b.log("RX", "串口", line)
        b.log("RX", "串口", line)
        sample = '{"bb":1,"part":"temperature","status":"sample","model":"BME280"}'
        first = b.log("RX", "串口", sample)
        b.log("RX", "串口", sample)
        messages = [r[0] for r in b.db.execute("SELECT message FROM logs WHERE source='设备识别' ORDER BY id")]
        self.assertEqual(messages, [
            f"摄像头 · OV2640（固件日志） · 原文 L{original}",
            f"温度 · BME280（有读数） · 原文 L{first}",
        ])
        b.log("RX", "串口", "ESP-ROM:esp32s3-20210327")
        b.log("RX", "串口", line)
        self.assertEqual(b.db.execute("SELECT COUNT(*) FROM logs WHERE source='设备识别'").fetchone()[0], 4)

    def test_generic_snapshots_keep_evidence_and_replace_old_configuration(self):
        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        b.log("RX", "串口", "I (12) boot.esp32s3: SPI Flash Size : 16MB")
        b.log("RX", "串口", "I (13) esp_psram: Found 8MB PSRAM device")
        b.log("RX", "串口", "I (14) app_init: ESP-IDF: v6.1")
        self.assertEqual(b.device_identity["sdk_version"]["value"], "v6.1")
        self.assertEqual(b.device_identity["flash_bytes"]["source"], "启动日志 · 引导配置")
        self.assertEqual(b.device_identity["psram_bytes"]["value"], "8 MiB")

        def send(**fields):
            return b.log("RX", "串口", json.dumps(dict(bb=1, type="device", **fields)))

        report = dict(board="CoreS3", chip="ESP32-S3", flash_bytes=16777216,
                      sources={"flash_bytes": "detected"},
                      peripherals=[dict(id="lcd", name="屏幕", model="ILI9342E", status="configured")])
        original = send(**report)
        send(**report)
        self.assertEqual(b.device_identity["board"]["log_id"], original)
        self.assertEqual(b.device_identity["flash_bytes"]["source"], "设备上报 · 板端探测")
        self.assertEqual(b.components.inventory["lcd"]["log_id"], original)
        self.assertNotIn("lcd", b.components.last)
        notices = b.db.execute("SELECT message FROM logs WHERE source='设备识别' AND message LIKE '板型 · CoreS3%'").fetchall()
        self.assertEqual(len(notices), 1)
        self.assertIn(f"原文 L{original}", notices[0][0])
        b.log("RX", "串口", "ESP-ROM:esp32s3-20210327")
        self.assertNotIn("board", b.device_identity)
        self.assertFalse(b.components.inventory)
        for chip in ("RP2040", "STM32F411", "nRF52840", "ATmega328P"):
            with self.subTest(chip=chip):
                b.new("通用串口设备")
                send(board="test board", chip=chip, ram_bytes=32768, psram_bytes=0)
                self.assertEqual(b.device_identity["chip"]["value"], chip)
                self.assertEqual(b.device_identity["ram_bytes"]["value"], "32 KiB")
                self.assertEqual(b.device_identity["psram_bytes"]["value"], "0 B")
                send(chip=chip)
                self.assertNotIn("board", b.device_identity)
                self.assertNotIn("ram_bytes", b.device_identity)
        send(peripherals=[])
        self.assertFalse(b.device_identity)
        self.assertEqual(b.tx, 0)

    def test_report_bounds_and_unknown_fields(self):
        for line in (
            '{"bb":true,"type":"device","chip":"RP2040"}',
            '{"bb":2,"type":"device","board":"test"}',
            '{"bb":1,"type":"device","board":"未知","flash_bytes":true}',
            '{"bb":1,"type":"device","chip":"x","padding":"' + "字" * 2000 + '"}',
        ):
            with self.subTest(line=line[:80]):
                self.assertIsNone(parse_device_report(line))
        fields, parts = parse_device_report(
            '{"bb":1,"type":"device","chip":"STM32F411","sources":{"chip":[]},'
            '"peripherals":[{"id":"ext","status":[]},{"id":"ext","model":"second"}]}'
        )
        self.assertEqual(fields["chip"], ("STM32F411", "设备上报"))
        self.assertEqual(parts["ext"]["status"], "未知")
        self.assertEqual(parts["ext"]["model"], "")
