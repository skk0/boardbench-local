import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import serial

from boardbench.bench import Bench
from boardbench.devices.monitor import AutoUSB, decode


class MonitorTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.b = Bench(":memory:")
        self.auto = AutoUSB(self.b, asyncio.Lock())

    async def asyncTearDown(self):
        await self.b.stop()
        await self.b.disconnect()
        self.b.db.close()

    async def test_auto_usb_requires_unique_explicit_identity(self):
        first = dict(
            path="COM7", vid=0x1A86, pid=0x55D3, serial="fixture-123", label="test"
        )
        unknown = dict(first, path="COM8", serial="unknown")
        with (
            patch.object(self.b, "ports", return_value=[first]) as ports,
            patch.object(self.b, "connect") as connect,
        ):
            await self.auto.check()
            connect.assert_called_once_with("COM7", 115200, "8N1")
            connect.reset_mock()
            self.auto.remember(first["path"], 57600, "8E1")
            ports.return_value = [dict(first, path="COM9")]
            await self.auto.check()
            connect.assert_called_once_with("COM9", 57600, "8E1")
            connect.reset_mock()
            self.auto.ignored.add("COM9")
            await self.auto.check()
            connect.assert_not_called()
            ports.return_value = [first, dict(first, path="COM9")]
            await self.auto.check()
            connect.assert_not_called()
            ports.return_value = [unknown]
            self.auto.remember("COM8", 115200, "8N1")
            await self.auto.check()
            connect.assert_called_once_with("COM8", 115200, "8N1")
            self.assertEqual(len(self.auto.known()), 1)

    async def test_telemetry_stale_disconnect_and_log_index(self):
        self.b.new("正点原子 · DNESP32S3B BOX")
        self.b.ser = serial.serial_for_url("loop://", timeout=0)
        self.b.reader = asyncio.create_task(self.b.read_loop())
        self.b.ser.write(
            b'{"bb":1,"part":"imu","status":"sample","value":"ax=0.25"}\nE (84) wifi: association failed\n'
        )
        await asyncio.sleep(0.12)
        parts = {p["part"]: p for p in self.b.components.states(self.b.profile, True)}
        self.assertEqual(parts["imu"]["value"], "ax=0.25")
        self.assertEqual(parts["wifi"]["status"], "固件报错")
        self.assertEqual(parts["speaker"]["status"], "未上报")
        self.assertEqual(self.b.tx, 0)
        self.assertEqual(
            self.b.db.execute("SELECT count(*) FROM component_events").fetchone()[0], 2
        )
        self.b.components.last["imu"]["tick"] -= 12
        self.assertEqual(
            next(
                r
                for r in self.b.components.states(self.b.profile, True)
                if r["part"] == "imu"
            )["status"],
            "上报超时",
        )
        await self.b.disconnect()
        self.assertEqual(
            next(
                r
                for r in self.b.components.states(self.b.profile, False)
                if r["part"] == "imu"
            )["status"],
            "连接断开",
        )

    async def test_pico_usb_passively_receives_device_configuration(self):
        port = dict(path="loop://", vid=0x2E8A, pid=0x000A, serial="pico-one", label="Pico")
        handle = serial.serial_for_url(port["path"], do_not_open=True, timeout=0)
        with (
            patch.object(self.b, "ports", return_value=[port]),
            patch("boardbench.bench.serial.Serial", return_value=handle),
            patch("boardbench.bench.open_without_reset", side_effect=lambda device: device.open()) as open_passively,
        ):
            await self.auto.check()
        open_passively.assert_called_once_with(handle)
        self.assertIn("interface", self.b.device_identity)
        self.assertNotIn("board", self.b.device_identity)
        handle.write(b'{"bb":1,"type":"device","board":"Pico","chip":"RP2040","ram_bytes":270336}\n')
        with patch.object(handle, "write", wraps=handle.write) as transmit:
            for _ in range(25):
                if self.b.device_identity.get("board"):
                    break
                await asyncio.sleep(0.025)
            transmit.assert_not_called()
        self.assertEqual(self.b.device_identity["board"]["value"], "Pico")
        self.assertEqual(self.b.device_identity["ram_bytes"]["value"], "264 KiB")
        self.assertEqual(self.b.tx, 0)

    async def test_disk_guard_stops_without_transmitting(self):
        with tempfile.TemporaryDirectory() as folder:
            b = Bench(Path(folder) / "history.sqlite3")
            b.ser = serial.serial_for_url("loop://", timeout=0)
            with patch(
                "boardbench.bench.shutil.disk_usage", return_value=SimpleNamespace(free=1000)
            ):
                await b.read_loop()
            self.assertIsNone(b.ser)
            self.assertTrue(b.storage_hold)
            self.assertEqual(b.tx, 0)
            b.db.close()

    def test_power_sample_window_and_connection_scope(self):
        def sample():
            self.b.log("RX", "TCP", '{"bb":1,"part":"power","status":"sample","value":{"battery_v":0}}')
            return self.b.current_rx_log_id

        first = sample()
        last = sample()
        comp = self.b.components
        def power():
            return next(r for r in comp.states(self.b.profile, True) if r["part"] == "power")
        self.assertEqual((power()["first_log_id"], power()["log_id"]), (first, last))
        comp.last["power"]["tick"] -= 60
        self.assertEqual(power()["status"], "有读数")
        comp.last["power"]["tick"] -= 31
        self.assertEqual(power()["status"], "上报超时")
        self.b.new("通用串口设备")
        self.assertEqual(sample(), power()["first_log_id"])

    def test_untrusted_serial_strings_are_not_health(self):
        for val in [
            "imu OK probably",
            '{"bb":1,"status":[],"part":"imu"}',
            '{"bb":1,"status":"sample","part":"<script>"}',
        ]:
            self.assertIsNone(decode(val))


