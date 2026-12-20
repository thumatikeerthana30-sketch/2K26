import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import {
  generateResultPdfBuffer,
  isSmtpConfigured,
  sendResultEmailWithPdf,
} from './server/reportService';
import {
  EXAM_BRAND_TITLE,
  HOST_RESULT_EMAIL,
  type ResultReportPayload,
} from './src/types';
import set1AnswerKeyData from './server/data/set1AnswerKey.json';
import set2AnswerKeyData from './server/data/set2AnswerKey.json';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// ------------------------------------------------------------------
// Security & Session State (In-memory; never hardcoded passwords)
// ------------------------------------------------------------------
const SESSION_SECRET =
  process.env.HOST_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

interface StoredHostHash {
  salt: string;
  hash: string;
}

// Default salted scrypt digest configured for the host portal (overridden if HOST_PASSWORD env var is set)
const DEFAULT_HOST_HASH: StoredHostHash = {
  salt: 'afce235fe7ed548c3b4a0de31a772464',
  hash: 'd6473802a428159a172f22d410c5be8ffede5aebfa3c9e32eca17c4eb3985fe1ec9891327fa8dec370a019a9896e834836a62e22b3b8619a345f493d35d666a1',
};

let claimedHostHash: StoredHostHash | null = DEFAULT_HOST_HASH;
const revokedTokens = new Set<string>();

// Server-side cache of answer keys synced by the authenticated Host Portal
// so examinee submissions can be silently graded & emailed as PDF without
// ever sending answer keys or scores back to examinees.
interface CachedAnswerKey {
  setId: string;
  setName: string;
  totalQuestions: number;
  answers: Record<string, number>;
  updatedAtMs: number;
}
const answerKeyCache = new Map<string, CachedAnswerKey>();
const processedSubmissions = new Set<string>();

// Preload server-only predefined official answer keys (SET 1 & SET 2, 200 bits each)
const BUILTIN_KEYS: Record<string, CachedAnswerKey> = {
  [set1AnswerKeyData.setId]: {
    setId: set1AnswerKeyData.setId,
    setName: set1AnswerKeyData.setName,
    totalQuestions: set1AnswerKeyData.totalQuestions,
    answers: set1AnswerKeyData.answers as Record<string, number>,
    updatedAtMs: Date.now(),
  },
  [set2AnswerKeyData.setId]: {
    setId: set2AnswerKeyData.setId,
    setName: set2AnswerKeyData.setName,
    totalQuestions: set2AnswerKeyData.totalQuestions,
    answers: set2AnswerKeyData.answers as Record<string, number>,
    updatedAtMs: Date.now(),
  },
};

Object.values(BUILTIN_KEYS).forEach((entry) => {
  answerKeyCache.set(entry.setId, entry);
});

