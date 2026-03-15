# MCQsMind — Beginner's User Guide

> Your complete booklet for mastering MCQsMind, from first launch to advanced features.

---

## Table of Contents

1. [Introduction](#1-introduction)
2. [Getting Started](#2-getting-started)
3. [Dashboard](#3-dashboard)
4. [Import Center](#4-import-center)
5. [Question Bank](#5-question-bank)
6. [Integrity Center](#6-integrity-center)
7. [Exam Studio](#7-exam-studio)
8. [Exam Session](#8-exam-session)
9. [Exam Results](#9-exam-results)
10. [Knowledge Studio](#10-knowledge-studio)
11. [Export Center](#11-export-center)
12. [Settings](#12-settings)
13. [Command Palette](#13-command-palette)
14. [Keyboard Shortcuts](#14-keyboard-shortcuts)
15. [Tips & Best Practices](#15-tips--best-practices)

---

## 1. Introduction

### What is MCQsMind?

MCQsMind is an all-in-one tool for creating, managing, and practising multiple-choice questions (MCQs). It runs entirely in your browser — no account or internet connection is required for core features. Your data is stored locally on your device.

### Who is it for?

| User | How they benefit |
|------|-----------------|
| **Students** | Import past papers, practice with timed exams, review explanations |
| **Teachers** | Build question banks, generate exams, export clean papers |
| **Content creators** | Write study notes in Knowledge Studio, convert them to MCQs with AI |

### Key Concepts

- **Dataset** — A named collection of questions (e.g. "Biology Year 2", "MDCAT 2024"). You can have many datasets and switch between them at any time.
- **Question** — A single MCQ with a stem (the question text), options (A/B/C/D…), a correct answer, and optional fields like explanation, subject, topic, difficulty, and tags.
- **Health Score** — A percentage that tells you how "complete" your dataset is. 100 % means every question has a stem, answer, explanation, and no duplicates.

---

## 2. Getting Started

### Opening the App

Visit the published URL or run the app locally. You'll land on the **Dashboard**.

### Creating Your First Dataset

1. Look at the top of the page — you'll see a **dataset dropdown** in the header bar.
2. Click the dropdown and select **"+ New Dataset"**.
3. Type a name (e.g. "Chemistry Finals") and press **Enter**.
4. Your new, empty dataset is now active.

### Switching Between Datasets

- Click the **dataset dropdown** in the header.
- Select the dataset you want to work with.
- All pages (Dashboard, Question Bank, etc.) will instantly reflect the selected dataset.

### Understanding the Sidebar

The left sidebar is your main navigation. Each icon leads to a major section:

| Icon | Page | Purpose |
|------|------|---------|
| 📊 | Dashboard | Overview and health stats |
| 📥 | Import Center | Bring questions into your dataset |
| 📋 | Question Bank | Browse, edit, and manage questions |
| 🔍 | Integrity Center | Find and fix quality issues |
| 🎓 | Exam Studio | Build practice exams |
| 📝 | Knowledge Studio | Write notes and articles |
| 📤 | Export Center | Download your data |
| ⚙️ | Settings | Themes, AI providers, sync |

> **Tip:** On smaller screens the sidebar collapses. Click the hamburger menu (☰) to expand it.

---

## 3. Dashboard

The Dashboard is your home page. It gives you a bird's-eye view of the active dataset.

### Health Score Ring

The large circular gauge shows your dataset's **health score** (0–100 %). It's calculated from:
- How many questions have a correct answer set
- How many have explanations
- How many have subjects/topics
- How many duplicates exist

A higher score means your dataset is more complete and exam-ready.

### Core Stats

Four stat cards sit below the health ring:

| Card | Meaning |
|------|---------|
| **Total** | Number of questions in the dataset |
| **Complete** | Questions with stem + answer + explanation |
| **Flagged** | Questions with quality issues |
| **Duplicates** | Exact or near-duplicate questions detected |

### Dataset Intelligence Panel

This panel provides an AI-generated analysis of your dataset:

- **IQ Score** — An overall intelligence rating for the dataset quality
- **Weaknesses** — Areas that need improvement (e.g. "72 % of questions lack explanations")
- **Strengths** — What's already good (e.g. "Even difficulty distribution")
- **Optimizer Suggestions** — Actionable steps to improve your dataset

### Activity Timeline

A chronological log of recent actions: imports, edits, integrity fixes, exports. Useful for tracking what's changed.

### Exporting Snapshots

Click **"Export Snapshot"** on the Dashboard to save a point-in-time copy of your dataset stats for record-keeping.

---

## 4. Import Center

This is where you bring questions into your dataset. Navigate to **Import Center** from the sidebar.

### Upload Tab

1. Click **"Upload"** tab.
2. Drag-and-drop files or click to browse.
3. Supported formats:

| Format | Notes |
|--------|-------|
| **PDF** | AI extracts MCQs from text and scanned pages |
| **DOCX** | Word documents with formatted questions |
| **Images** (PNG, JPG) | OCR extracts text, then AI parses MCQs |
| **JSON** | Direct import if the JSON matches the expected schema |
| **TXT** | Plain text with MCQ formatting |
| **CSV** | Spreadsheet-style, one question per row |

4. After uploading, the app runs **extraction phases** — parsing, structuring, and validating each question.
5. Review the extraction report to see how many questions were found, warnings, and any items that need manual review.

### Paste Tab

1. Click the **"Paste"** tab.
2. Paste MCQ text directly into the text area.
3. Click **"Extract"** to parse the text into structured questions.

> **Tip:** For best results with pasted text, use a consistent format:
> ```
> Q1. What is the capital of France?
> A) London
> B) Paris
> C) Berlin
> D) Rome
> Answer: B
> ```

### AI-Powered Extraction

When you upload a PDF or image, the app uses AI to:
1. **Parse** the document into raw text (OCR for images)
2. **Structure** the text into individual MCQs
3. **Validate** each question (checks for missing options, answers, etc.)

You'll see a progress bar during each phase.

### Cloud Jobs (GPU Server)

If you have a GPU server configured (see [Settings](#12-settings)), you can submit heavy tasks to the cloud:

| Job Type | What it does |
|----------|-------------|
| `pdf_extract` | Extract MCQs from a PDF on the GPU server |
| `image_extract` | OCR + extraction from images |
| `paraphrase` | Rewrite question stems in different words |
| `generate_explanation` | AI-generate explanations for answers |
| `mcq_generate` | Generate brand-new MCQs from a topic or text |

- **MCQ Generate Count** — When using `mcq_generate`, set how many questions you want generated (e.g. 10, 25, 50).
- Open the **Cloud Jobs** panel to see job status, progress, and results.

### Verified Bundle Import

You can import a `.mcqbundle` file that was exported from another MCQsMind instance. These bundles include a digital signature to verify data integrity — the app checks the signature before importing.

---

## 5. Question Bank

The Question Bank is where you browse, edit, and manage all questions in the active dataset.

### Browsing and Searching

- Use the **search bar** at the top to find questions by keyword.
- The list uses **virtualized scrolling** — even datasets with thousands of questions scroll smoothly.

### Filtering

Use the filter bar to narrow down questions:

| Filter | Options |
|--------|---------|
| **Status** | Draft, Review, Approved, Flagged |
| **Difficulty** | Easy, Medium, Hard |
| **Subject** | Any subjects present in your dataset |
| **Source File** | Filter by the file a question was imported from |

### Selecting Questions

- Click a question's **checkbox** to select it.
- Use **"Select All"** to select every visible question.
- Selected questions unlock bulk actions in the toolbar.

### Inline Editing

Click any question to expand it and edit:

| Field | Description |
|-------|------------|
| **Stem** | The question text |
| **Options** | A, B, C, D (or more) — edit the text of each |
| **Correct Answer** | Select which option is correct |
| **Explanation** | Why the correct answer is correct |
| **Subject** | The subject area (e.g. Biology, Physics) |
| **Topic** | A more specific topic within the subject |
| **Difficulty** | Easy, Medium, or Hard |
| **Tags** | Free-form labels for organization |
| **Category** | Broad classification |
| **Paper Info** | Source exam/paper details |

### AI Actions (Single Question)

When viewing a question, you can trigger AI actions:

- **Paraphrase Stem** — Rewrite the question in different words
- **Generate Explanation** — Create an explanation if one is missing
- **Improve Explanation** — Make an existing explanation clearer
- **Assess Difficulty** — Let AI evaluate and set the difficulty level

### Bulk AI Actions

Select multiple questions, then use the bulk action menu:

- **Paraphrase All** — Rewrite stems for all selected questions
- **Generate Explanations** — Add explanations to all selected
- **Assess Difficulty** — Auto-set difficulty for all selected

### Other Actions

- **Shuffle Options** — Randomize the order of A/B/C/D for selected questions
- **Delete** — Remove selected questions
- **Tag** — Add tags to selected questions
- **Change Status** — Set status (Draft/Review/Approved) for selected
- **Change Difficulty** — Set difficulty for selected

---

## 6. Integrity Center

The Integrity Center scans your dataset for quality issues and helps you fix them.

### What It Checks

| Issue Type | Description |
|-----------|-------------|
| **Empty Stem** | Question has no text |
| **Missing Answer** | No correct answer is set |
| **Missing Explanation** | No explanation provided |
| **Duplicate Options** | Two or more options have identical text |
| **Duplicate Questions** | Exact copies of another question |
| **Near-Duplicates** | Questions that are very similar but not identical |
| **Short Explanations** | Explanations that are too brief to be useful |

### Using the Integrity Center

1. Navigate to **Integrity Center** from the sidebar.
2. The scan runs automatically when you open the page, or click **"Recalculate"** to refresh.
3. Issues are listed with their type and the affected question.
4. Click any issue to jump to that question in the Question Bank.

### Filtering Issues

Use the filter dropdown to show only specific issue types (e.g. show only "Missing Explanation" issues).

### Auto-Fix

Click **"Auto-Fix"** to let the app automatically resolve simple issues:
- Removes exact duplicate questions
- Trims whitespace from stems and options
- Other safe, non-destructive fixes

> **Note:** Auto-Fix won't delete your data or change correct answers. It only fixes formatting and removes clear duplicates.

### Near-Duplicate Scan

Click **"Near-Duplicate Scan"** to find questions that are similar but not identical. The app uses text similarity algorithms to detect these. You can then decide to merge, keep, or delete them.

---

## 7. Exam Studio

The Exam Studio lets you build custom practice exams from your question bank.

### Creating a New Exam

1. Navigate to **Exam Studio** from the sidebar.
2. Click **"New Exam"** or start configuring directly.

### Configuration Options

| Setting | Description |
|---------|------------|
| **Exam Name** | Give your exam a title |
| **Question Count** | How many questions to include |
| **Subjects** | Filter questions by subject |
| **Difficulties** | Include only Easy, Medium, Hard, or a mix |
| **Source Files** | Only use questions from specific imported files |

### Advanced Options

| Option | Description |
|--------|------------|
| **Exclude Duplicates** | Skip duplicate questions |
| **Shuffle Questions** | Randomize question order |
| **Shuffle Options** | Randomize A/B/C/D order per question |
| **Timer** | Set a time limit (in minutes) |
| **Negative Marking** | Deduct marks for wrong answers |

### Generating and Starting

1. Configure your exam settings.
2. Click **"Generate Exam"** — the app selects questions matching your criteria.
3. Click **"Start Exam"** to enter full-screen exam mode.

---

## 8. Exam Session

The Exam Session is a distraction-free, full-screen exam interface.

### Navigation

- Use **"Next"** and **"Previous"** buttons to move between questions.
- Click a question number in the navigation panel to jump directly.
- Questions are colour-coded: unanswered, answered, flagged.

### Answering Questions

- Click an option (A/B/C/D) to select your answer.
- Click again to deselect.
- Your answers are saved automatically as you go.

### Flagging Questions

- Click the **flag icon** to mark a question for review later.
- Flagged questions appear highlighted in the navigation panel.

### Timer

If a time limit was set, a countdown timer is shown at the top. When time runs out, the exam auto-submits.

### Submitting

Click **"Submit Exam"** when you're ready. You'll be asked to confirm. After submission, you're taken to the results page.

---

## 9. Exam Results

After submitting an exam, you see your results immediately.

### Score Summary

| Metric | Description |
|--------|------------|
| **Correct** | Number of right answers |
| **Incorrect** | Number of wrong answers |
| **Unanswered** | Questions you didn't attempt |
| **Accuracy** | Percentage score |

### Reviewing Questions

Scroll through all questions to see:
- Your selected answer (highlighted in red if wrong, green if correct)
- The correct answer (highlighted in green)
- The explanation (if available)

> **Tip:** Use the results review to identify weak topics, then go back to the Question Bank to study those areas.

---

## 10. Knowledge Studio

The Knowledge Studio is a writing workspace where you create study materials and can convert them into MCQs.

### Creating Content

1. Navigate to **Knowledge Studio** from the sidebar.
2. Click **"New"** and choose a content type:
   - **Notes** — Quick study notes
   - **Blog** — Longer-form articles
   - **Article** — Formal write-ups
   - **Draft** — Work-in-progress content

3. Type in the editor. It supports **Markdown** formatting with a live preview.

### AI Writing Tools

Select text (or use the whole document) and choose an AI action:

| Tool | What it does |
|------|-------------|
| **Expand** | Adds more detail to your text |
| **Academic** | Rewrites in formal academic tone |
| **Simplify** | Makes complex text easier to understand |
| **Clarity** | Improves readability and flow |
| **Summarize** | Condenses text into key points |
| **Grammar** | Fixes grammar and spelling |
| **Keywords** | Extracts key terms from the text |
| **To Notes** | Converts text into bullet-point notes |
| **To Blog** | Rewrites as a blog-style article |
| **Generate MCQs** | Creates MCQ questions from the content |

### Version History

Every time you save, a version is recorded. You can:
- View past versions
- **Rollback** to any previous version with one click

### Other Features

- **Similarity Search** — Find other artifacts with similar content
- **Content Density** — Analytics showing word count, reading level, etc.
- **Reading Time** — Estimated time to read the artifact

---

## 11. Export Center

The Export Center lets you download your data in various formats.

### Export Profiles

| Profile | What's included |
|---------|----------------|
| **Clean** | Only essential fields: stem, options, answer, explanation |
| **Audit** | All fields including metadata, timestamps, source info |
| **Custom** | You choose exactly which fields to include |

### Export Formats

- **JSON** — Structured data, ideal for re-importing or integration
- **CSV** — Spreadsheet-compatible, one question per row

### Export Scope

- **Merged** — All questions in one file
- **Per-File** — Separate export files based on the original source file

### Custom JSON Schema Builder

1. Select the **Custom** profile.
2. Use the schema builder to **map source fields to custom names**. For example, rename `stem` to `question_text` in the output.
3. **Save** your custom schema for reuse.
4. See a **live preview** of the output before exporting.

### Encrypted Backup

1. Click **"Encrypted Backup"**.
2. Enter a **password** — this password will be needed to restore the backup.
3. The app creates an encrypted file containing your entire dataset.

### Dataset Bundle Export

Export a `.mcqbundle` file that includes a digital signature. Other MCQsMind users can import this bundle and verify its authenticity.

---

## 12. Settings

Navigate to **Settings** from the sidebar to configure the app.

### Appearance

- **Theme** — Choose from:
  - Light
  - Dark
  - System (follows your OS preference)
  - High Contrast Light
  - High Contrast Dark
  - True OLED Black (pure black for AMOLED screens)
- **Language** — Switch the app's interface language

### AI Providers

MCQsMind supports multiple AI providers for extraction, paraphrasing, and generation tasks.

#### Adding a Provider

1. Go to **Settings → AI Providers**.
2. Click **"Add Provider"**.
3. Select a provider:

| Provider | Notes |
|----------|-------|
| **Google Gemini** | Free tier available, good for general tasks |
| **Groq** | Very fast inference, free tier |
| **HuggingFace** | Open-source models |
| **OpenRouter** | Access to many models via one API key |
| **Vertex AI** | Google Cloud enterprise option |
| **Self-Hosted GPU** | Your own server (see Vultr guide) |

4. Enter your **API key**.
5. Set **priority** (which provider to try first).
6. Toggle **experimental mode** or **paid mode** if applicable.

#### Rotation Modes

- **Priority** — Always use the highest-priority provider; fall back to others if it fails
- **Round-Robin** — Distribute tasks evenly across providers
- **Random** — Pick a random provider each time

### AI Autonomy & Risk

Control how much the AI does on its own:

| Level | Description |
|-------|------------|
| **Assisted** | AI suggests changes; you approve each one |
| **Autonomous** | AI makes changes automatically for routine tasks |
| **Full Auto** | AI handles everything with minimal user input |

**Risk Tolerance** — Slider from conservative (fewer AI changes) to aggressive (AI takes more initiative).

### GPU Server Control

If you have a Vultr GPU server:

1. Enter your **Vultr API Key**.
2. Enter your **Instance ID**.
3. Use the budget sliders to set spending limits.

> 📖 See the [Vultr GPU Guide](./README_VULTR_GPU_GUIDE.md) for full setup instructions.

### AI Health Dashboard

Monitor your AI usage:

- **Job History** — Log of all AI tasks with status and duration
- **Routing Log** — Which provider handled each task
- **Feedback** — Rate AI outputs to improve routing
- **Budget Forecast** — Projected costs based on current usage

### Google Drive Sync

Back up your data to Google Drive:

1. Click **"Link Google Drive"** and authorize with your Google account.
2. **Push to Drive** — Upload your current data to Drive.
3. **Emergency Restore** — Download and restore from Drive if local data is lost.
4. **Disconnect** — Unlink your Google Drive account.

### Data Management

- **Database Size** — Shows how much local storage your data uses.
- **Clear Local Database** — ⚠️ Permanently deletes all local data. Use with caution.

### Growth Forecast

A projection chart showing how your dataset is expected to grow based on your import patterns.

---

## 13. Command Palette

The Command Palette is a quick-access launcher for navigating the app.

### Opening It

- **Mac:** Press `⌘ + K`
- **Windows/Linux:** Press `Ctrl + K`

### What You Can Do

- **Navigate** — Type a page name (e.g. "Dashboard", "Import") and press Enter to go there instantly.
- **Switch Datasets** — Type a dataset name to switch to it without opening the dropdown.

> **Tip:** The Command Palette is the fastest way to move around the app. Learn it and you'll save a lot of clicking.

---

## 14. Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `⌘/Ctrl + K` | Open Command Palette |
| `Ctrl + Enter` | Confirm / Generate (in Exam Builder) |
| `Esc` | Close dialogs, modals, and the Command Palette |

---

## 15. Tips & Best Practices

1. **One dataset per subject or exam** — Keep things organized. Create separate datasets for "Biology MDCAT", "Chemistry Finals", etc.

2. **Use AI extraction for PDFs** — Manual copy-paste works, but AI extraction from PDFs catches formatting that plain text misses.

3. **Run Integrity checks after large imports** — Every time you import 50+ questions, visit the Integrity Center and fix any issues before studying.

4. **Practice with timed exams** — Use the Exam Studio timer to simulate real exam conditions. It builds time-management skills.

5. **Export with the "Audit" profile** — When you want a complete backup with all metadata, use the Audit profile. Use "Clean" only when sharing with others.

6. **Back up to Google Drive** — Link your Drive in Settings and push backups regularly. If your browser data is cleared, you can restore.

7. **Use the Knowledge Studio to generate MCQs** — Write notes on a topic, then use the "Generate MCQs" AI tool to create questions directly from your notes.

8. **Check the AI Health Dashboard** — If AI tasks are failing, check the dashboard in Settings to see which providers are having issues and adjust priorities.

---

<p align="center"><em>MCQsMind — Built for learners, by learners.</em></p>
