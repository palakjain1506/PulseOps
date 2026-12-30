# PulseOps

![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?style=for-the-badge&logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-Backend-343434?style=for-the-badge&logo=flask&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-Database-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES6%2B-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)
![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-663399?style=for-the-badge&logo=css&logoColor=white)
![psutil](https://img.shields.io/badge/psutil-System%20Metrics-36A58B?style=for-the-badge)
![Tests](https://img.shields.io/badge/Backend%20Tests-8-2EAE79?style=for-the-badge)

**Real-time system health and performance monitoring platform.**

PulseOps monitors the computer it runs on, turns resource measurements into an interactive dashboard, records threshold incidents, and helps users identify demanding processes. It runs locally without Docker, WSL, a separate database server, or paid APIs.

Developed by **Palak Jain**.

## Features

- Live CPU, memory, disk, battery charge, network throughput and uptime readings.
- Background sampling approximately every 5 seconds with SQLite persistence.
- Interactive CPU, RAM and disk charts with 1-, 5- and 10-minute views and sample inspection.
- Process explorer with search, sorting and configurable result limits.
- Configurable alert thresholds, incident detection, peak tracking and recovery history.
- Resource headroom indicator and rule-based recommendations.
- Downloadable CSV performance reports, with a local seven-day retention policy.
- Responsive light/dark dashboard and pause/resume controls; background sampling continues while the view is paused.

## Technology stack

| Layer | Technology |
|---|---|
| Backend | Python, Flask |
| Metrics | psutil |
| Storage | SQLite |
| Frontend | HTML, CSS, JavaScript, Canvas |
| Tests | Python unittest, Flask test client |

## Architecture

```mermaid
flowchart LR
    A[Local operating system] --> B[psutil metric collector]
    B --> C[Background sampling thread]
    C --> D[(SQLite)]
    D --> E[Flask JSON API]
    E --> F[Interactive dashboard]
    F -->|Alert settings| E
    E -->|Settings| D
    D --> G[CSV export]
```

The background collector runs independently of the browser. Each sample is stored with its timestamp; configurable thresholds produce incident records that are resolved when a subsequent reading falls below the threshold.

## Getting started

Prerequisites: Python 3.12+ (Python 3.13 also tested for the original Windows version) and Git.

```bash
git clone https://github.com/palakjain1506/PulseOps.git
cd PulseOps
python -m pip install -r requirements.txt
python app.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Stop the application with Ctrl+C.

If port 8000 is in use, stop the existing service or change the port in `app.py` and the browser URL. SQLite creates its database automatically; no separate server is needed.

## API

| Method | Endpoint | Description |
|---|---|---|
| GET | `/` | Dashboard |
| GET | `/api/health` | Latest metrics, recent history, processes and incidents |
| POST | `/api/settings` | Update CPU, memory and disk alert thresholds |
| GET | `/api/report.csv` | Export retained samples as a CSV |

Example threshold request:

```json
{"cpu": 90, "memory": 85, "disk": 90}
```

Thresholds are whole numbers from 1 through 100. Changes are evaluated at the next successful sample.

## Project structure

```text
PulseOps/
├── app.py                 # Flask API and background sampling
├── monitor.py             # Metric collection, process sampling, SQLite
├── requirements.txt
├── templates/
│   └── index.html         # Dashboard structure
├── static/
│   ├── style.css
│   └── dashboard.js        # Live data and interactions
└── tests/
    └── test_monitor.py     # Automated backend tests
```

## Testing

```bash
python -m unittest discover -s tests -v
```

The eight backend tests cover real metric collection, process sampling, incident lifecycle, alert settings and validation, CSV export, API responses, the headroom calculation, and preservation of existing samples during upgrades. Interactive frontend controls were also exercised using a DOM test with a sample API response. The original version was verified on Windows; full visual verification of v0.3 is pending. macOS and Linux are expected to work where metrics are available, but desktop compatibility has not been fully tested across platforms.

## Privacy and limitations

- PulseOps monitors its own host; remote computers and mobile devices are not supported yet.
- Resource headroom is a transparent heuristic: 100 minus the weighted utilization of CPU (40%), RAM (40%) and disk (20%). It is not a validated hardware condition score.
- Battery readings are charge level and connection state, not battery degradation. Network readings are aggregate interface throughput, not an internet speed test.
- Process access depends on OS permissions. CPU share is normalized across logical cores; resident memory may include shared pages.
- The local SQLite database and exported reports contain private system readings and are excluded from version control. Keep the app bound to localhost because it has no authentication. Flask's built-in server is intended for development.

## Roadmap

- Website/API availability and response-time monitoring.
- Longer-range historical charts and incident investigation.
- Optional opt-in agents for remote devices.

---

Designed and developed by **Palak Jain**.