function hashPassword(password: string, salt?: string): StoredHostHash {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against dummy buffer to keep timing uniform
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyHostPassword(input: string): boolean {
  const envPassword = process.env.HOST_PASSWORD?.trim();
  if (envPassword) {
    return safeCompareStrings(input, envPassword);
  }
  if (claimedHostHash) {
    const candidate = crypto.scryptSync(input, claimedHostHash.salt, 64).toString('hex');
    return safeCompareStrings(candidate, claimedHostHash.hash);
  }
  return false;
}

function issueHostToken(): string {
  const payload = {
    role: 'host',
    jti: crypto.randomBytes(16).toString('hex'),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyHostToken(token: string | undefined): boolean {
  if (!token || revokedTokens.has(token)) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  if (!safeCompareStrings(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (parsed.role !== 'host' || typeof parsed.exp !== 'number') return false;
    return parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function requireHostAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!verifyHostToken(token)) {
    res.status(401).json({ error: 'Host authentication required.' });
    return;
  }
  next();
}

// ------------------------------------------------------------------
// Validation Schemas
// ------------------------------------------------------------------
const passwordSchema = z.object({
  password: z.string().min(4, 'Password must be at least 4 characters.').max(128),
});

const registerKeysSchema = z.object({
  keys: z
    .array(
      z.object({
        setId: z.string().min(1).max(128),
        setName: z.string().min(1).max(60),
        totalQuestions: z.number().int().min(1).max(500),
        answers: z.record(z.string(), z.number().int().min(0).max(5)),
      }),
    )
    .max(50),
});

const submitExamSchema = z.object({
  attemptId: z.string().min(1).max(128),
  candidateName: z.string().min(1).max(120),
  candidateEmail: z.string().email().max(200),
  setId: z.string().min(1).max(128),
  setName: z.string().min(1).max(60),
  examTitle: z.string().min(1).max(160).default(EXAM_BRAND_TITLE),
  totalQuestions: z.number().int().min(1).max(500),
  responses: z.record(z.string(), z.number().int().min(0).max(5)),
  skipped: z.array(z.number().int().min(1).max(500)).max(500),
  visited: z.array(z.number().int().min(1).max(500)).max(500),
  timeTakenSeconds: z.number().min(0).max(86400),
  extraMinutes: z.number().min(0).max(300).default(0),
  autoSubmitted: z.boolean().default(false),
  startedAtMs: z.number().positive(),
  submittedAtMs: z.number().positive(),
});

const resultReportSchema = z.object({
  attemptId: z.string().min(1).max(128),
  candidateName: z.string().min(1).max(120),
  candidateEmail: z.string().email().max(200),
  setId: z.string().min(1).max(128),
  setName: z.string().min(1).max(60),
  examTitle: z.string().min(1).max(160),
  totalQuestions: z.number().int().min(1).max(500),
  attemptedCount: z.number().int().min(0).max(500),
  skippedCount: z.number().int().min(0).max(500),
  notVisitedCount: z.number().int().min(0).max(500),
  rightCount: z.number().int().min(0).max(500).nullable(),
  wrongCount: z.number().int().min(0).max(500).nullable(),
  score: z.number().min(0).max(5000).nullable(),
  maxScore: z.number().min(1).max(5000),
  percentage: z.number().min(0).max(100).nullable(),
  timeTakenSeconds: z.number().min(0).max(86400),
  extraMinutes: z.number().min(0).max(300),
  autoSubmitted: z.boolean(),
  startedAtMs: z.number().positive(),
  submittedAtMs: z.number().nonnegative(),
  graded: z.boolean(),
  breakdown: z
    .array(
      z.object({
        number: z.number().int().min(1).max(500),
        selectedIndex: z.number().int().min(0).max(5).nullable(),
        correctIndex: z.number().int().min(0).max(5).nullable(),
        status: z.enum(['right', 'wrong', 'skipped', 'unanswered']),
      }),
    )
    .max(500)
    .optional(),
});

// ------------------------------------------------------------------
// Express App
// ------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// Health endpoint for Render.com
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'shilohu-prayer-hall-grand-test',
    smtpConfigured: isSmtpConfigured(),
    hostPasswordConfigured: Boolean(process.env.HOST_PASSWORD?.trim() || claimedHostHash),
  });
});

// Host setup status
app.get('/api/host/status', (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const envConfigured = Boolean(process.env.HOST_PASSWORD?.trim());
  res.json({
    passwordConfigured: envConfigured || Boolean(claimedHostHash),
    needsFirstRunSetup: false,
    authenticated: verifyHostToken(token),
    smtpConfigured: isSmtpConfigured(),
    resultEmail: process.env.HOST_RESULT_EMAIL || HOST_RESULT_EMAIL,
    cachedAnswerKeyCount: answerKeyCache.size,
  });
});

// One-time host password bootstrap (only when HOST_PASSWORD env var is unset)
app.post('/api/host/claim-password', (req, res) => {
  if (process.env.HOST_PASSWORD?.trim()) {
    res.status(409).json({
      error: 'Host password is already configured via server environment.',
    });
    return;
  }
  if (claimedHostHash) {
    res.status(409).json({
      error: 'Host password has already been claimed on this server session.',
    });
    return;
  }
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password.' });
    return;
  }
  claimedHostHash = hashPassword(parsed.data.password);
  const token = issueHostToken();
  res.json({ ok: true, token });
});

// Host login
app.post('/api/host/login', (req, res) => {
  const envConfigured = Boolean(process.env.HOST_PASSWORD?.trim());
  if (!envConfigured && !claimedHostHash) {
    res.status(412).json({
      error: 'No host password configured yet. Please complete first-run host password setup.',
      needsFirstRunSetup: true,
    });
    return;
  }
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid host password.' });
    return;
  }
  if (!verifyHostPassword(parsed.data.password)) {
    res.status(401).json({ error: 'Incorrect host password. Please try again.' });
    return;
  }
  const token = issueHostToken();
  res.json({ ok: true, token });
});

