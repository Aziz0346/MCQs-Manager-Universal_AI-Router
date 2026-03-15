# Vultr GPU Backend Setup Guide

This document provides the complete backend setup for deploying the MCQsMind Cloud Processing Engine on a Vultr GPU instance.

## Prerequisites

- Vultr GPU instance (Ubuntu 22.04)
- 10–16GB VRAM GPU (A100, A40, or RTX A4000)
- SSH key access configured

## 1. Server Setup

```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install essential packages
sudo apt install -y python3-pip python3-venv redis-server tesseract-ocr \
  tesseract-ocr-eng libtesseract-dev poppler-utils

# Install Ollama
curl -fsSL https://ollama.ai/install.sh | sh

# Pull models (choose based on VRAM)
# Lightweight (8-10GB VRAM):
ollama pull llama3:8b-instruct-q4_K_M
ollama pull llava:7b-v1.6-mistral-q4_K_M
ollama pull mistral:7b

# Heavy (48GB+ VRAM — A100/A40):
# ollama pull llama3:70b
# ollama pull qwen2.5:72b
```

### Task-to-Model Routing

| Task Type | Recommended Model | VRAM Required |
|-----------|------------------|---------------|
| `pdf_extract` | qwen2.5:72b (heavy) / llama3:8b (light) | 48GB / 8GB |
| `image_extract` | llava:7b-v1.6-mistral | 8GB |
| `paraphrase` | mistral:7b | 6GB |
| `generate_explanation` | llama3:70b (heavy) / llama3:8b (light) | 48GB / 8GB |
| `mcq_generate` | llama3:70b (heavy) / llama3:8b (light) | 48GB / 8GB |
| `bulk_transform` | mistral:7b | 6GB |

## 2. Firewall Configuration

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp    # SSH
sudo ufw allow 8000/tcp  # FastAPI
sudo ufw enable

# Block direct Ollama access from outside
sudo ufw deny 11434/tcp
```

## 3. Application Setup

```bash
mkdir -p /opt/mcqsmind-gpu/{uploads,results}
cd /opt/mcqsmind-gpu
python3 -m venv venv
source venv/bin/activate
pip install fastapi uvicorn redis aiofiles python-multipart \
  pytesseract Pillow pdf2image httpx pydantic sqlite-utils
```

## 4. Project Structure

```
/opt/mcqsmind-gpu/
├── app/
│   ├── main.py          # FastAPI server
│   ├── worker.py         # Background worker
│   ├── models.py         # Job models
│   ├── database.py       # SQLite connection
│   ├── queue.py           # Redis logic
│   ├── llm_service.py    # Ollama interface
│   ├── ocr_service.py    # Tesseract wrapper
│   └── utils.py
├── uploads/
├── results/
└── venv/
```

## 5. Backend Code

### `app/models.py`

```python
from pydantic import BaseModel
from enum import Enum
from datetime import datetime
from typing import Optional

class JobType(str, Enum):
    pdf_extract = "pdf_extract"
    image_extract = "image_extract"
    bulk_transform = "bulk_transform"
    paraphrase = "paraphrase"
    generate_explanation = "generate_explanation"
    mcq_generate = "mcq_generate"

class JobStatus(str, Enum):
    queued = "queued"
    processing = "processing"
    completed = "completed"
    failed = "failed"

class Job(BaseModel):
    job_id: str
    type: JobType
    status: JobStatus = JobStatus.queued
    progress: int = 0
    input_path: str = ""
    output_path: str = ""
    created_at: datetime = datetime.utcnow()
    updated_at: datetime = datetime.utcnow()
    error: Optional[str] = None

class JobSubmitResponse(BaseModel):
    job_id: str
    status: str

class JobStatusResponse(BaseModel):
    job_id: str
    status: str
    progress: int
    error: Optional[str] = None
```

### `app/database.py`

```python
import sqlite3
import json
from datetime import datetime
from pathlib import Path

DB_PATH = Path("/opt/mcqsmind-gpu/jobs.db")

def init_db():
    conn = sqlite3.connect(str(DB_PATH))
    conn.execute("""
        CREATE TABLE IF NOT EXISTS jobs (
            job_id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            status TEXT DEFAULT 'queued',
            progress INTEGER DEFAULT 0,
            input_path TEXT,
            output_path TEXT,
            created_at TEXT,
            updated_at TEXT,
            error TEXT
        )
    """)
    conn.commit()
    conn.close()

def create_job(job_id: str, job_type: str, input_path: str):
    conn = sqlite3.connect(str(DB_PATH))
    now = datetime.utcnow().isoformat()
    conn.execute(
        "INSERT INTO jobs VALUES (?, ?, 'queued', 0, ?, '', ?, ?, NULL)",
        (job_id, job_type, input_path, now, now)
    )
    conn.commit()
    conn.close()

