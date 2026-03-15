# Vertex AI Setup Guide

Follow these simple steps to enable the **Premium Tier** using Google Cloud Vertex AI in your application.

## Step 1: Google Cloud Project Setup

1.  **Create/Select a Project**: Go to the [Google Cloud Console](https://console.cloud.google.com/).
2.  **Enable Vertex AI API**:
    - Search for "Vertex AI" in the search bar.
    - Click **Enable All Recommended APIs**.
3.  **Note your Project ID**: Look at the top bar or Dashboard to find your `Project ID` (e.g., `my-mcq-project-123`).
4.  **Choose a Location**: Use `us-central1` (default) or another supported region (e.g., `asia-southeast1`).

---

## Step 2: Generate an Access Token

Vertex AI requires an **OAuth Access Token** instead of a static API key for security.

1.  **Install Google Cloud CLI**: If you don't have it, [install gcloud](https://cloud.google.com/sdk/docs/install).
2.  **Login**: Open your terminal and run:
    ```bash
    gcloud auth login
    ```
3.  **Set Project**:
    ```bash
    gcloud config set project YOUR_PROJECT_ID
    ```
4.  **Get Token**: Run this command to get your temporary token:
    ```bash
    gcloud auth print-access-token
    ```
    > [!IMPORTANT]
    > This token is usually valid for **1 hour**. You will need to generate a new one and update it in the app settings when it expires.

---

## Step 3: Configure the App

1.  Open the **Settings** page in the application.
2.  Click **Add Provider**.
3.  Fill in the details:
    - **Platform**: Select `Vertex AI (Premium Tier)`.
    - **Model Name**: Use `gemini-1.5-pro` or `gemini-1.5-flash`.
    - **GCP Project ID**: Paste your Project ID.
    - **GCP Location**: Paste your location (e.g., `us-central1`).
    - **API Key**: Paste the **Access Token** you generated in Step 2.
4.  Click **Add Provider**.

---

## Step 4: Enable and Use

1.  **Enable Paid Mode**: In Settings, find the "Paid Mode" toggle and turn it **ON**.
2.  **Set Overrides (Optional)**: If you want to use Vertex AI for specific tasks (like Generating MCQs), select your new Vertex provider in the **Explicit Task Routing Overrides** section.
3.  **Active Premium**: Now, when you perform tasks, the app will prioritize Vertex AI for high-quality processing!

---

## Troubleshooting

- **401/403 Error**: Your Access Token has likely expired. Generate a new one using `gcloud auth print-access-token` and update it in the provider settings.
- **404 Error**: Double-check your Project ID and Location in the provider settings.
