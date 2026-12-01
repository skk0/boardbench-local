"""Regressions from the December 2026 review. Each case failed before its fix."""

import asyncio
import contextlib
import json
import tempfile
import unittest
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer

from app import make_app
from boardbench.bench import Bench
from boardbench.devices import firmware as fw
from boardbench.devices import flasher
from boardbench.devices.device_identity import identify
from boardbench.reports import faultpack
from boardbench.reports.ai_analysis import scrub
from boardbench.reports.replay import annotate
from test_firmware import board, image, merged, states
from test_flasher import FakeESP, board_flash


class RecordTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.b = Bench(":memory:")
        self.addCleanup(self.b.db.close)
        faultpack.install(self.b.db)

    def test_every_esp_family_reboot_is_seen(self):
        for line, chip in (("ESP-ROM:esp32s2-rc4-20191025", "ESP32-S2"), ("ESP-ROM:esp8684-api2-20220127", "ESP32-C2"),
                           ("ESP-ROM:esp32h2-20221101", "ESP32-H2"), ("ets Jul 29 2019 12:21:46", "ESP32"),
                           ("I (12345) main: heaESP-ROM:esp32s3-20210327", "ESP32-S3")):
            with self.subTest(line=line):
                self.assertEqual(identify(line), ("ROM 启动标识", {"chip": chip}))
        self.assertIsNone(identify("ets Jan  8 2013,rst cause:2, boot mode:(3,6)"))
        self.b.log("RX", "串口", '{"bb":1,"part":"imu","status":"error","value":"no ack"}')
        self.assertIn("imu", self.b.components.last)
        self.b.log("RX", "串口", "ets Jul 29 2019 12:21:46")
        self.assertEqual(self.b.components.last, {}, "a classic ESP32 reboot clears the old part states")

    def test_colour_codes_stay_out_of_the_record(self):
        row = self.b.log("RX", "串口", "\x1b[0;31mE (5) i2c: timeout\x1b[0m", "1b 5b 30")
        message, raw = self.b.db.execute("SELECT message,raw FROM logs WHERE id=?", (row,)).fetchone()
        self.assertEqual((message, raw), ("E (5) i2c: timeout", "1b 5b 30"))

    def test_crashes_of_other_frameworks_are_errors(self):
        for text, level in (("[  1234][E][WiFi.cpp:12] begin(): failed", "ERROR"), ("[00:00:01.000,000] <err> i2c: nack", "ERROR"),
                            ("Backtrace: 0x4037a1b2:0x3fc9", "ERROR"), ("abort() was called at PC 0x42001234", "ERROR"),
                            ("Traceback (most recent call last):", "ERROR"), ("[   88][W][Wire.cpp:3] slow", "WARN"),
                            ("I (20) boot: ok", None)):
            with self.subTest(text=text):
                self.assertEqual(annotate(dict(level="RX", source="串口", message=text))["issue_level"], level)

    def test_redaction_covers_what_the_readme_promises(self):
        for text, gone in (("ML307 IMEI: 860123456789012", "860123456789012"), ("mac 7C-DF-A1-E2-B3-C4", "7C-DF"),
                           ("open wss://api.example.com/ws", "example.com"), ('AT+CWJAP="MyHome","hunter2"', "hunter2"),
                           ("wifi.connect('MyHome', 'hunter2')", "MyHome"), ("ssid: My Home WiFi", "Home WiFi"),
                           ("Authorization: Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpw")):
            with self.subTest(text=text):
                self.assertNotIn(gone, scrub(text))
        self.assertEqual(scrub("AT version:2.4.0.0 ready"), "AT version:2.4.0.0 ready")

    async def test_fault_pack_keeps_what_the_board_said(self):
        b = self.b
        b.log("RX", "串口", "E (3) motor: LED L1 blink, L298N fault")
        b.db.execute("INSERT INTO logs(run,at,level,source,message,raw) VALUES(?,?,?,?,?,'')",
                     (b.run, "2026-12-01T00:00:00.000+00:00", "RX", "串口", "\x1b[0;31mE (5) i2c: timeout\x1b[0m"))
        run = faultpack.read_pack(b, await faultpack.excerpt(b, b.run))
        messages = [r[0] for r in b.db.execute("SELECT message FROM logs WHERE run=? AND level='RX'", (run,))]
        self.assertIn("E (3) motor: LED L1 blink, L298N fault", messages)
        self.assertIn("E (5) i2c: timeout", messages)


class ApiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.client = TestClient(TestServer(make_app(Path(self.temp.name), monitor_usb=False)))
        await self.client.start_server()
        self.token = (await (await self.client.get("/api/setup")).json())["token"]

    async def asyncTearDown(self):
        await self.client.close()
        self.temp.cleanup()

    async def state(self, query=""):
        return await (await self.client.get("/api/state" + query)).json()

    async def post(self, op, **data):
        run = (await self.state())["run"]
        return await self.client.post("/api/" + op, json={"run": run, **data}, headers={"X-BoardBench": self.token})

    async def test_state_returns_only_lines_after_the_given_one(self):
        for text in ("one", "two", "three"):
            self.assertEqual((await self.post("note", text=text)).status, 200)
        logs = (await self.state())["logs"]
        newer = (await self.state("?after=" + str(logs[-2]["id"])))["logs"]
        self.assertEqual([r["message"] for r in newer], ["three"])
        self.assertEqual((await self.state("?after=" + str(logs[-1]["id"])))["logs"], [])

    async def test_second_network_board_gets_its_own_record(self):
        async def quiet(reader, writer):
            await reader.read()
            writer.close()

        servers = [await asyncio.start_server(quiet, "127.0.0.1", 0) for _ in range(2)]
        try:
            ports = [s.sockets[0].getsockname()[1] for s in servers]
            runs = []
            for port in ports:
                response = await self.post("network", transport="TCP", host="127.0.0.1", port=port)
                self.assertEqual(response.status, 200, await response.text())
                runs.append((await self.state())["run"])
                self.assertEqual((await self.post("disconnect")).status, 200)
            self.assertNotEqual(runs[0], runs[1])
        finally:
            for server in servers:
                server.close()


class FlashSafetyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.b = Bench(Path(self.temp.name) / "history.sqlite3")
        self.flash = board_flash()
        self.esp = FakeESP(self.flash)

        @contextlib.contextmanager
        def session(port, emit):
            yield self.esp

        self.f = flasher.Flasher(self.b, session=session, watch=lambda port, seconds, emit: dict(
            lines=["I (311) app_init: App version:      " + self.booting], drops=0))

    async def asyncTearDown(self):
        self.b.db.close()
        self.temp.cleanup()

    async def flash_version(self, version):
        self.booting = version
        self.f.open(name="m.bin", data=merged(app=image(version=version)))
        await self.f.inspect("/dev/fake")
        await self.f.flash("/dev/fake")
        return self.f.done_backup["id"]

    async def test_restore_goes_newest_first(self):
        original = bytes(self.flash)
        first = await self.flash_version("2.0.0")
        second = await self.flash_version("3.0.0")
        after_second = bytes(self.flash)
        with self.assertRaisesRegex(ValueError, "从新到旧"):
            await self.f.restore("/dev/fake", first)
        self.assertEqual(bytes(self.flash), after_second, "a refused restore writes nothing")
        self.booting = "2.0.0"
        await self.f.restore("/dev/fake", second)
        self.assertEqual(self.f.result["state"], "ok", self.f.result)
        self.booting = "1.0.0"
        await self.f.restore("/dev/fake", first)
        self.assertEqual(self.f.result["state"], "ok", self.f.result)
        self.assertEqual(bytes(self.flash), original)

    async def test_board_name_from_another_record_is_not_used(self):
        self.b.bind("/dev/fake")
        self.b.log("RX", "串口", "I (5120) Board: UUID=12345678-1234-1234-1234-123456789abc SKU=other-board")
        self.b.new("通用串口设备")  # a different board is plugged into the same socket later
        self.b.bind("/dev/fake")
        self.assertIsNone(self.f.reported_board("/dev/fake"))

    def test_bootloader_at_another_family_offset_is_blocked(self):
        data = bytearray(merged())
        boot = image(app=False)
        data[:len(boot)] = b"\xff" * len(boot)
        data[0x1000:0x1000 + len(boot)] = boot
        plan = fw.assess(fw.from_bin("m.bin", bytes(data)), board())
        self.assertEqual(states(plan)["image"], "block")
        self.assertIn("引导程序", fw.blocked(plan)[0]["detail"])


if __name__ == "__main__":
    unittest.main()