def get_job(job_id: str):
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
    conn.close()
    return dict(row) if row else None

def update_job(job_id: str, **kwargs):
    conn = sqlite3.connect(str(DB_PATH))
    kwargs['updated_at'] = datetime.utcnow().isoformat()
    sets = ", ".join(f"{k} = ?" for k in kwargs)
    vals = list(kwargs.values()) + [job_id]
    conn.execute(f"UPDATE jobs SET {sets} WHERE job_id = ?", vals)
    conn.commit()
    conn.close()

init_db()
```

### `app/queue.py`

```python
import redis
import json

r = redis.Redis(host='localhost', port=6379, db=0)
QUEUE_NAME = "mcqsmind:jobs"

def enqueue_job(job_id: str, job_type: str, input_path: str):
    r.rpush(QUEUE_NAME, json.dumps({
        "job_id": job_id,
        "type": job_type,
        "input_path": input_path,
    }))

def dequeue_job():
    data = r.lpop(QUEUE_NAME)
    if data:
        return json.loads(data)
    return None
```

### `app/llm_service.py`

```python
import httpx
import json

OLLAMA_URL = "http://localhost:11434"

async def generate_text(prompt: str, model: str = "llama3:8b-instruct-q4_K_M") -> str:
    async with httpx.AsyncClient(timeout=120) as client:
        response = await client.post(f"{OLLAMA_URL}/api/generate", json={
            "model": model,
            "prompt": prompt,
            "stream": False,
            "format": "json",
        })
        response.raise_for_status()
        return response.json()["response"]

async def analyze_image(image_path: str, prompt: str) -> str:
    import base64
    with open(image_path, "rb") as f:
        image_b64 = base64.b64encode(f.read()).decode()

    async with httpx.AsyncClient(timeout=120) as client:
        response = await client.post(f"{OLLAMA_URL}/api/generate", json={
            "model": "llava:7b-v1.6-mistral-q4_K_M",
            "prompt": prompt,
            "images": [image_b64],
            "stream": False,
        })
        response.raise_for_status()
        return response.json()["response"]
```

### `app/ocr_service.py`

```python
import pytesseract
from PIL import Image
from pdf2image import convert_from_path

def ocr_image(image_path: str) -> str:
    img = Image.open(image_path)
    return pytesseract.image_to_string(img)

def pdf_to_images(pdf_path: str) -> list:
    return convert_from_path(pdf_path, dpi=200)

def ocr_pdf(pdf_path: str) -> list[str]:
    images = pdf_to_images(pdf_path)
    texts = []
    for img in images:
        text = pytesseract.image_to_string(img)
        texts.append(text)
    return texts
```

### `app/main.py`

```python
import os
import uuid
from pathlib import Path
from fastapi import FastAPI, UploadFile, File, Form, Header, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from .models import JobSubmitResponse, JobStatusResponse
from .database import create_job, get_job
from .queue import enqueue_job

API_KEY = os.environ.get("MCQSMIND_API_KEY", "your-secret-key-here")
UPLOAD_DIR = Path("/opt/mcqsmind-gpu/uploads")
RESULT_DIR = Path("/opt/mcqsmind-gpu/results")

app = FastAPI(title="MCQsMind GPU Processor")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

def verify_key(x_api_key: str = Header(...)):
    if x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API key")

@app.get("/health")
async def health():
    return {"status": "ok"}

@app.post("/jobs", response_model=JobSubmitResponse)
async def submit_job(
    file: UploadFile = File(None),
    task_type: str = Form(None),
    x_api_key: str = Header(...),
):
    verify_key(x_api_key)
    job_id = str(uuid.uuid4())

    # Check if this is a JSON body (text submission) or form-data (file upload)
    # FastAPI handles both; if file is None, try JSON body
    if file and file.filename:
        ext = file.filename.split(".")[-1] if file.filename else "bin"
        file_path = UPLOAD_DIR / f"{job_id}.{ext}"
        with open(file_path, "wb") as f:
            content = await file.read()
            f.write(content)
        resolved_task = task_type or "pdf_extract"
        create_job(job_id, resolved_task, str(file_path))
        enqueue_job(job_id, resolved_task, str(file_path))
    else:
        # Text/JSON payload submission
        resolved_task = task_type or "mcq_generate"
        # Payload is stored as input_path (repurposed for text jobs)
        create_job(job_id, resolved_task, "__text__")
        enqueue_job(job_id, resolved_task, "__text__")

    return JobSubmitResponse(job_id=job_id, status="queued")

