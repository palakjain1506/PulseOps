"""Collect local machine metrics and keep a short persistent history."""
import platform
import csv
import io
from datetime import datetime, timezone
from contextlib import closing
import sqlite3
import time
from pathlib import Path

import psutil

THRESHOLDS = {"cpu": 90, "memory": 85, "disk": 90}


def collect(previous=None):
    now = time.time()
    counters = psutil.net_io_counters()
    net = (time.monotonic(), counters.bytes_recv, counters.bytes_sent)
    down = up = None
    if previous is not None and net[0] > previous[0]:
        elapsed = net[0] - previous[0]
        down = round(max(0, net[1] - previous[1]) / elapsed / 1024, 1)
        up = round(max(0, net[2] - previous[2]) / elapsed / 1024, 1)
    memory = psutil.virtual_memory()
    disk = psutil.disk_usage(Path.home().anchor or "/")
    try:
        battery = psutil.sensors_battery()
    except (AttributeError, NotImplementedError, OSError):
        battery = None
    return {
        "timestamp": now,
        "cpu": round(psutil.cpu_percent(interval=0.2), 1),
        "memory": round(memory.percent, 1),
        "disk": round(disk.percent, 1),
        "memory_total": round(memory.total / 1024**3, 1),
        "disk_free": round(disk.free / 1024**3, 1),
        "battery": round(battery.percent, 1) if battery else None,
        "charging": battery.power_plugged if battery else None,
        "download": down, "upload": up,
        "uptime": max(0, int(now - psutil.boot_time())),
    }, net


class ProcessSampler:
    """Estimate each process's share of total logical CPU capacity from time deltas."""
    def __init__(self):
        self.previous = {}
        self.last = None

    def collect(self):
        now = time.monotonic()
        elapsed = now - self.last if self.last is not None else 0
        cores = psutil.cpu_count(logical=True) or 1
        current, results = {}, []
        for process in psutil.process_iter(["pid", "name", "create_time", "cpu_times", "memory_info"], ad_value=None):
            try:
                info = process.info
                if info["create_time"] is None or info["memory_info"] is None:
                    continue
                key = (info["pid"], info["create_time"])
                times = info["cpu_times"]
                cpu = None
                if times is not None:
                    total = times.user + times.system
                    current[key] = total
                    if elapsed > 0 and key in self.previous:
                        cpu = round(min(100, max(0, (total-self.previous[key])*100/elapsed/cores)), 1)
                results.append({"pid": info["pid"], "name": info["name"] or "Unknown",
                                "cpu": cpu, "rss_mb": round(info["memory_info"].rss/1024**2, 1)})
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        self.previous, self.last = current, now
        return results


def headroom(sample):
    if not sample:
        return None
    return round(max(0, min(100, 100 - (0.4*sample["cpu"] + 0.4*sample["memory"] + 0.2*sample["disk"]))))