class PlainComponentTests(unittest.TestCase):
    def test_plain_rx_appears_in_state_and_links_to_original_message(self):
        from boardbench.reports.replay import annotate
        b = Bench(":memory:")
        self.addCleanup(b.db.close)
        fixtures = (
            ("This is esp32s3 chip with 2 CPU core(s), WiFi/BLE, silicon revision v0.0, 16MB external flash",
             "flash", "16 MB 外置 Flash（固件上报）"),
            ("PSRAM found, inputBufferSize: 123456 bytes", "psram", "已检测到 PSRAM，容量未上报"),
            ("WiFi Connected, Please Wait...", "wifi", "Wi-Fi 已连接（固件上报）"),
        )
        for message, part, value in fixtures:
            b.log("TX", "串口", message)
            self.assertNotIn(part, b.components.last)
            evidence = b.log("RX", "串口", message)
            row = next(r for r in b.components.states(b.profile, True) if r["part"] == part)
            self.assertEqual((row["log_id"], row["value"], row["status"]), (evidence, value, "固件日志"))
            raw = b.db.execute("SELECT message FROM logs JOIN component_events ON logs.id=component_events.log WHERE part=?", (part,)).fetchone()
            self.assertEqual(raw[0], message)
            self.assertEqual(annotate(dict(message=message, level="RX", source="串口"))["part"], part)
        self.assertEqual(set(b.components.last), {"flash", "psram", "wifi"})
        self.assertNotIn("board", b.device_identity)
        b.log("RX", "串口", "WiFi disconnected")
        self.assertIn("已断开", b.components.last["wifi"]["value"])

    def test_generic_and_sensitive_text_is_not_component_evidence(self):
        for text in ("Connected!", "inputBufferSize: 123456 bytes", "Trying: my-network",
                     "ssid:example password:example", "WiFi connected password:example",
                     "PSRAM found? no", "This is esp32s3 chip; flash read failed", "16MB external flash?"):
            with self.subTest(text=text):
                self.assertIsNone(decode(text))