# Also support pure JSON body submissions:
from pydantic import BaseModel as PydanticBase
from typing import Optional as Opt

class TextJobRequest(PydanticBase):
    task_type: str = "mcq_generate"
    payload: str = ""

@app.post("/jobs/text", response_model=JobSubmitResponse)
async def submit_text_job(body: TextJobRequest, x_api_key: str = Header(...)):
    verify_key(x_api_key)
    job_id = str(uuid.uuid4())
    # Save payload as a text file
    text_path = UPLOAD_DIR / f"{job_id}.txt"
    with open(text_path, "w") as f:
        f.write(body.payload)
    create_job(job_id, body.task_type, str(text_path))
    enqueue_job(job_id, body.task_type, str(text_path))
    return JobSubmitResponse(job_id=job_id, status="queued")

@app.get("/jobs/{job_id}", response_model=JobStatusResponse)
async def job_status(job_id: str, x_api_key: str = Header(...)):
    verify_key(x_api_key)
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return JobStatusResponse(
        job_id=job["job_id"],
        status=job["status"],
        progress=job["progress"],
        error=job["error"],
    )

@app.get("/jobs/{job_id}/result")
async def job_result(job_id: str, x_api_key: str = Header(...)):
    verify_key(x_api_key)
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job["status"] != "completed":
        raise HTTPException(status_code=400, detail="Job not completed")

    result_path = Path(job["output_path"])
    if not result_path.exists():
        raise HTTPException(status_code=404, detail="Result file not found")

    import json
    with open(result_path) as f:
        data = json.load(f)
    return JSONResponse(content=data)

@app.post("/jobs/{job_id}/retry", response_model=JobSubmitResponse)
async def retry_job(job_id: str, x_api_key: str = Header(...)):
    verify_key(x_api_key)
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    from .database import update_job
    update_job(job_id, status="queued", progress=0, error=None)
    enqueue_job(job_id, job["type"], job["input_path"])
    return JobSubmitResponse(job_id=job_id, status="queued")
```

### `app/worker.py`

```python
import asyncio
import json
import time
import os
from pathlib import Path
from .database import update_job, get_job
from .queue import dequeue_job
from .llm_service import generate_text, analyze_image
from .ocr_service import ocr_pdf, ocr_image

RESULT_DIR = Path("/opt/mcqsmind-gpu/results")
MAX_PAGES = int(os.environ.get("MAX_PAGES_PER_JOB", "50"))

MCQ_PROMPT = """Extract multiple-choice questions from the following text.
Return ONLY a valid JSON object with a "questions" key containing an array.
Each question object must have: question, option_a, option_b, option_c, option_d, correct_option, explanation.

Text:
{text}"""

async def process_job(job_data: dict):
    job_id = job_data["job_id"]
    job_type = job_data["type"]
    input_path = job_data["input_path"]

    update_job(job_id, status="processing", progress=5)

    try:
        if job_type == "image_extract":
            update_job(job_id, progress=20)
            raw_text = await analyze_image(
                input_path,
                "Extract ALL text from this image. Include every question, option, and answer visible."
            )
            update_job(job_id, progress=50)
            result_text = await generate_text(MCQ_PROMPT.format(text=raw_text))
            update_job(job_id, progress=80)

        elif job_type == "pdf_extract":
            update_job(job_id, progress=10)
            pages = ocr_pdf(input_path)[:MAX_PAGES]
            all_questions = []

            for i, page_text in enumerate(pages):
                progress = 10 + int((i / len(pages)) * 70)
                update_job(job_id, progress=progress)

                if len(page_text.strip()) < 50:
                    continue

                result_text = await generate_text(MCQ_PROMPT.format(text=page_text))
                try:
                    parsed = json.loads(result_text)
                    if "questions" in parsed:
                        all_questions.extend(parsed["questions"])
                    elif isinstance(parsed, list):
                        all_questions.extend(parsed)
                except json.JSONDecodeError:
                    continue

            result_text = json.dumps({"questions": all_questions})
            update_job(job_id, progress=85)

        else:
            raise ValueError(f"Unknown job type: {job_type}")

        # ── New text-based task types ──
        elif job_type == "paraphrase":
            with open(input_path) as f:
                text = f.read()
            prompt = f"Paraphrase the following text while preserving meaning:\n\n{text}"
            result_text = await generate_text(prompt, model="mistral:7b")
            result_data = {"text": result_text, "task_type": "paraphrase"}
            update_job(job_id, progress=85)

        elif job_type == "generate_explanation":
            with open(input_path) as f:
                text = f.read()
            prompt = f"Generate a clear, detailed explanation for the following:\n\n{text}"
            result_text = await generate_text(prompt)
            result_data = {"text": result_text, "task_type": "generate_explanation"}
            update_job(job_id, progress=85)

        elif job_type == "mcq_generate":
            with open(input_path) as f:
                text = f.read()
            result_text = await generate_text(MCQ_PROMPT.format(text=text))
            update_job(job_id, progress=85)

        # Parse and save result
        try:
            result_data = json.loads(result_text)
        except json.JSONDecodeError:
            result_data = {"questions": [], "raw": result_text}

        if "questions" not in result_data:
            if isinstance(result_data, list):
                result_data = {"questions": result_data}
            else:
                result_data = {"questions": []}

        output_path = RESULT_DIR / f"{job_id}.json"
        with open(output_path, "w") as f:
            json.dump(result_data, f, indent=2)

        update_job(job_id, status="completed", progress=100, output_path=str(output_path))

        # Cleanup input file
        try:
            os.remove(input_path)
        except OSError:
            pass

    except Exception as e:
        update_job(job_id, status="failed", error=str(e)[:500])

