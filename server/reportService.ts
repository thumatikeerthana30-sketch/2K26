import PDFDocument from 'pdfkit';
import nodemailer from 'nodemailer';
import {
  EXAM_BRAND_TITLE,
  HOST_RESULT_EMAIL,
  formatDurationReadable,
  formatIST,
  optionLabel,
  type ResultReportPayload,
} from '../src/types';

function safeText(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return String(val);
}

export function generateResultPdfBuffer(report: ResultReportPayload): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 42,
        info: {
          Title: `${report.examTitle || EXAM_BRAND_TITLE} - Result Sheet - ${report.candidateName}`,
          Author: 'Shilohu Prayer Hall Exam Portal',
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const leftX = doc.page.margins.left;

      // Header Banner (Royal Blue matching Shilohu Prayer Hall walls)
      doc.rect(leftX, 38, pageWidth, 74).fill('#0B4F9C');
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(15)
        .text(report.examTitle || EXAM_BRAND_TITLE, leftX + 18, 52, {
          width: pageWidth - 36,
          align: 'center',
        });
      doc
        .fillColor('#DBEAFE')
        .font('Helvetica')
        .fontSize(10)
        .text('OFFICIAL CANDIDATE EXAMINATION RESULT REPORT', leftX + 18, 76, {
          width: pageWidth - 36,
          align: 'center',
        });
      doc
        .fillColor('#BFDBFE')
        .fontSize(8.5)
        .text(`Report Generated: ${formatIST(Date.now())}`, leftX + 18, 92, {
          width: pageWidth - 36,
          align: 'center',
        });

      // Candidate Details Section
      let y = 132;
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text('Candidate Information', leftX, y);
      y += 18;
      doc.moveTo(leftX, y).lineTo(leftX + pageWidth, y).lineWidth(1).strokeColor('#CBD5E1').stroke();
      y += 10;

      const infoRows: Array<[string, string]> = [
        ['Candidate Name', safeText(report.candidateName)],
        ['Gmail Address', safeText(report.candidateEmail)],
        ['Exam Paper / Set', safeText(report.setName)],
        ['Submission Mode', report.autoSubmitted ? 'Auto-Submitted (Time Expired)' : 'Manual Submit'],
        ['Exam Started At', formatIST(report.startedAtMs)],
        ['Exam Submitted At', formatIST(report.submittedAtMs)],
        [
          'Time Taken',
          `${formatDurationReadable(report.timeTakenSeconds)}${
            report.extraMinutes > 0 ? `  (Host extended +${report.extraMinutes} min)` : ''
          }`,
        ],
        ['Attempt Reference', safeText(report.attemptId)],
      ];

      infoRows.forEach(([label, value], idx) => {
        if (idx % 2 === 0) {
          doc.rect(leftX, y - 3, pageWidth, 21).fill('#F8FAFC');
        }
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(9.5).text(label, leftX + 10, y + 2, {
          width: 155,
        });
        doc.fillColor('#0F172A').font('Helvetica').fontSize(9.5).text(value, leftX + 172, y + 2, {
          width: pageWidth - 182,
        });
        y += 21;
      });

      y += 16;

      // Score & Summary Metrics Box
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text('Performance Summary', leftX, y);
      y += 18;
      doc.moveTo(leftX, y).lineTo(leftX + pageWidth, y).lineWidth(1).strokeColor('#CBD5E1').stroke();
      y += 12;

      const statGap = 10;
      const boxW = (pageWidth - statGap * 3) / 4;
      const boxH = 56;

      const drawStatBox = (
        x: number,
        top: number,
        label: string,
        val: string,
        bg: string,
        border: string,
        textColor: string,
      ) => {
        doc.roundedRect(x, top, boxW, boxH, 5).fillAndStroke(bg, border);
        doc
          .fillColor('#475569')
          .font('Helvetica-Bold')
          .fontSize(8)
          .text(label.toUpperCase(), x + 8, top + 10, { width: boxW - 16, align: 'center' });
        doc
          .fillColor(textColor)
          .font('Helvetica-Bold')
          .fontSize(16)
          .text(val, x + 8, top + 25, { width: boxW - 16, align: 'center' });
      };

      drawStatBox(
        leftX,
        y,
        'Total Bits',
        String(report.totalQuestions),
        '#F8FAFC',
        '#CBD5E1',
        '#0F172A',
      );
      drawStatBox(
        leftX + (boxW + statGap),
        y,
        'Attempted',
        String(report.attemptedCount),
        '#EFF6FF',
        '#BFDBFE',
        '#1D4ED8',
      );
      drawStatBox(
        leftX + (boxW + statGap) * 2,
        y,
        'Skipped',
        String(report.skippedCount),
        '#FFFBEB',
        '#FDE68A',
        '#B45309',
      );
      drawStatBox(
        leftX + (boxW + statGap) * 3,
        y,
        'Not Visited',
        String(report.notVisitedCount),
        '#F1F5F9',
        '#CBD5E1',
        '#334155',
      );

      y += boxH + 12;

      drawStatBox(
        leftX,
        y,
        'Right Answers',
        report.graded && report.rightCount !== null ? String(report.rightCount) : 'Pending',
        '#ECFDF5',
        '#A7F3D0',
        '#047857',
      );
      drawStatBox(
        leftX + (boxW + statGap),
        y,
        'Wrong Answers',
        report.graded && report.wrongCount !== null ? String(report.wrongCount) : 'Pending',
        '#FEF2F2',
        '#FECACA',
        '#B91C1C',
      );
      drawStatBox(
        leftX + (boxW + statGap) * 2,
        y,
        'Marks Score',
        report.graded && report.score !== null ? `${report.score} / ${report.maxScore}` : 'Pending',
        '#EFF6FF',
        '#93C5FD',
        '#0B4F9C',
      );
      drawStatBox(
        leftX + (boxW + statGap) * 3,
        y,
        'Percentage',
        report.graded && report.percentage !== null ? `${report.percentage.toFixed(1)}%` : 'Pending',
        '#F8FAFC',
        '#CBD5E1',
        '#0F172A',
      );

      y += boxH + 20;

      if (!report.graded) {
        doc
          .roundedRect(leftX, y, pageWidth, 40, 4)
          .fillAndStroke('#FFFBEB', '#FCD34D');
        doc
          .fillColor('#92400E')
          .font('Helvetica')
          .fontSize(9)
          .text(
            'Note: Answer key grading will complete automatically when the host opens the Host Portal (/host). You can then download or resend the graded PDF with right/wrong counts.',
            leftX + 12,
            y + 9,
            { width: pageWidth - 24 },
          );
        y += 54;
      }

      // Detailed Answer Grid (compact matrix for up to 200 bits)
      if (report.breakdown && report.breakdown.length > 0) {
        doc
          .fillColor('#0F172A')
          .font('Helvetica-Bold')
          .fontSize(10.5)
          .text('Question-by-Question Response Matrix', leftX, y);
        y += 16;
        doc.moveTo(leftX, y).lineTo(leftX + pageWidth, y).lineWidth(0.75).strokeColor('#CBD5E1').stroke();
        y += 8;

        const cols = 5;
        const cellW = pageWidth / cols;
        const cellH = 16;

        doc.fontSize(7.3);

        for (let i = 0; i < report.breakdown.length; i++) {
          const item = report.breakdown[i];
          const col = i % cols;
          const x = leftX + col * cellW;

          if (y + cellH > doc.page.height - 52) {
            doc.addPage();
            y = 42;
            doc
              .fillColor('#475569')
              .font('Helvetica-Bold')
              .fontSize(8.5)
              .text(`${report.candidateName} (${report.setName}) — Response Matrix (cont.)`, leftX, y);
            y += 16;
          }

          let badgeColor = '#64748B';
          let mark = '-';
          if (item.status === 'right') {
            badgeColor = '#047857';
            mark = 'OK';
          } else if (item.status === 'wrong') {
            badgeColor = '#B91C1C';
            mark = 'X';
          } else if (item.status === 'skipped') {
            badgeColor = '#B45309';
            mark = 'SKIP';
          }

          const sel = item.selectedIndex !== null ? optionLabel(item.selectedIndex) : '-';
          const cor = item.correctIndex !== null ? optionLabel(item.correctIndex) : '?';

          if (Math.floor(i / cols) % 2 === 0) {
            doc.rect(x, y, cellW - 2, cellH).fill('#F8FAFC');
          }

          doc.fillColor('#0F172A').font('Helvetica-Bold').text(`Q${item.number}:`, x + 4, y + 4, {
            width: 26,
            lineBreak: false,
          });
          doc.fillColor('#334155').font('Helvetica').text(`${sel}/${cor}`, x + 31, y + 4, {
            width: 34,
            lineBreak: false,
          });
          doc.fillColor(badgeColor).font('Helvetica-Bold').text(mark, x + 65, y + 4, {
            width: 32,
            lineBreak: false,
          });

          if (col === cols - 1 || i === report.breakdown.length - 1) {
            y += cellH;
          }
        }
      }

      // Footer
      const footerY = doc.page.height - 34;
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(8)
        .text(
          `Confidential — Host Copy Only (${HOST_RESULT_EMAIL}). Not disclosed to examinees.`,
          leftX,
          footerY,
          { width: pageWidth, align: 'center' },
        );

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendResultEmailWithPdf(
  report: ResultReportPayload,
  pdfBuffer: Buffer,
): Promise<{ sent: boolean; status: 'sent' | 'not_configured' | 'failed'; error?: string }> {
  const hostEmail = process.env.HOST_RESULT_EMAIL || HOST_RESULT_EMAIL;
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();

  if (!user || !pass) {
    return {
      sent: false,
      status: 'not_configured',
      error: 'SMTP credentials (SMTP_USER / SMTP_PASS) are not configured on the server.',
    };
  }

  const host = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  const fromAddress = process.env.SMTP_FROM?.trim() || `"Shilohu Exam Portal" <${user}>`;

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
    });

    const safeFileName = `Shilohu_Result_${report.candidateName.replace(/[^a-zA-Z0-9]+/g, '_')}_${report.setName.replace(/[^a-zA-Z0-9]+/g, '_')}.pdf`;

    const summaryLines = [
      `Exam: ${report.examTitle || EXAM_BRAND_TITLE}`,
      `Candidate Name: ${report.candidateName}`,
      `Gmail: ${report.candidateEmail}`,
      `Set Name: ${report.setName}`,
      `Total Bits: ${report.totalQuestions}`,
      `Attempted: ${report.attemptedCount}`,
      `Skipped: ${report.skippedCount}`,
      `Not Visited: ${report.notVisitedCount}`,
      report.graded && report.rightCount !== null
        ? `Right: ${report.rightCount} | Wrong: ${report.wrongCount} | Score: ${report.score} / ${report.maxScore} (${report.percentage?.toFixed(1)}%)`
        : 'Right / Wrong / Score: Pending host grading sync (/host)',
      `Time Taken: ${formatDurationReadable(report.timeTakenSeconds)}${
        report.extraMinutes > 0 ? ` (Host extended +${report.extraMinutes} min)` : ''
      }`,
      `Submitted At: ${formatIST(report.submittedAtMs)}`,
      `Mode: ${report.autoSubmitted ? 'Auto-Submitted (Time Expired)' : 'Manual Submit'}`,
    ];

    await transporter.sendMail({
      from: fromAddress,
      to: hostEmail,
      subject: `[Exam Result] ${report.candidateName} — ${report.setName} (${report.examTitle || EXAM_BRAND_TITLE})`,
      text: summaryLines.join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #0f172a; max-width: 600px;">
          <div style="background:#0B4F9C; color:#ffffff; padding:16px 20px; border-radius:6px 6px 0 0;">
            <h2 style="margin:0; font-size:18px;">${escapeHtml(report.examTitle || EXAM_BRAND_TITLE)}</h2>
            <p style="margin:4px 0 0; font-size:12px; color:#dbeafe;">Official Exam Submission Report (Host Copy)</p>
          </div>
          <div style="border:1px solid #cbd5e1; border-top:none; padding:18px 20px; border-radius:0 0 6px 6px;">
            <table style="width:100%; border-collapse:collapse; font-size:14px;">
              <tr><td style="padding:6px 0; color:#475569; width:160px;"><strong>Candidate Name</strong></td><td style="padding:6px 0;">${escapeHtml(report.candidateName)}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Gmail</strong></td><td style="padding:6px 0;">${escapeHtml(report.candidateEmail)}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Exam Set</strong></td><td style="padding:6px 0;">${escapeHtml(report.setName)}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Attempted</strong></td><td style="padding:6px 0;">${report.attemptedCount} / ${report.totalQuestions}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Skipped</strong></td><td style="padding:6px 0;">${report.skippedCount}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Not Visited</strong></td><td style="padding:6px 0;">${report.notVisitedCount}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Right / Wrong</strong></td><td style="padding:6px 0;">${
                report.graded && report.rightCount !== null
                  ? `<span style="color:#047857; font-weight:bold;">${report.rightCount} Right</span> &nbsp;/&nbsp; <span style="color:#b91c1c; font-weight:bold;">${report.wrongCount} Wrong</span>`
                  : 'Pending host grading sync'
              }</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Final Score</strong></td><td style="padding:6px 0; font-weight:bold; color:#0B4F9C;">${
                report.graded && report.score !== null
                  ? `${report.score} / ${report.maxScore} (${report.percentage?.toFixed(1)}%)`
                  : 'Pending'
              }</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Time Taken</strong></td><td style="padding:6px 0;">${escapeHtml(formatDurationReadable(report.timeTakenSeconds))}${
                report.extraMinutes > 0 ? ` (+${report.extraMinutes}m extended)` : ''
              }</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Submitted At</strong></td><td style="padding:6px 0;">${escapeHtml(formatIST(report.submittedAtMs))}</td></tr>
              <tr><td style="padding:6px 0; color:#475569;"><strong>Submission Mode</strong></td><td style="padding:6px 0;">${report.autoSubmitted ? 'Auto-Submitted (Time Expired)' : 'Manual Submit'}</td></tr>
            </table>
            <p style="margin:16px 0 0; font-size:12px; color:#64748b;">
              The full official PDF report with the question-by-question response matrix is attached.
            </p>
          </div>
        </div>
      `,
      attachments: [
        {
          filename: safeFileName,
          content: pdfBuffer,
          contentType: 'application/pdf',
        },
      ],
    });

    return { sent: true, status: 'sent' };
  } catch (err) {
    console.error('Email delivery failed:', err);
    return {
      sent: false,
      status: 'failed',
      error: err instanceof Error ? err.message : 'Unknown SMTP error',
    };
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
