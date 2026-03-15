# MCQsMind — Vultr GPU Cloud Processing: Complete User Guide

> **From zero to a fully operational self-hosted AI backend for MCQ extraction, paraphrasing, explanation generation, and MCQ creation — all running on your own Vultr GPU instance.**

---

## Table of Contents

1. [Overview & Architecture](#1-overview--architecture)
2. [Vultr Account & GPU Instance Setup](#2-vultr-account--gpu-instance-setup)
3. [Server Deployment (Backend Installation)](#3-server-deployment-backend-installation)
4. [MCQsMind Frontend Configuration](#4-mcqsmind-frontend-configuration)
5. [GPU Server Control Panel (In-App)](#5-gpu-server-control-panel-in-app)
6. [Cloud Job Types & How They Work](#6-cloud-job-types--how-they-work)
7. [Submitting Cloud Jobs (Import Center)](#7-submitting-cloud-jobs-import-center)
8. [Cloud Jobs Modal (Monitoring & Results)](#8-cloud-jobs-modal-monitoring--results)
9. [Question Bank AI Actions (Cloud)](#9-question-bank-ai-actions-cloud)
10. [Cost Protection & Auto-Shutdown System](#10-cost-protection--auto-shutdown-system)
11. [Idle Watchdog & Storm Protection](#11-idle-watchdog--storm-protection)
12. [API Reference (Backend Endpoints)](#12-api-reference-backend-endpoints)
13. [Security Best Practices](#13-security-best-practices)
14. [Troubleshooting](#14-troubleshooting)
15. [FAQ](#15-faq)

---

## 1. Overview & Architecture

MCQsMind uses a **detachable self-hosted GPU module** running on Vultr Cloud Compute (GPU) instances. This allows you to offload heavy AI tasks — like extracting MCQs from PDFs/images, paraphrasing questions, generating explanations, and creating new MCQs — to your own GPU server.

### Architecture Diagram

```
┌─────────────────────┐          HTTPS / REST API          ┌──────────────────────────┐
│   MCQsMind Web App   │ ──────────────────────────────────▶│  Vultr GPU Instance      │
│   (Your Browser)     │         X-API-Key Auth             │                          │
│                      │◀──────────────────────────────────│  FastAPI (port 8000)     │
│  • Import Center     │         JSON Responses             │  ├── Redis Queue         │
│  • Question Bank     │                                    │  ├── Worker (Ollama)     │
│  • Cloud Jobs Modal  │         Vultr API v2               │  ├── Tesseract OCR      │
│  • Server Control    │ ──────────────────────────────────▶│  └── SQLite Jobs DB     │
│    Panel             │   Start/Halt/Status (CORS OK)      │                          │
└─────────────────────┘                                    └──────────────────────────┘
```

### Key Components

| Component | Location | Purpose |
|-----------|----------|---------|
| **FastAPI Server** | Vultr GPU | Receives jobs, serves results |
| **Redis Queue** | Vultr GPU | Job queuing system |
| **Background Worker** | Vultr GPU | Processes jobs using Ollama LLMs |
| **Ollama** | Vultr GPU | Runs AI models (LLaMA, Mistral, LLaVA) |
| **Tesseract OCR** | Vultr GPU | Text extraction from images/PDFs |
| **CloudJobService** | Browser | Submits jobs, polls status, downloads results |
| **VultrControlService** | Browser | Direct Vultr API calls to start/halt server |
| **Idle Watchdog** | Browser | Auto-shutdown protection (runs every 60s) |

---

## 2. Vultr Account & GPU Instance Setup

### Step 1: Create a Vultr Account

1. Go to [vultr.com](https://www.vultr.com/) and create an account
2. Add a payment method (credit card or PayPal)
3. Optionally add credit — GPU instances are billed hourly (~$0.41/hr for A40)

### Step 2: Generate Vultr API Key

1. Go to **Account → API** in the Vultr dashboard
2. Click **Enable API**
3. Copy your **API Key** (you'll need this in MCQsMind Settings)
4. Under **Access Control**, add your IP address or select "Allow All IPv4" (less secure)

> ⚠️ **Security**: Restrict API access to your IP addresses when possible.

### Step 3: Deploy a GPU Instance

1. Go to **Products → Deploy New Instance**
2. Select **Cloud GPU**
3. Choose a location closest to you
4. Select **Ubuntu 22.04 LTS** as the OS
5. Choose GPU plan based on your needs:

| GPU Plan | VRAM | Best For | Hourly Cost |
|----------|------|----------|-------------|
| A40 (1 GPU) | 48GB | All tasks including heavy models (70B) | ~$0.41/hr |
| A100 (1 GPU) | 80GB | Maximum performance, largest models | ~$0.90/hr |
| RTX A4000 | 16GB | Lightweight models (7B-8B) only | ~$0.26/hr |

6. Add your **SSH key** (recommended) or set a root password
7. Set a hostname (e.g., `mcqsmind-gpu`)
8. Click **Deploy Now**
9. Wait for the instance to become **Active** (2-5 minutes)
10. Note your **Instance ID** from the instance details page (format: `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`)
11. Note the **IP Address** — this is your server URL

### Step 4: Choosing Models Based on VRAM

| Task Type | Light Model (8-16GB VRAM) | Heavy Model (48GB+ VRAM) |
|-----------|---------------------------|--------------------------|
| PDF Extract | `llama3:8b-instruct-q4_K_M` | `qwen2.5:72b` |
| Image Extract | `llava:7b-v1.6-mistral-q4_K_M` | `llava:7b-v1.6-mistral-q4_K_M` |
| Paraphrase | `mistral:7b` | `mistral:7b` |
| Generate Explanation | `llama3:8b-instruct-q4_K_M` | `llama3:70b` |
| MCQ Generate | `llama3:8b-instruct-q4_K_M` | `llama3:70b` |

---

## 3. Server Deployment (Backend Installation)

### SSH into Your Server

```bash
ssh root@YOUR_VULTR_IP
```

### Install System Dependencies

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y python3-pip python3-venv redis-server tesseract-ocr \
  tesseract-ocr-eng libtesseract-dev poppler-utils nginx certbot python3-certbot-nginx
```

### Install Ollama & Pull Models

```bash
# Install Ollama
curl -fsSL https://ollama.ai/install.sh | sh

# Pull models (choose based on your GPU VRAM)
# For 8-16GB VRAM:
ollama pull llama3:8b-instruct-q4_K_M
ollama pull llava:7b-v1.6-mistral-q4_K_M
ollama pull mistral:7b

# For 48GB+ VRAM (optional, better quality):
# ollama pull llama3:70b
# ollama pull qwen2.5:72b
```

### Setup the Application

```bash
mkdir -p /opt/mcqsmind-gpu/{uploads,results}
cd /opt/mcqsmind-gpu
python3 -m venv venv
source venv/bin/activate
pip install fastapi uvicorn redis aiofiles python-multipart \
  pytesseract Pillow pdf2image httpx pydantic sqlite-utils
```

### Deploy Backend Code

Follow the complete code in [`docs/VULTR_BACKEND_SETUP.md`](./VULTR_BACKEND_SETUP.md) to create:

- `app/main.py` — FastAPI server with job submission, status, result endpoints
- `app/worker.py` — Background worker that processes jobs via Ollama
- `app/models.py` — Pydantic models for jobs
- `app/database.py` — SQLite job persistence
- `app/queue.py` — Redis queue management
- `app/llm_service.py` — Ollama LLM interface
- `app/ocr_service.py` — Tesseract OCR wrapper
- `app/auto_shutdown.py` — Server-side idle monitoring
- `app/vultr_client.py` — Vultr API client for self-shutdown
- `app/daily_budget.py` — Daily runtime tracking
- `app/power_logger.py` — Power event audit logging

### Configure Firewall

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp     # SSH
sudo ufw allow 8000/tcp   # FastAPI API
sudo ufw deny 11434/tcp   # Block direct Ollama access
sudo ufw enable
```

### Setup Systemd Services

Create `/etc/systemd/system/mcqsmind-api.service`:

```ini
[Unit]
Description=MCQsMind GPU API
After=network.target redis.service

[Service]
User=root
WorkingDirectory=/opt/mcqsmind-gpu
Environment=MCQSMIND_API_KEY=your-secret-api-key-here
Environment=VULTR_API_KEY=your-vultr-api-key
Environment=VULTR_INSTANCE_ID=your-instance-id
Environment=IDLE_TIMEOUT_MINUTES=20
Environment=MAX_RUNTIME_HOURS=6
Environment=CREDIT_BUDGET=200
ExecStart=/opt/mcqsmind-gpu/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
Restart=always

[Install]
WantedBy=multi-user.target
```

Create `/etc/systemd/system/mcqsmind-worker.service`:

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

Start everything:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now redis mcqsmind-api mcqsmind-worker
```

### Verify Backend is Running

```bash
# Check service status
sudo systemctl status mcqsmind-api
sudo systemctl status mcqsmind-worker

# Test health endpoint
curl -H "X-API-Key: your-secret-api-key-here" http://localhost:8000/health
# Expected: {"status": "ok"}
```

### (Optional) Add HTTPS with Nginx

If you have a domain pointed to your Vultr IP:

```bash
# Configure Nginx reverse proxy (see VULTR_BACKEND_SETUP.md section 11)
sudo certbot --nginx -d api.yourdomain.com
sudo ufw allow 443/tcp
```

---

## 4. MCQsMind Frontend Configuration

### Step 1: Add Self-Hosted GPU Provider

1. Open MCQsMind → **Settings**
2. Scroll to **AI Providers & Configuration**
3. Click the **Providers** tab
4. Click **+ Add Provider**
5. Fill in:
   - **Platform**: Select **Self-Hosted GPU**
   - **Base URL**: Enter `http://YOUR_VULTR_IP:8000` (or `https://api.yourdomain.com` if using Nginx+HTTPS)
   - **API Key**: Enter the `MCQSMIND_API_KEY` you set on the server
   - **Priority**: `1` (highest)
   - **Rotation Mode**: `failover` (recommended)
6. Click **Add Provider**

> 💡 **Note**: For the Self-Hosted GPU platform, the "Model Name" field stores the base URL. The actual AI models are configured server-side via Ollama.

### Step 2: Configure GPU Server Control

1. Still on the Settings page, scroll down to **GPU Server Control**
2. Enter:
   - **Vultr API Key**: Your Vultr account API key (from Step 2 of Vultr setup)
   - **Instance ID**: Your GPU instance ID (from the Vultr dashboard)
3. Click **Test Connection** — should show "Connection successful"
4. Configure protection settings:

| Setting | Default | Description |
|---------|---------|-------------|
| **Hourly Cost ($)** | `0.41` | Your GPU instance cost per hour (for cost tracking) |
| **Idle Timeout** | `20 min` | Auto-halt if no jobs for this many minutes |
| **Max Runtime** | `6 hours` | Maximum continuous runtime before auto-halt |
| **Daily Limit** | `4 hours` | Maximum total runtime per day |
| **Credit Budget ($)** | `200` | Session cost limit (auto-halts at 80% of budget) |

### Step 3: Test the Full Pipeline

1. Click **Start** in the GPU Server Control panel
2. Wait 30-60 seconds for the server to boot
3. The status indicator should turn **🟢 Online**
4. Go to **Import Center**, create a dataset, and try uploading a PDF
5. Select **Send to Cloud GPU** to submit a test job
6. Open the **Cloud Jobs** modal to monitor progress

---

## 5. GPU Server Control Panel (In-App)

The Server Control Panel (Settings page) provides real-time management of your Vultr GPU instance directly from MCQsMind.

### Features

| Feature | Description |
|---------|-------------|
| **Status Indicator** | 🟢 Online / ⚫ Offline / 🟡 Unknown |
| **Start Button** | Powers on the GPU instance (billing starts) |
| **Halt Button** | Powers off the instance (billing stops, data preserved) |
| **Test Connection** | Verifies API key and instance ID are correct |
| **Uptime Counter** | Shows current session runtime in minutes |
| **Cost Estimator** | Live estimated cost based on uptime × hourly rate |
| **Daily Usage Bar** | Progress bar showing today's usage vs daily limit |
| **Credit Usage Bar** | Progress bar showing session cost vs credit budget |
| **Auto-Halt Badge** | Shows when the idle watchdog is active |
| **Power Events Log** | Collapsible audit trail of all boot/halt events |

### Power Event Types

| Event | Icon | Trigger |
|-------|------|---------|
| Boot | 🟢 | Manual start from control panel |
| Halt | 🔴 | Manual halt from control panel |
| Idle Shutdown | ⏸ | No activity for idle timeout period |
| Runtime Cap | ⏱ | Max continuous runtime exceeded |
| Budget Halt | 💰 | Session cost approaching credit budget |
| Storm Halt | 🛑 | 5 consecutive job failures |
| Daily Limit | 📊 | Daily runtime budget exhausted |

---

## 6. Cloud Job Types & How They Work

MCQsMind supports 6 cloud job task types. Each is mapped to a specific AI model and processing pipeline on the server.

### Task Types

| Task Type | Code | Input | Output | Model Used |
|-----------|------|-------|--------|------------|
| **PDF Extract** | `pdf_extract` | PDF file | Array of MCQ objects | llama3:8b / qwen2.5:72b |
| **Image Extract** | `image_extract` | Image file (PNG/JPG) | Array of MCQ objects | llava:7b |
| **Paraphrase** | `paraphrase` | Text (question + explanation) | Paraphrased text | mistral:7b |
| **Generate Explanation** | `generate_explanation` | Text (question + options + answer) | Explanation text | llama3:8b / llama3:70b |
| **MCQ Generate** | `mcq_generate` | Text (topic/content) | Array of new MCQ objects | llama3:8b / llama3:70b |
| **Bulk Transform** | `bulk_transform` | Text (batch operations) | Transformed MCQs | mistral:7b |

### MCQ JSON Output Format

Every extracted/generated MCQ now includes rich metadata for easy recategorization:

```json
{
  "question": "What is the primary function of the mitochondria?",
  "option_a": "Protein synthesis",
  "option_b": "Energy production (ATP)",
  "option_c": "DNA replication",
  "option_d": "Cell division",
  "correct_option": "B",
  "explanation": "Mitochondria are the powerhouses of the cell...",
  "subject": "Cell Biology",
  "topics": ["Mitochondria", "Cellular Respiration", "ATP Synthesis"],
  "category": "Biology",
  "paper_info": "MBBS 2024 Final Year - Paper II - Biochemistry"
}
```

### Metadata Fields

| Field | Type | Description |
|-------|------|-------------|
| `subject` | string | Subject area (e.g., "Anatomy", "Pharmacology") |
| `topics` | string[] | 1-3 relevant topics per MCQ |
| `category` | string | High-level grouping category |
| `paper_info` | string | Source paper metadata (title, year, paper number) |
| `source_subject` | string | Original subject from extraction (read-only) |

---

## 7. Submitting Cloud Jobs (Import Center)

### File-Based Jobs (PDF/Image Extraction)

1. Navigate to **Import Center**
2. Create or select a dataset
3. Upload a PDF or image file
4. Click **"Send to Cloud GPU"** button
5. Select the task type:
   - **PDF Extract** — for multi-page PDF documents
   - **Image Extract** — for scanned exam pages
6. The job is submitted to your Vultr GPU server
7. A toast notification confirms submission

### Text-Based Jobs (Paraphrase, Explanation, MCQ Generate)

1. Navigate to **Import Center**
2. Select the **Cloud Text** tab
3. Choose the task type from the dropdown:
   - **Paraphrase** (`paraphrase`)
   - **Generate Explanation** (`generate_explanation`)
   - **MCQ Generate** (`mcq_generate`)
4. Enter your text content in the textarea
5. **For MCQ Generate only**: Optionally enter the **number of MCQs** (1-100) in the number input field
   - If left empty, the AI generates based on the scope of the provided content
   - If specified, the prompt includes "Generate exactly N MCQs"
6. Click **Submit to Cloud**

### Pre-Flight Checks

Before any job is submitted, MCQsMind automatically runs these checks:

| Check | Behavior |
|-------|----------|
| **Server Offline** | ❌ Blocks submission with "Start the GPU server first" toast |
| **Daily Limit Exceeded** | ❌ Blocks with "Daily limit exceeded" toast showing usage |
| **Credit Budget Warning** | ⚠️ Allows submission but warns when cost > 70% of budget |
| **No Self-Hosted Config** | ❌ Throws error: "Add a self_hosted provider in Settings" |

---

## 8. Cloud Jobs Modal (Monitoring & Results)

### Opening the Modal

Click the **☁️ Cloud Jobs** button in the Import Center header to open the monitoring modal.

### Job Status Indicators

| Status | Icon | Description |
|--------|------|-------------|
| **Queued** | 🕐 | Job is waiting in Redis queue |
| **Processing** | ⏳ (spinning) | Worker is actively processing |
| **Completed** | ✅ | Results ready for download |
| **Failed** | ❌ | Job encountered an error |

### Actions per Job

| Action | Available When | What It Does |
|--------|----------------|--------------|
| **Download & Import** | Completed | Fetches results, maps metadata, saves MCQs to dataset |
| **Retry** | Failed | Re-queues the job on the server |
| **Delete** | Any status | Removes job from local IndexedDB |

### Server Status Footer

The bottom of the Cloud Jobs Modal shows a compact server status bar:

- **Status indicator** (🟢 Online / ⚫ Offline)
- **Auto-Halt Protected** badge (when watchdog is active)
- **Uptime** counter
- **Session cost** estimate
- **Quick Start/Halt** buttons
- **Daily usage** counter

### Polling Behavior

- Active jobs are polled every **5 seconds** automatically
- Polling stops when no jobs are queued or processing
- Each poll call also updates the idle watchdog's `lastActivity` timestamp

---

## 9. Question Bank AI Actions (Cloud)

The Question Bank page offers AI-powered actions that use the self-hosted GPU for processing.

### Paraphrase (Single & Bulk)

**What it does:**
- Paraphrases the **question stem** (rewrites the question in different words)
- Paraphrases the **explanation** if one exists
- **Generates a new explanation** if none exists
- **Does NOT** paraphrase or shuffle the options (A, B, C, D remain unchanged)

**Output format:**
```json
{
  "question": "Paraphrased question stem...",
  "explanation": "Paraphrased or newly generated explanation..."
}
```

**How to use:**
1. Go to **Question Bank**
2. Select one or more questions
3. Click **AI Actions → Paraphrase**
4. The paraphrased stem and explanation are saved back to the question

### Generate / Improve Explanation

**What it does:**
- If the question has **no explanation**: Generates a detailed, comprehensive one
- If the question **already has an explanation**: Expands, paraphrases, and enhances it (doesn't just replace it)

**How to use:**
1. Select questions in the Question Bank
2. Click **AI Actions → Generate / Improve Explanations**
3. All selected questions are processed (not just those missing explanations)

### MCQ Generation

**What it does:**
- Generates new MCQs from provided content or topics
- Each generated MCQ includes full metadata (subject, topics, category)
- Supports manual count specification (1-100 MCQs)

---

## 10. Cost Protection & Auto-Shutdown System

MCQsMind implements a **dual-layer protection system** (frontend + backend) to prevent runaway GPU costs.

### Protection Layers

```
┌─── Frontend (Browser) ───────────────────────────────┐
│  Idle Watchdog (60s interval)                        │
│  ├── Idle Timeout Check         (default: 20 min)    │
│  ├── Max Runtime Check          (default: 6 hours)   │
│  ├── Credit Budget Check        (80% trigger)        │
│  ├── Daily Budget Check         (default: 4 hours)   │
│  └── Storm Protection           (5 failures → halt)  │
│                                                       │
│  Pre-flight Checks (per job submission)               │
│  ├── Server online check                              │
│  ├── Daily limit check                                │
│  └── Budget warning (70% threshold)                   │
└───────────────────────────────────────────────────────┘

┌─── Backend (Vultr Server) ────────────────────────────┐
│  Idle Monitor (5 min interval)                        │
│  ├── Idle Timeout Check                               │
│  ├── Max Runtime Check                                │
│  ├── Credit Budget Check (90% trigger)                │
│  └── Daily Budget Check                               │
│                                                       │
│  Storm Protection (in worker)                         │
│  └── 5 consecutive failures → halt via Vultr API      │
│                                                       │
│  Cron Failsafe (every 2 hours)                        │
│  └── If queue=0 and active_jobs=0 → halt via API      │
└───────────────────────────────────────────────────────┘
```

### How Credits Are Protected

1. **20% Reserve**: The system keeps 20% of your credit budget untouched. Auto-halt triggers at 80% usage.
2. **Daily Limits**: Even if you forget to stop the server, the daily limit (default 4 hours) ensures finite daily cost.
3. **Session Cost Tracking**: Real-time cost estimation based on uptime × hourly rate.
4. **Dual Enforcement**: Both browser and server independently monitor — if one fails, the other catches it.

### Configuring Protection (Settings Page)

| Setting | Location | Default | Range |
|---------|----------|---------|-------|
| Hourly Cost | GPU Server Control | $0.41 | 0.01 - ∞ |
| Idle Timeout | GPU Server Control slider | 20 min | 5 - 60 min |
| Max Runtime | GPU Server Control slider | 6 hours | 1 - 12 hours |
| Daily Limit | GPU Server Control slider | 4 hours | 1 - 8 hours |
| Credit Budget | GPU Server Control input | $200 | 0 - ∞ |

---

## 11. Idle Watchdog & Storm Protection

### Idle Watchdog (Frontend)

The watchdog runs automatically when:
- A self-hosted provider is configured
- The Vultr API key and Instance ID are set

**Tick interval**: Every 60 seconds

**Each tick performs:**
1. Increments daily usage by 1 minute
2. Checks if daily budget is exceeded → auto-halt
3. Checks if session cost is ≥ 80% of credit budget → auto-halt
4. Checks if max runtime is exceeded → auto-halt
5. Checks if idle for longer than timeout → auto-halt
6. Issues a 2-minute warning before idle shutdown

**Activity tracking:**
- Each job submission calls `updateLastActivity()`
- Each poll cycle calls `updateLastActivity()`
- Activity resets the idle timer

### Storm Protection

**What**: If 5 consecutive cloud jobs fail, the system assumes something is wrong with the server and auto-halts it to prevent wasting GPU credits on failing jobs.

**Frontend behavior:**
- `recordJobFailure()` increments a counter on each failed job
- `recordJobSuccess()` resets the counter
- At threshold (5), the frontend halts the server via Vultr API
- A `🛑 Storm Protection Activated` toast is shown
- A `auto_halt_storm` power event is logged

**Backend behavior:**
- The worker tracks `consecutive_failures`
- At 5 failures, it calls `halt_instance()` via the Vultr client
- Falls back to `sudo shutdown -h now` if API call fails

---

## 12. API Reference (Backend Endpoints)

All endpoints require the `X-API-Key` header.

### Health Check

```
GET /health
Response: { "status": "ok" }
```

### Submit File Job

```
POST /jobs
Content-Type: multipart/form-data

Fields:
  - file: (binary) PDF or image file
  - task_type: "pdf_extract" | "image_extract"

Response: { "job_id": "uuid", "status": "queued" }
```

### Submit Text Job

```
POST /jobs
Content-Type: application/json

Body: {
  "task_type": "paraphrase" | "generate_explanation" | "mcq_generate",
  "payload": "your text content here"
}

Response: { "job_id": "uuid", "status": "queued" }
```

### Check Job Status

```
GET /jobs/{job_id}

Response: {
  "job_id": "uuid",
  "status": "queued" | "processing" | "completed" | "failed",
  "progress": 0-100,
  "error": null | "error message"
}
```

### Download Job Result

```
GET /jobs/{job_id}/result

Response: {
  "questions": [
    {
      "question": "...",
      "option_a": "...",
      "option_b": "...",
      "option_c": "...",
      "option_d": "...",
      "correct_option": "A" | "B" | "C" | "D",
      "explanation": "...",
      "subject": "...",
      "topics": ["...", "..."],
      "category": "...",
      "paper_info": "..."
    }
  ]
}
```

### Retry Failed Job

```
POST /jobs/{job_id}/retry

Response: { "job_id": "uuid", "status": "queued" }
```

### Server Status

```
GET /server/status

Response: {
  "active_jobs": 0,
  "queue_size": 0,
  "idle_minutes": 12.5,
  "uptime_minutes": 45.2,
  "estimated_cost": 0.31,
  "auto_shutdown_config": {
    "idle_timeout_minutes": 20,
    "max_runtime_hours": 6,
    "credit_budget": 200
  }
}
```

---

## 13. Security Best Practices

| Area | Recommendation |
|------|----------------|
| **API Key** | Use a strong, random key (32+ chars). Set via environment variable, not in code. |
| **SSH** | Use SSH key auth only. Disable root password login. |
| **Firewall** | Allow only ports 22 (SSH) and 8000 (API). Block Ollama port 11434. |
| **HTTPS** | Use Nginx + Certbot for TLS encryption in production. |
| **Vultr API Key** | Stored only in browser's IndexedDB (never sent to any third party). |
| **CORS** | Configure allowed origins to your MCQsMind domain only. |
| **Ollama** | Never expose Ollama directly to the internet. Access only via localhost. |
| **API Keys in App** | Keys are stored in browser IndexedDB in plain text — use trusted devices only. |

---

## 14. Troubleshooting

### Common Issues

| Problem | Cause | Solution |
|---------|-------|----------|
| "Connection failed" on Test | Wrong API key or instance ID | Double-check both values in Vultr dashboard |
| Server shows "Offline" but is running | Firewall blocking port 8000 | Run `sudo ufw allow 8000/tcp` |
| Jobs stuck in "Queued" | Worker service not running | `sudo systemctl restart mcqsmind-worker` |
| Jobs fail with "model not found" | Ollama model not pulled | SSH in and run `ollama pull model-name` |
| "Self-hosted GPU not configured" | No active self_hosted provider | Go to Settings → Add Provider → Self-Hosted GPU |
| High VRAM usage / OOM errors | Too many models loaded | Set `OLLAMA_MAX_LOADED_MODELS=1` |
| Server halts unexpectedly | Auto-shutdown protection triggered | Check Power Events log in Settings |
| Daily limit reached | Used more than configured daily hours | Increase daily limit slider or wait until tomorrow |

### Checking Server Logs

```bash
# API server logs
sudo journalctl -u mcqsmind-api -f

# Worker logs
sudo journalctl -u mcqsmind-worker -f

# Ollama logs
sudo journalctl -u ollama -f

# Redis status
redis-cli ping  # Should return PONG

# Check queue size
redis-cli LLEN mcqsmind:jobs

# Power events log
cat /opt/mcqsmind-gpu/power_events.log
```

### Verifying Each Component

```bash
# 1. Check Ollama is running
curl http://localhost:11434/api/tags
# Should list your pulled models

# 2. Check FastAPI is running
curl -H "X-API-Key: your-key" http://localhost:8000/health
# Should return {"status": "ok"}

# 3. Check Redis is running
redis-cli ping
# Should return PONG

# 4. Check worker is processing
sudo systemctl status mcqsmind-worker
# Should show "active (running)"
```

---

## 15. FAQ

**Q: Does the GPU instance cost money when it's halted?**
A: No. Vultr halted instances stop billing for compute. You only pay for the reserved IP (if any) and storage.

**Q: How do I change models after deployment?**
A: SSH into the server and run `ollama pull new-model-name`. Then update the `TASK_MODEL_MAP` in `worker.py` and restart the worker service.

**Q: Can I use multiple GPU instances?**
A: Currently MCQsMind supports one self-hosted instance. You can switch between instances by changing the base URL in the provider settings.

**Q: What happens if my browser closes while a job is running?**
A: The job continues processing on the server. When you reopen MCQsMind, the Cloud Jobs modal will show the updated status after the next poll.

**Q: How much does a typical session cost?**
A: With the A40 at $0.41/hr and the default 20-minute idle timeout, a typical session (upload a PDF, wait for extraction, download results) costs about $0.15-0.30.

**Q: Can I use this without Vultr?**
A: Yes! The self-hosted GPU module works with any server running the FastAPI backend. You can use AWS, GCP, or a local machine. Just set the correct base URL. However, the Start/Halt and auto-shutdown features specifically use the Vultr API.

**Q: How do I update the backend code?**
A: SSH into the server, update the Python files, and restart services:
```bash
sudo systemctl restart mcqsmind-api mcqsmind-worker
```

**Q: Is my data sent to any third party?**
A: No. All processing happens on YOUR Vultr GPU instance. MCQsMind connects directly to your server. No data passes through Lovable, Vultr's API, or any third party. The only external API call is to Vultr's management API for Start/Halt commands.

---

## Quick Start Checklist

- [ ] Create Vultr account and add payment method
- [ ] Deploy a GPU instance (Ubuntu 22.04)
- [ ] Generate Vultr API key
- [ ] SSH into server and install dependencies
- [ ] Install Ollama and pull required models
- [ ] Deploy FastAPI backend code
- [ ] Configure firewall (allow 22, 8000)
- [ ] Setup systemd services and start them
- [ ] In MCQsMind Settings: Add Self-Hosted GPU provider with server URL + API key
- [ ] In MCQsMind Settings: Enter Vultr API Key + Instance ID in GPU Server Control
- [ ] Test Connection → Start Server → Submit test job
- [ ] Verify results in Cloud Jobs modal
- [ ] Configure cost protection settings (idle timeout, daily limit, credit budget)
- [ ] (Optional) Setup HTTPS with Nginx + Certbot
