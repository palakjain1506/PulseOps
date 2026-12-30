import logging
import threading
from pathlib import Path

from flask import Flask, jsonify, render_template, request, Response

from monitor import Store, collect, ProcessSampler

ROOT = Path(__file__).resolve().parent
INTERVAL = 5


def create_app(store):
    app = Flask(__name__)

    @app.get("/")
    def dashboard():
        return render_template("index.html")

    @app.get("/api/health")
    def health():
        return jsonify(store.snapshot())

    @app.post("/api/settings")
    def settings():
        try:
            store.set_thresholds(request.get_json(silent=True))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        return jsonify(thresholds=store.snapshot()["thresholds"])

    @app.get("/api/report.csv")
    def report():
        return Response(store.export_csv(), mimetype="text/csv",
                        headers={"Content-Disposition": "attachment; filename=pulseops-report.csv"})

    return app


def run_monitor(store, stop):
    previous = None
    sampler = ProcessSampler()
    while not stop.is_set():
        try:
            sample, previous = collect(previous)
            store.record(sample, sampler.collect())
        except Exception:
            logging.exception("Metric collection failed")
        stop.wait(INTERVAL)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    store = Store(ROOT / "pulseops.db")
    store.initialize()
    stop = threading.Event()
    thread = threading.Thread(target=run_monitor, args=(store, stop), daemon=True)
    thread.start()
    try:
        create_app(store).run(host="127.0.0.1", port=8000, debug=False, use_reloader=False)
    finally:
        stop.set()
        thread.join(timeout=6)