async def worker_loop():
    print("Worker started. Polling for jobs...")
    while True:
        job_data = dequeue_job()
        if job_data:
            print(f"Processing job: {job_data['job_id']}")
            await process_job(job_data)
        else:
            await asyncio.sleep(2)

if __name__ == "__main__":
    asyncio.run(worker_loop())
```

## 6. Systemd Services

### `/etc/systemd/system/mcqsmind-api.service`

```ini
[Unit]
Description=MCQsMind GPU API
After=network.target redis.service

[Service]
User=root
WorkingDirectory=/opt/mcqsmind-gpu
Environment=MCQSMIND_API_KEY=your-secret-key-here
ExecStart=/opt/mcqsmind-gpu/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
Restart=always

[Install]
WantedBy=multi-user.target
```

### `/etc/systemd/system/mcqsmind-worker.service`

```ini
[Unit]
Description=MCQsMind GPU Worker
After=network.target redis.service ollama.service

[Service]
User=root
WorkingDirectory=/opt/mcqsmind-gpu
ExecStart=/opt/mcqsmind-gpu/venv/bin/python -m app.worker
Restart=always

[Install]
WantedBy=multi-user.target
```

### Enable services

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now redis mcqsmind-api mcqsmind-worker
```

## 7. Security Hardening

```bash
# Disable root password login
sudo sed -i 's/PermitRootLogin yes/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
sudo systemctl restart sshd

# Set API key as environment variable
echo 'MCQSMIND_API_KEY=your-generated-secret-key' >> /etc/environment
```

## 8. Maintenance

```bash
# Clear results older than 7 days
find /opt/mcqsmind-gpu/results -name "*.json" -mtime +7 -delete

# Add to crontab
crontab -e
# 0 3 * * * find /opt/mcqsmind-gpu/results -name "*.json" -mtime +7 -delete
```

## 9. Auto-Shutdown Automation (3-Layer Protection)

### Layer 1: `app/auto_shutdown.py` — In-App Idle Monitor

```python
import asyncio
import os
import time
import logging
from datetime import datetime

logger = logging.getLogger("auto_shutdown")

IDLE_TIMEOUT_MINUTES = int(os.environ.get("IDLE_TIMEOUT_MINUTES", "20"))
MAX_RUNTIME_HOURS = int(os.environ.get("MAX_RUNTIME_HOURS", "6"))
HOURLY_COST = float(os.environ.get("HOURLY_COST", "0.41"))
CREDIT_BUDGET = float(os.environ.get("CREDIT_BUDGET", "200"))

BOOT_TIME = time.time()
last_job_completed_at = time.time()


def mark_job_completed():
    global last_job_completed_at
    last_job_completed_at = time.time()


def get_uptime_minutes():
    return (time.time() - BOOT_TIME) / 60


def get_estimated_cost():
    return (get_uptime_minutes() / 60) * HOURLY_COST


async def idle_monitor_loop():
    """Background task: checks every 5 minutes for idle/max-runtime/budget."""
    from .database import get_active_job_count
    from .queue import get_queue_size
    from .vultr_client import halt_instance

    while True:
        await asyncio.sleep(300)  # Check every 5 minutes

        active_jobs = get_active_job_count()
        queue_size = get_queue_size()
        idle_minutes = (time.time() - last_job_completed_at) / 60
        uptime_hours = get_uptime_minutes() / 60
        estimated_cost = get_estimated_cost()

        logger.info(
            f"Idle check: active={active_jobs}, queue={queue_size}, "
            f"idle={idle_minutes:.0f}m, uptime={uptime_hours:.1f}h, cost=${estimated_cost:.2f}"
        )

        should_shutdown = False
        reason = ""

        # Check 1: Idle timeout
        if active_jobs == 0 and queue_size == 0 and idle_minutes > IDLE_TIMEOUT_MINUTES:
            should_shutdown = True
            reason = f"Idle for {idle_minutes:.0f} minutes (threshold: {IDLE_TIMEOUT_MINUTES}m)"

        # Check 2: Max runtime exceeded
        if uptime_hours > MAX_RUNTIME_HOURS:
            if active_jobs == 0:
                should_shutdown = True
                reason = f"Max runtime exceeded: {uptime_hours:.1f}h (limit: {MAX_RUNTIME_HOURS}h)"
            else:
                logger.warning(f"Max runtime exceeded but job active. Will shutdown after completion.")

        # Check 3: Credit budget exceeded
        if estimated_cost > CREDIT_BUDGET * 0.9:
            should_shutdown = True
            reason = f"Cost guard: ${estimated_cost:.2f} approaching budget ${CREDIT_BUDGET}"

        if should_shutdown:
            logger.warning(f"AUTO-SHUTDOWN triggered: {reason}")
            try:
                halt_instance()
            except Exception as e:
                logger.error(f"Failed to halt instance: {e}")
                # Fallback: system shutdown
                os.system("sudo shutdown -h now")
```

