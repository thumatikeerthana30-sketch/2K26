# 2K26 Shilohu Prayer Hall Grand Test — Deployment Guide (GitHub + Render)

This full-stack application includes:
- **Examinee Portal (`/`)**: Gmail login, name entry, exam set selection, Telugu objective exam (50 bits per section up to 200 bits), 1 hour 20 minute countdown timer with refresh persistence, skip/visited/attempted palette, auto-submit, and Congratulations screen (results hidden from examinees).
- **Separate Host Control Portal (`/host`)**: Password-protected dashboard for live monitoring, live time extension (`+5m`, `+10m`, `+15m`, or custom minutes synced instantly to examinees), Word (`.docx`) Telugu paper upload with answer key isolation, automatic grading, CSV export, PDF download, and email delivery to `pauljalli25@gmail.com`.

## 1. Push to GitHub
Connect this repository to GitHub (or use the GitHub button in AI Studio) and push the project.

## 2. Deploy on Render.com
1. Create a new **Web Service** on [Render](https://render.com) connected to your GitHub repository (or select **Blueprint** to auto-import `render.yaml`).
2. Render settings:
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
3. Add these **Environment Variables** in Render:
   - `NODE_ENV` = `production`
   - `HOST_PASSWORD` = your chosen host password (e.g. `paul1810`)
   - `HOST_SESSION_SECRET` = any random 32+ character string
   - `HOST_RESULT_EMAIL` = `pauljalli25@gmail.com`
   - `SMTP_HOST` = `smtp.gmail.com`
   - `SMTP_PORT` = `465`
   - `SMTP_SECURE` = `true`
   - `SMTP_USER` = Gmail address sending the PDF report
   - `SMTP_PASS` = 16-character **Gmail App Password** (from Google Account -> Security -> 2-Step Verification -> App passwords)

## 3. Authorize Render Domain in Firebase Authentication
1. Open the Firebase Console for project `gen-lang-client-0547173399`.
2. Go to **Authentication -> Settings -> Authorized domains**.
3. Add your Render domain (for example `shilohu-prayer-hall-grand-test.onrender.com`).

## 4. Word Document (`.docx`) Format for Telugu Questions
Your `.docx` file can use any of these formats:
```text
1. పరిశుద్ధ గ్రంథమైన బైబిలులో మొదటి పుస్తకం ఏది?
A) ఆదికాండము
B) నిర్గమకాండము
C) లేవీయకాండము
D) సంఖ్యాకాండము
Answer: A
```
You can also put an **ANSWER KEY** table/list at the end of the Word document (e.g. `1. A  2. B  3. C`), bold the correct option in Word, or upload a separate Answer Key file inside `/host`.