app.post('/api/host/logout', (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token) revokedTokens.add(token);
  res.json({ ok: true });
});

// Sync answer keys into server memory (Host Bearer auth required)
app.post('/api/host/register-keys', requireHostAuth, (req, res) => {
  const parsed = registerKeysSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid answer key payload.' });
    return;
  }
  for (const key of parsed.data.keys) {
    answerKeyCache.set(key.setId, {
      ...key,
      updatedAtMs: Date.now(),
    });
  }
  res.json({ ok: true, count: answerKeyCache.size });
});

// Provide server-only predefined answer keys (SET 1, SET 2) to authenticated Host
app.get('/api/host/builtin-sets/:setId/key', requireHostAuth, (req, res) => {
  const entry = BUILTIN_KEYS[req.params.setId];
  if (!entry) {
    res.status(404).json({ error: 'Built-in answer key not found.' });
    return;
  }
  res.json({
    setId: entry.setId,
    setName: entry.setName,
    totalQuestions: entry.totalQuestions,
    answers: entry.answers,
  });
});

// Send a test PDF email to verify SMTP / Gmail App Password configuration
app.post('/api/host/send-test-email', requireHostAuth, async (_req, res) => {
  const now = Date.now();
  const sampleReport: ResultReportPayload = {
    attemptId: `TEST_${now}`,
    candidateName: 'Test Verification',
    candidateEmail: process.env.HOST_RESULT_EMAIL || HOST_RESULT_EMAIL,
    setId: 'set_1',
    setName: 'SET 1 (Test)',
    examTitle: EXAM_BRAND_TITLE,
    totalQuestions: 200,
    attemptedCount: 200,
    skippedCount: 0,
    notVisitedCount: 0,
    rightCount: 200,
    wrongCount: 0,
    score: 200,
    maxScore: 200,
    percentage: 100,
    timeTakenSeconds: 60,
    extraMinutes: 0,
    autoSubmitted: false,
    startedAtMs: now - 60000,
    submittedAtMs: now,
    graded: true,
  };
  try {
    const buffer = await generateResultPdfBuffer(sampleReport);
    const result = await sendResultEmailWithPdf(sampleReport, buffer);
    res.json(result);
  } catch (err) {
    res.status(500).json({
      sent: false,
      status: 'failed',
      error: err instanceof Error ? err.message : 'Test email failed.',
    });
  }
});

// Download official PDF result report (Host Bearer auth required)
app.post('/api/host/result-pdf', requireHostAuth, async (req, res) => {
  const parsed = resultReportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid report payload.' });
    return;
  }
  try {
    const buffer = await generateResultPdfBuffer(parsed.data as ResultReportPayload);
    const safeName = parsed.data.candidateName.replace(/[^a-zA-Z0-9]+/g, '_');
    const safeSet = parsed.data.setName.replace(/[^a-zA-Z0-9]+/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Shilohu_Result_${safeName}_${safeSet}.pdf"`,
    );
    res.send(buffer);
  } catch (err) {
    console.error('PDF generation error:', err);
    res.status(500).json({ error: 'Failed to generate PDF report.' });
  }
});

// Send/resend official PDF result email to pauljalli25@gmail.com (Host Bearer auth required)
app.post('/api/host/send-result-email', requireHostAuth, async (req, res) => {
  const parsed = resultReportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid report payload.' });
    return;
  }
  try {
    const buffer = await generateResultPdfBuffer(parsed.data as ResultReportPayload);
    const result = await sendResultEmailWithPdf(parsed.data as ResultReportPayload, buffer);
    res.json(result);
  } catch (err) {
    console.error('Send result email error:', err);
    res.status(500).json({ sent: false, status: 'failed', error: 'Failed to send email.' });
  }
});