### Layer 2: `app/vultr_client.py` — Vultr API Client

```python
import os
import requests
import logging

logger = logging.getLogger("vultr_client")

VULTR_API_KEY = os.environ.get("VULTR_API_KEY", "")
VULTR_INSTANCE_ID = os.environ.get("VULTR_INSTANCE_ID", "")
VULTR_API_BASE = "https://api.vultr.com/v2"


def _headers():
    return {
        "Authorization": f"Bearer {VULTR_API_KEY}",
        "Content-Type": "application/json",
    }


def halt_instance():
    """Halt (power off) the instance. Billing stops."""
    if not VULTR_API_KEY or not VULTR_INSTANCE_ID:
        logger.error("VULTR_API_KEY or VULTR_INSTANCE_ID not set")
        return
    url = f"{VULTR_API_BASE}/instances/{VULTR_INSTANCE_ID}/halt"
    resp = requests.post(url, headers=_headers())
    resp.raise_for_status()
    logger.info(f"Instance {VULTR_INSTANCE_ID} halted successfully")


def start_instance():
    """Start (power on) the instance."""
    url = f"{VULTR_API_BASE}/instances/{VULTR_INSTANCE_ID}/start"
    resp = requests.post(url, headers=_headers())
    resp.raise_for_status()
    logger.info(f"Instance {VULTR_INSTANCE_ID} started")


def get_instance_info():
    """Get current instance status."""
    url = f"{VULTR_API_BASE}/instances/{VULTR_INSTANCE_ID}"
    resp = requests.get(url, headers=_headers())
    resp.raise_for_status()
    return resp.json()["instance"]
```

### Layer 3: Cron Failsafe — `shutdown_check.sh`

```bash
#!/bin/bash
# /opt/mcqsmind-gpu/shutdown_check.sh
# Runs via crontab every 2 hours as redundancy

QUEUE_SIZE=$(redis-cli LLEN mcqsmind:jobs 2>/dev/null || echo "0")
ACTIVE=$(curl -s http://localhost:8000/server/status 2>/dev/null | python3 -c "import sys,json; print(json.load(sys.stdin).get('active_jobs',0))" 2>/dev/null || echo "0")

if [ "$QUEUE_SIZE" = "0" ] && [ "$ACTIVE" = "0" ]; then
    echo "$(date): No jobs. Initiating shutdown." >> /var/log/mcqsmind-shutdown.log
    # Use Vultr API to halt (stops billing)
    curl -s -X POST "https://api.vultr.com/v2/instances/${VULTR_INSTANCE_ID}/halt" \
        -H "Authorization: Bearer ${VULTR_API_KEY}" \
        -H "Content-Type: application/json"
fi
```

Add to crontab:
```bash
chmod +x /opt/mcqsmind-gpu/shutdown_check.sh
crontab -e
# Add this line:
# 0 */2 * * * /opt/mcqsmind-gpu/shutdown_check.sh
```

### `app/main.py` Updates — Add Server Status Endpoint

Add these endpoints and the background task to your existing `main.py`:

```python
# Add to imports at top of main.py:
from .auto_shutdown import (
    idle_monitor_loop, get_uptime_minutes, get_estimated_cost,
    IDLE_TIMEOUT_MINUTES, MAX_RUNTIME_HOURS, CREDIT_BUDGET,
    last_job_completed_at, mark_job_completed,
)
import asyncio


# Add startup event to launch idle monitor:
@app.on_event("startup")
async def startup():
    asyncio.create_task(idle_monitor_loop())


# Add server status endpoint:
@app.get("/server/status")
async def server_status(x_api_key: str = Header(...)):
    verify_key(x_api_key)
    from .queue import get_queue_size
    from .database import get_active_job_count

    idle_minutes = (time.time() - last_job_completed_at) / 60
    uptime = get_uptime_minutes()

    return {
        "active_jobs": get_active_job_count(),
        "queue_size": get_queue_size(),
        "idle_minutes": round(idle_minutes, 1),
        "uptime_minutes": round(uptime, 1),
        "estimated_cost": round(get_estimated_cost(), 2),
        "auto_shutdown_config": {
            "idle_timeout_minutes": IDLE_TIMEOUT_MINUTES,
            "max_runtime_hours": MAX_RUNTIME_HOURS,
            "credit_budget": CREDIT_BUDGET,
        },
    }


# Add config update endpoint:
@app.post("/server/config")
async def update_config(
    idle_timeout_minutes: int = None,
    max_runtime_hours: int = None,
    budget_limit: float = None,
    x_api_key: str = Header(...),
):
    verify_key(x_api_key)
    import auto_shutdown
    if idle_timeout_minutes is not None:
        auto_shutdown.IDLE_TIMEOUT_MINUTES = idle_timeout_minutes
    if max_runtime_hours is not None:
        auto_shutdown.MAX_RUNTIME_HOURS = max_runtime_hours
    if budget_limit is not None:
        auto_shutdown.CREDIT_BUDGET = budget_limit
    return {"status": "ok"}
```

### Helper Functions for `database.py`

Add to your existing `database.py`:

```python
def get_active_job_count():
    conn = sqlite3.connect(str(DB_PATH))
    count = conn.execute(
        "SELECT COUNT(*) FROM jobs WHERE status IN ('queued', 'processing')"
    ).fetchone()[0]
    conn.close()
    return count
```

### Helper for `queue.py`

Add to your existing `queue.py`:

```python
def get_queue_size():
    return r.llen(QUEUE_NAME)
```

### Environment Variables

Add to `/etc/environment` or your systemd service file:

```bash
VULTR_API_KEY=your-vultr-api-key
VULTR_INSTANCE_ID=your-instance-id
IDLE_TIMEOUT_MINUTES=20
MAX_RUNTIME_HOURS=6
HOURLY_COST=0.41
CREDIT_BUDGET=200
```

### Updated Systemd Service Files

Update `/etc/systemd/system/mcqsmind-api.service`:

```ini
[Service]
Environment=MCQSMIND_API_KEY=your-secret-key-here
Environment=VULTR_API_KEY=your-vultr-api-key
Environment=VULTR_INSTANCE_ID=your-instance-id
Environment=IDLE_TIMEOUT_MINUTES=20
Environment=MAX_RUNTIME_HOURS=6
Environment=CREDIT_BUDGET=200
```

## 10. Frontend Configuration

In the MCQsMind Settings page:
1. Go to **AI Providers → Add Provider**
2. Select **Self-Hosted GPU** as platform
3. Enter your server URL: `https://YOUR_VULTR_IP:8000`
4. Enter your API key
5. Click **Add Provider**

### GPU Server Control
6. Scroll to **GPU Server Control** card
7. Enter your **Vultr API Key** and **Instance ID**
8. Set **Hourly Cost**, **Idle Timeout**, **Max Runtime**, and **Credit Budget**
9. Use **Start/Halt** buttons to control your instance directly from the app

The Import Center will now show a **"Send to Cloud GPU"** button for heavy processing tasks.
The Cloud Jobs Modal includes a **server status footer** with quick Start/Halt controls and live cost tracking.

## 11. Nginx Reverse Proxy (Optional)

If you have a domain pointed to your Vultr IP:

```nginx
# /etc/nginx/sites-available/mcqsmind-gpu
server {
    listen 80;
    server_name api.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 100M;
        proxy_read_timeout 300s;
    }
}
```

Enable and add HTTPS:

```bash
sudo ln -s /etc/nginx/sites-available/mcqsmind-gpu /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# Add HTTPS via Certbot
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d api.yourdomain.com
```

After HTTPS is enabled, update UFW:

```bash
sudo ufw allow 443/tcp
```

## 12. GPU Optimization

### Ollama Configuration

Create `/etc/systemd/system/ollama.service.d/override.conf`:

```ini
[Service]
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_NUM_PARALLEL=1"
Environment="OLLAMA_KEEP_ALIVE=5m"
```