class Store:
    def __init__(self, path):
        self.path = path

    def connect(self):
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        return conn

    def initialize(self):
        with closing(self.connect()) as conn, conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS samples(
                    timestamp REAL PRIMARY KEY, cpu REAL, memory REAL, disk REAL,
                    memory_total REAL, disk_free REAL, battery REAL, charging INTEGER,
                    download REAL, upload REAL, uptime INTEGER
                );
                CREATE TABLE IF NOT EXISTS incidents(
                    id INTEGER PRIMARY KEY, metric TEXT NOT NULL, started REAL NOT NULL,
                    resolved REAL, peak REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS settings (
                    metric TEXT PRIMARY KEY, threshold INTEGER NOT NULL CHECK(threshold BETWEEN 1 AND 100)
                );
                CREATE TABLE IF NOT EXISTS processes (
                    pid INTEGER PRIMARY KEY, name TEXT NOT NULL, cpu REAL, rss_mb REAL NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_open_per_metric
                    ON incidents(metric) WHERE resolved IS NULL;
            """)
            conn.executemany("INSERT OR IGNORE INTO settings VALUES (?,?)", THRESHOLDS.items())

    def set_thresholds(self, values):
        if not isinstance(values, dict) or set(values) != set(THRESHOLDS):
            raise ValueError("Provide CPU, memory and disk thresholds.")
        if any(type(v) is not int or not 1 <= v <= 100 for v in values.values()):
            raise ValueError("Thresholds must be whole numbers between 1 and 100.")
        with closing(self.connect()) as conn, conn:
            conn.executemany("UPDATE settings SET threshold=? WHERE metric=?",
                             [(value, metric) for metric, value in values.items()])

    @staticmethod
    def read_thresholds(conn):
        return {row["metric"]: row["threshold"] for row in conn.execute("SELECT * FROM settings")}

    def record(self, sample, processes=None):
        with closing(self.connect()) as conn, conn:
            conn.execute("""
                INSERT INTO samples VALUES (:timestamp,:cpu,:memory,:disk,:memory_total,
                    :disk_free,:battery,:charging,:download,:upload,:uptime)
            """, sample)
            if processes is not None:
                conn.execute("DELETE FROM processes")
                conn.executemany("INSERT INTO processes VALUES (:pid,:name,:cpu,:rss_mb)", processes)
            for metric, threshold in self.read_thresholds(conn).items():
                value = sample[metric]
                existing = conn.execute(
                    "SELECT id, peak FROM incidents WHERE metric=? AND resolved IS NULL", (metric,)
                ).fetchone()
                if value >= threshold:
                    if existing:
                        conn.execute("UPDATE incidents SET peak=? WHERE id=?",
                                     (max(existing["peak"], value), existing["id"]))
                    else:
                        conn.execute("INSERT INTO incidents(metric,started,peak) VALUES(?,?,?)",
                                     (metric, sample["timestamp"], value))
                elif existing:
                    conn.execute("UPDATE incidents SET resolved=? WHERE id=?",
                                 (sample["timestamp"], existing["id"]))
            # Keep seven days of local history, not an unbounded database.
            cutoff = sample["timestamp"] - 7 * 24 * 3600
            conn.execute("DELETE FROM samples WHERE timestamp < ?", (cutoff,))
            conn.execute("DELETE FROM incidents WHERE resolved IS NOT NULL AND resolved < ?", (cutoff,))

    def snapshot(self):
        with closing(self.connect()) as conn, conn:
            rows = conn.execute("SELECT * FROM samples ORDER BY timestamp DESC LIMIT 120").fetchall()
            events = conn.execute("SELECT * FROM incidents ORDER BY started DESC LIMIT 20").fetchall()
            active = conn.execute("SELECT * FROM incidents WHERE resolved IS NULL").fetchall()
            thresholds = self.read_thresholds(conn)
            processes = conn.execute("SELECT * FROM processes").fetchall()
        return {
            "device": platform.node() or "Local computer",
            "platform": platform.system(),
            "latest": dict(rows[0]) if rows else None,
            "history": [dict(row) for row in reversed(rows)],
            "incidents": [dict(row) for row in events],
            "active": [dict(row) for row in active],
            "thresholds": thresholds,
            "processes": [dict(row) for row in processes],
            "headroom": headroom(dict(rows[0])) if rows else None,
        }

    def export_csv(self):
        with closing(self.connect()) as conn:
            rows = conn.execute("SELECT * FROM samples ORDER BY timestamp").fetchall()
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow(["timestamp_utc", "cpu_percent", "memory_percent", "disk_percent",
                         "memory_total_gib", "disk_free_gib", "battery_percent",
                         "charging", "download_kib_s", "upload_kib_s", "uptime_seconds"])
        for row in rows:
            writer.writerow([datetime.fromtimestamp(row["timestamp"], timezone.utc).isoformat(),
                             *list(row)[1:]])
        return out.getvalue()