// Examinee submission endpoint:
// Silently grades (if host synced answer keys), generates PDF, emails pauljalli25@gmail.com.
// NEVER returns scores, right/wrong counts, or answer keys to the examinee.
app.post('/api/exam/submit', async (req, res) => {
  const parsed = submitExamSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid submission data.' });
    return;
  }

  const data = parsed.data;
  if (processedSubmissions.has(data.attemptId)) {
    res.json({
      ok: true,
      message: 'Congratulations! Your exam has already been submitted successfully.',
    });
    return;
  }
  processedSubmissions.add(data.attemptId);

  const visitedSet = new Set(data.visited);
  const skippedSet = new Set(data.skipped);
  const attemptedCount = Object.keys(data.responses).length;
  const skippedCount = skippedSet.size;
  const notVisitedCount = Math.max(0, data.totalQuestions - visitedSet.size);

  const cachedKey = answerKeyCache.get(data.setId);
  let rightCount: number | null = null;
  let wrongCount: number | null = null;
  let score: number | null = null;
  let percentage: number | null = null;
  let graded = false;
  const breakdown: ResultReportPayload['breakdown'] = [];

  if (cachedKey) {
    let right = 0;
    let wrong = 0;
    for (let qNum = 1; qNum <= data.totalQuestions; qNum++) {
      const k = String(qNum);
      const selected = Object.prototype.hasOwnProperty.call(data.responses, k)
        ? data.responses[k]
        : null;
      const correct = Object.prototype.hasOwnProperty.call(cachedKey.answers, k)
        ? cachedKey.answers[k]
        : null;

      if (selected !== null && correct !== null) {
        if (selected === correct) {
          right++;
          breakdown.push({ number: qNum, selectedIndex: selected, correctIndex: correct, status: 'right' });
        } else {
          wrong++;
          breakdown.push({ number: qNum, selectedIndex: selected, correctIndex: correct, status: 'wrong' });
        }
      } else if (skippedSet.has(qNum)) {
        breakdown.push({ number: qNum, selectedIndex: null, correctIndex: correct, status: 'skipped' });
      } else {
        breakdown.push({ number: qNum, selectedIndex: selected, correctIndex: correct, status: 'unanswered' });
      }
    }
    rightCount = right;
    wrongCount = wrong;
    score = right; // 1 mark per bit
    percentage = data.totalQuestions > 0 ? (right / data.totalQuestions) * 100 : 0;
    graded = true;
  }

  const report: ResultReportPayload = {
    attemptId: data.attemptId,
    candidateName: data.candidateName,
    candidateEmail: data.candidateEmail,
    setId: data.setId,
    setName: data.setName,
    examTitle: data.examTitle,
    totalQuestions: data.totalQuestions,
    attemptedCount,
    skippedCount,
    notVisitedCount,
    rightCount,
    wrongCount,
    score,
    maxScore: data.totalQuestions,
    percentage,
    timeTakenSeconds: data.timeTakenSeconds,
    extraMinutes: data.extraMinutes,
    autoSubmitted: data.autoSubmitted,
    startedAtMs: data.startedAtMs,
    submittedAtMs: data.submittedAtMs,
    graded,
    breakdown: graded ? breakdown : undefined,
  };

  // Deliver PDF report asynchronously so examinee transitions smoothly without waiting on SMTP
  setImmediate(async () => {
    try {
      const buffer = await generateResultPdfBuffer(report);
      const emailRes = await sendResultEmailWithPdf(report, buffer);
      if (emailRes.sent) {
        console.log(
          `[email] Sent PDF report for ${data.candidateName} (${data.setName}) to ${process.env.HOST_RESULT_EMAIL || HOST_RESULT_EMAIL}`,
        );
      } else if (emailRes.status === 'not_configured') {
        console.warn(
          `[email] Skipped PDF email for ${data.candidateName} (${data.setName}): SMTP_USER/SMTP_PASS not configured. Set both in Secrets / Render env vars.`,
        );
      } else {
        console.error(
          `[email] Failed PDF email for ${data.candidateName} (${data.setName}): ${emailRes.error || 'Unknown SMTP error'}`,
        );
        processedSubmissions.delete(data.attemptId);
      }
    } catch (err) {
      console.error('Background result PDF/email error:', err);
      processedSubmissions.delete(data.attemptId);
    }
  });

  res.json({
    ok: true,
    message: 'Congratulations! Your exam has been submitted successfully.',
  });
});

// ------------------------------------------------------------------
// Static / Vite Integration
// ------------------------------------------------------------------
async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, '../dist');
    const localDistDir = path.resolve(__dirname, 'dist');
    const staticRoot = fs.existsSync(distDir) ? distDir : localDistDir;

    app.use(express.static(staticRoot));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(staticRoot, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Shilohu Exam Portal server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
