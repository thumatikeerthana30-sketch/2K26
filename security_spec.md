# Security Specification — 2K26 Shilohu Prayer Hall Grand Test

## 1. Data Invariants
1. Answer keys (`/examAnswerKeys/{setId}`) are strictly readable and writable by verified Host/Admin accounts only. Examinees can never read correct answers.
2. Graded results (`/examResults/{attemptId}`) are strictly readable and writable by verified Host/Admin accounts only. Examinees can never view their score, right count, or wrong count.
3. Exam attempts (`/examAttempts/{attemptId}`) must belong to the authenticated caller (`userId == request.auth.uid`) and reference an existing active exam set (`exists(/databases/.../examSets/{setId})`).
4. Examinees cannot modify `extraMinutes`, `endsAtMs`, `startedAtMs`, `emailSent`, `userId`, `userEmail`, `setId`, `setName`, `examTitle`, `totalQuestions`, `durationMinutes`, or `createdAt`.
5. Once an attempt status reaches a terminal state (`submitted` or `time_up`), examinees cannot perform any further updates.
6. Only verified Admins/Hosts can create/update/delete `/examSets`, `/examSets/{setId}/chunks`, `/examAnswerKeys`, and `/examResults`, or extend `extraMinutes` and `endsAtMs` on an active `/examAttempts/{attemptId}`.
7. List queries on `/examAttempts` strictly evaluate `resource.data.userId == request.auth.uid || isAdmin()` so no examinee can scrape other candidates' emails or progress.

## 2. Adversarial "Dirty Dozen" Payloads (All Rejected with PERMISSION_DENIED)
1. Examinee attempts `get` on `/examAnswerKeys/set_a`.
2. Examinee attempts `get` or `list` on `/examResults`.
3. Examinee creates `/examAttempts/att_1` with `userId` set to another user's UID.
4. Examinee creates `/examAttempts/att_2` with `extraMinutes: 999` (non-zero on create).
5. Examinee updates `/examAttempts/att_1` to set `endsAtMs` forward (self-extending timer).
6. Examinee updates `/examAttempts/att_1` after `status == 'submitted'` (post-submit tampering).
7. Examinee updates `/examAttempts/att_1` adding ghost field `score: 200` (shadow update).
8. Examinee runs unfiltered `list` on `/examAttempts` without `where('userId', '==', uid)`.
9. Unverified admin email spoof (`email: 'pauljalli25@gmail.com', email_verified: false`) reading `/examResults`.
10. Document ID poisoning: creating `/examSets/` with 1,500-char invalid ID containing spaces/symbols.
11. Examinee creates `/examAttempts/att_3` referencing a nonexistent `setId: 'fake_set'`.
12. Examinee creates `/examAttempts/att_4` with forged `createdAt` timestamp not equal to `request.time`.
