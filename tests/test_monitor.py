import tempfile
import time
import unittest
import csv
import io
import sqlite3
from pathlib import Path
from app import create_app
from monitor import Store, collect, ProcessSampler, headroom


class Tests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.store = Store(Path(self.folder.name) / "test.db")
        self.store.initialize()

    def sample(self, t, cpu):
        return dict(timestamp=t, cpu=cpu, memory=41, disk=20, memory_total=8, disk_free=40,
                    battery=None, charging=None, download=1, upload=2, uptime=12345)

    def test_real_collection(self):
        sample, previous = collect()
        self.assertTrue(0 <= sample["cpu"] <= 100)
        self.assertTrue(0 <= sample["memory"] <= 100)
        self.assertTrue(0 <= sample["disk"] <= 100)
        self.store.record(sample)
        self.assertEqual(len(self.store.snapshot()["history"]), 1)
        second, _ = collect(previous)
        self.assertGreaterEqual(second["download"], 0)

    def test_incident_lifecycle(self):
        t = time.time()
        self.store.record(self.sample(t, 95))
        self.store.record(self.sample(t+1, 98))
        data = self.store.snapshot()
        self.assertEqual(len(data["incidents"]), 1)
        self.assertEqual(data["active"][0]["peak"], 98)
        self.store.record(self.sample(t+2, 30))
        self.assertEqual(self.store.snapshot()["active"], [])
        self.assertEqual(self.store.snapshot()["incidents"][0]["resolved"], t+2)

    def test_process_sampler(self):
        sampler = ProcessSampler()
        first = sampler.collect()
        self.assertTrue(first)
        time.sleep(0.1)
        second = sampler.collect()
        self.assertTrue(any(p["cpu"] is not None for p in second))
        self.assertTrue(all(p["rss_mb"] >= 0 for p in second))
        self.store.record(self.sample(time.time(), 22), second)
        self.assertEqual(len(self.store.snapshot()["processes"]), len(second))

    def test_threshold_settings_persist_and_apply(self):
        with create_app(self.store).test_client() as client:
            self.assertEqual(client.post("/api/settings", json={"cpu": 40, "memory": 95, "disk": 95}).status_code, 200)
            self.assertEqual(client.post("/api/settings", json={"cpu": 0, "memory": 95, "disk": 95}).status_code, 400)
            self.assertEqual(client.post("/api/settings", json={"cpu": True, "memory": 95, "disk": 95}).status_code, 400)
            self.store.record(self.sample(time.time(), 45))
            self.assertEqual(self.store.snapshot()["active"][0]["metric"], "cpu")
            self.store.initialize()
            self.assertEqual(self.store.snapshot()["thresholds"]["cpu"], 40)

    def test_headroom(self):
        self.assertEqual(headroom({"cpu": 50, "memory": 50, "disk": 50}), 50)
        self.assertEqual(headroom({"cpu": 0, "memory": 0, "disk": 0}), 100)
        self.assertEqual(headroom({"cpu": 100, "memory": 100, "disk": 100}), 0)

    def test_csv_export(self):
        self.store.record(self.sample(time.time(), 22))
        with create_app(self.store).test_client() as client:
            response = client.get("/api/report.csv")
            self.assertEqual(response.status_code, 200)
            self.assertIn("attachment", response.headers["Content-Disposition"])
            rows = list(csv.DictReader(io.StringIO(response.get_data(as_text=True))))
            self.assertEqual(len(rows), 1)
            self.assertEqual(float(rows[0]["cpu_percent"]), 22)

    def test_upgrade_preserves_existing_samples(self):
        self.store.record(self.sample(time.time(), 22))
        with sqlite3.connect(self.store.path) as conn:
            conn.execute("DROP TABLE settings")
            conn.execute("DROP TABLE processes")
        self.store.initialize()
        self.assertEqual(self.store.snapshot()["latest"]["cpu"], 22)
        self.assertEqual(self.store.snapshot()["thresholds"]["memory"], 85)
        self.assertEqual(self.store.snapshot()["processes"], [])

    def test_dashboard_and_api(self):
        self.store.record(self.sample(time.time(), 22))
        with create_app(self.store).test_client() as client:
            self.assertEqual(client.get("/").status_code, 200)
            response = client.get("/api/health")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["latest"]["cpu"], 22)


if __name__ == "__main__":
    unittest.main()