Key settings:
- `OLLAMA_MAX_LOADED_MODELS=1` — Only one model in VRAM at a time (prevents OOM)
- `OLLAMA_NUM_PARALLEL=1` — Sequential processing (avoids GPU contention)
- `OLLAMA_KEEP_ALIVE=5m` — Unload model from VRAM after 5 minutes idle (saves memory)

Apply:

```bash
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

### Context Window Limits

In `llm_service.py`, add `num_ctx` to limit context window:

```python
async def generate_text(prompt: str, model: str = "llama3:8b-instruct-q4_K_M") -> str:
    async with httpx.AsyncClient(timeout=180) as client:
        response = await client.post(f"{OLLAMA_URL}/api/generate", json={
            "model": model,
            "prompt": prompt,
            "stream": False,
            "format": "json",
            "options": {
                "num_ctx": 4096,  # Limit context window to control VRAM usage
            },
        })
        response.raise_for_status()
        return response.json()["response"]
```

### Model Selection by Task (worker.py)

```python
TASK_MODEL_MAP = {
    "pdf_extract": "llama3:8b-instruct-q4_K_M",
    "image_extract": "llava:7b-v1.6-mistral-q4_K_M",
    "paraphrase": "mistral:7b",
    "generate_explanation": "llama3:8b-instruct-q4_K_M",
    "mcq_generate": "llama3:8b-instruct-q4_K_M",
    "bulk_transform": "mistral:7b",
}

# In process_job():
model = TASK_MODEL_MAP.get(job_type, "llama3:8b-instruct-q4_K_M")
result_text = await generate_text(prompt, model=model)
```

## 13. Shutdown Automation — Frontend + Backend Protection

### Sudoers Configuration

Allow the app user to run shutdown without password:

```bash
# Edit sudoers safely:
sudo visudo

# Add this line (replace 'appuser' with your actual username):
appuser ALL=(ALL) NOPASSWD: /sbin/shutdown
```

No other sudo privileges should be granted.

### Backend Storm Protection (worker.py)

Add consecutive failure tracking to the worker:

```python
# In worker.py — add at module level:
consecutive_failures = 0
STORM_THRESHOLD = 5

async def process_job(job_data: dict):
    global consecutive_failures
    job_id = job_data["job_id"]
    # ... existing processing logic ...

    try:
        # ... existing try block ...
        consecutive_failures = 0  # Reset on success
    except Exception as e:
        consecutive_failures += 1
        update_job(job_id, status="failed", error=str(e)[:500])

        if consecutive_failures >= STORM_THRESHOLD:
            logger.critical(f"STORM PROTECTION: {consecutive_failures} consecutive failures. Halting.")
            from .vultr_client import halt_instance
            try:
                halt_instance()
            except:
                os.system("sudo shutdown -h now")
```

### Daily Runtime Budget (runtime_log.json)

Track daily usage with a simple JSON file:

```python
# app/daily_budget.py
import json
import os
from datetime import date
from pathlib import Path

BUDGET_FILE = Path("/opt/mcqsmind-gpu/runtime_log.json")
DAILY_LIMIT_MINUTES = int(os.environ.get("DAILY_LIMIT_MINUTES", "240"))  # 4 hours

def get_daily_log() -> dict:
    today = str(date.today())
    if BUDGET_FILE.exists():
        with open(BUDGET_FILE) as f:
            data = json.load(f)
        if data.get("date") == today:
            return data
    return {"date": today, "minutes_used": 0}

def update_daily_log(minutes: int = 1):
    log = get_daily_log()
    log["minutes_used"] += minutes
    with open(BUDGET_FILE, "w") as f:
        json.dump(log, f)
    return log

def is_over_daily_budget() -> bool:
    log = get_daily_log()
    return log["minutes_used"] >= DAILY_LIMIT_MINUTES
```

Add to the idle monitor loop:

```python
# In auto_shutdown.py idle_monitor_loop():
from .daily_budget import update_daily_log, is_over_daily_budget

# Update daily usage each check cycle (every 5 minutes)
update_daily_log(minutes=5)

# Add as Check 4:
if is_over_daily_budget():
    if active_jobs == 0:
        should_shutdown = True
        reason = f"Daily runtime budget exceeded ({DAILY_LIMIT_MINUTES} minutes)"
```

### Power Events Log (power_events.log)

```python
# app/power_logger.py
import logging
from pathlib import Path
from logging.handlers import RotatingFileHandler

LOG_FILE = Path("/opt/mcqsmind-gpu/power_events.log")

power_logger = logging.getLogger("power_events")
power_logger.setLevel(logging.INFO)
handler = RotatingFileHandler(str(LOG_FILE), maxBytes=1_000_000, backupCount=3)
handler.setFormatter(logging.Formatter("[%(asctime)s] %(message)s"))
power_logger.addHandler(handler)

def log_power_event(event: str, details: str = ""):
    power_logger.info(f"{event} — {details}")
```

Use in auto_shutdown.py:

```python
from .power_logger import log_power_event

# At app startup:
log_power_event("BOOT", "Server started")

# Before shutdown:
log_power_event("SHUTDOWN", reason)
```

Example log output:

```
[2026-02-26 14:22:33] BOOT — Server started
[2026-02-26 16:44:12] SHUTDOWN — Idle for 22 minutes (threshold: 20m)
[2026-02-26 18:01:00] BOOT — Server started
[2026-02-26 20:05:33] SHUTDOWN — Max runtime exceeded: 6.1h (limit: 6h)
```

### Complete auto_shutdown.py (All 3 Protection Layers)

```python
import asyncio
import os
import time
import logging
from datetime import datetime

from .power_logger import log_power_event
from .daily_budget import update_daily_log, is_over_daily_budget

logger = logging.getLogger("auto_shutdown")

IDLE_TIMEOUT_MINUTES = int(os.environ.get("IDLE_TIMEOUT_MINUTES", "20"))
MAX_RUNTIME_HOURS = int(os.environ.get("MAX_RUNTIME_HOURS", "6"))
HOURLY_COST = float(os.environ.get("HOURLY_COST", "0.41"))
CREDIT_BUDGET = float(os.environ.get("CREDIT_BUDGET", "200"))

BOOT_TIME = time.time()
last_job_completed_at = time.time()

log_power_event("BOOT", "Server started")


def mark_job_completed():
    global last_job_completed_at
    last_job_completed_at = time.time()


def get_uptime_minutes():
    return (time.time() - BOOT_TIME) / 60


def get_estimated_cost():
    return (get_uptime_minutes() / 60) * HOURLY_COST


async def idle_monitor_loop():
    from .database import get_active_job_count
    from .queue import get_queue_size
    from .vultr_client import halt_instance

    while True:
        await asyncio.sleep(300)

        active_jobs = get_active_job_count()
        queue_size = get_queue_size()
        idle_minutes = (time.time() - last_job_completed_at) / 60
        uptime_hours = get_uptime_minutes() / 60
        estimated_cost = get_estimated_cost()

        # Update daily usage
        update_daily_log(minutes=5)

        logger.info(
            f"Idle check: active={active_jobs}, queue={queue_size}, "
            f"idle={idle_minutes:.0f}m, uptime={uptime_hours:.1f}h, cost=${estimated_cost:.2f}"
        )

        should_shutdown = False
        reason = ""

        # Layer 1: Idle timeout
        if active_jobs == 0 and queue_size == 0 and idle_minutes > IDLE_TIMEOUT_MINUTES:
            should_shutdown = True
            reason = f"Idle for {idle_minutes:.0f}m (threshold: {IDLE_TIMEOUT_MINUTES}m)"

        # Layer 2: Max runtime
        if uptime_hours > MAX_RUNTIME_HOURS and active_jobs == 0:
            should_shutdown = True
            reason = f"Max runtime: {uptime_hours:.1f}h (limit: {MAX_RUNTIME_HOURS}h)"

        # Layer 3: Credit budget
        if estimated_cost > CREDIT_BUDGET * 0.9:
            should_shutdown = True
            reason = f"Cost ${estimated_cost:.2f} near budget ${CREDIT_BUDGET}"

        # Layer 4: Daily budget
        if is_over_daily_budget() and active_jobs == 0:
            should_shutdown = True
            reason = "Daily runtime budget exceeded"

        if should_shutdown:
            logger.warning(f"AUTO-SHUTDOWN: {reason}")
            log_power_event("SHUTDOWN", reason)
            try:
                halt_instance()
            except Exception as e:
                logger.error(f"Halt failed: {e}")
                os.system("sudo shutdown -h now")
```

### Frontend Protection Layer

The MCQsMind frontend adds a complementary client-side protection layer:

- **Idle Watchdog**: 60-second interval checks idle timeout, max runtime, credit budget, and daily limit
- **Storm Protection**: Auto-halts after 5 consecutive job failures
- **Pre-flight Checks**: Blocks job submission when server is offline, daily limit exceeded, or budget near limit
- **Power Event Audit Log**: All boot/halt events logged to IndexedDB with timestamps and reasons
- **Daily Usage Tracking**: Per-day minute counter persisted in IndexedDB, displayed in Server Control Panel

This creates a **dual-layer protection** system: backend watchdog handles server-side scenarios, while frontend watchdog provides immediate user feedback and client-side enforcement.
