import User from "../models/User.js";

const DEFAULT_FROM_NAME = "ExamCompass";
const RESEND_ENDPOINT = "https://api.resend.com/emails";

function senderConfig(input = {}) {
  // Prefer the explicit deployment setting. Legacy From values are accepted
  // as a fallback so existing route payloads remain compatible.
  const email = String(
    process.env.RESEND_FROM_EMAIL || input.from || input.From || ""
  ).trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("RESEND_FROM_EMAIL is not configured with a valid sender address.");
  }
  const name = String(process.env.RESEND_FROM_NAME || DEFAULT_FROM_NAME).trim();
  return `${name} <${email}>`;
}

function normalizeRecipients(rawTo) {
  const list = Array.isArray(rawTo) ? rawTo : String(rawTo || "").split(",");
  return list
    .map(item => typeof item === "string" ? item.trim() : String(item?.email || "").trim())
    .filter(Boolean);
}

/**
 * Send a transactional email through Resend's REST API.
 * Supports both {to, subject, html, text} and the legacy
 * {To, Subject, HtmlBody, TextBody, From} fields used by existing routes.
 */
export async function sendEmail(input = {}) {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) throw new Error("RESEND_API_KEY is not configured.");

  const recipients = normalizeRecipients(input.to ?? input.To);
  if (!recipients.length) throw new Error("A valid email recipient is required.");

  const subject = String(input.subject ?? input.Subject ?? "").trim();
  const html = input.html ?? input.HtmlBody ?? input.htmlContent;
  const text = input.text ?? input.TextBody ?? input.textContent;
  if (!subject || (!html && !text)) {
    throw new Error("Email subject and HTML or text content are required.");
  }

  const payload = {
    from: senderConfig(input),
    to: recipients,
    subject,
    ...(html ? { html: String(html) } : {}),
    ...(text ? { text: String(text) } : {})
  };

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000)
      });

      const body = await response.text();
      let result = {};
      try { result = body ? JSON.parse(body) : {}; }
      catch { result = { message: body }; }

      if (response.ok) {
        console.info("[Resend] Transactional email accepted:", {
          id: result.id || null,
          recipientCount: recipients.length,
          subject
        });
        return result;
      }

      const message = result.message || result.name || `Resend request failed (${response.status})`;
      const error = new Error(message);
      error.status = response.status;
      error.providerResponse = result;
      lastError = error;

      // Do not retry invalid credentials, unverified senders, or other 4xx
      // responses. Retry only rate limits and provider-side failures.
      const transient = response.status === 429 || response.status >= 500;
      if (!transient || attempt === 3) break;
    } catch (error) {
      lastError = error;
      const status = Number(error?.status || 0);
      if (status && status !== 429 && status < 500) break;
      if (attempt === 3) break;
    }

    await new Promise(resolve => setTimeout(resolve, attempt * 1000));
  }

  console.error("[Resend] Email delivery failed:", {
    status: lastError?.status || null,
    message: lastError?.message || "Unknown email delivery error"
  });
  throw lastError || new Error("Resend email delivery failed.");
}

const money = value => `₦${Number(value || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function escapeHtml(value = "") { return String(value).replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch])); }
function formatTransactionDate(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en-NG", { dateStyle:"medium", timeStyle:"short", timeZone:"Africa/Lagos" }).format(date);
}

export async function sendUserTransactionEmail(userId, event, details = {}) {
  try {
    const user = await User.findById(userId).select("email fullname username").lean();
    if (!user?.email) return { skipped:true, reason:"user_email_missing" };
    const rawName = user.fullname || user.username || "there";
    const name = escapeHtml(rawName), amount = money(details.amount);
    const reference = escapeHtml(details.reference || "Not available");
    const description = escapeHtml(details.description || "ExamCompass account activity");
    const points = Number(details.points || 0).toLocaleString("en-NG");
    const date = escapeHtml(formatTransactionDate(details.date));
    const balanceLabel = details.balanceType === "earned_cash" ? "Withdrawable earnings balance" : "Personal wallet";
    const status = String(details.status || "successful").toLowerCase();
    const statusLabel = status === "pending" ? "Pending" : status === "failed" ? "Failed" : "Successful";
    const statusColor = status === "pending" ? "#9a6700" : status === "failed" ? "#b42318" : "#067647";

    const templates = {
      wallet_funded: { subject:"Your ExamCompass wallet has been funded", preheader:"Your wallet funding has been confirmed.", heading:"Wallet funding successful", intro:`We have successfully received ${amount} into your ExamCompass personal wallet. Your available wallet balance has been updated.`, note:"You can now use your wallet balance for eligible purchases and services on ExamCompass.", action:"No further action is required. Keep this email as your transaction confirmation." },
      points_purchased: { subject:"Your ExamCompass credit points are ready", preheader:`${points} credit points have been added to your account.`, heading:"Credit points purchased successfully", intro:`Your payment of ${amount} was successful, and <strong>${points} credit points</strong> have been added to your ExamCompass account.`, note:"Your new points are available for use on supported ExamCompass learning and examination services.", action:"If your points balance does not appear updated immediately, refresh your account and check your points balance." },
      withdrawal_requested: { subject:"We received your ExamCompass withdrawal request", preheader:"Your withdrawal request is awaiting processing.", heading:"Withdrawal request received", intro:`Your withdrawal request for ${amount} has been received and recorded. The request is currently awaiting processing.`, note:"The requested amount may remain reserved while the withdrawal is being reviewed and processed.", action:"You will receive another notification when the withdrawal is processed or if its status changes." },
      withdrawal_paid: { subject:"Your ExamCompass withdrawal has been paid", preheader:"Your withdrawal has been marked as paid.", heading:"Withdrawal paid", intro:`Your withdrawal of ${amount} has been marked as paid by the ExamCompass team.`, note:"Please allow for any processing time required by your bank or payment provider before the funds appear in your account.", action:"If the funds do not arrive within the expected processing period, contact ExamCompass support and quote the reference below." },
      withdrawal_rejected: { subject:"An update about your ExamCompass withdrawal", preheader:"Your withdrawal request could not be completed.", heading:"Withdrawal not completed", intro:`Your withdrawal request for ${amount} could not be completed. The reserved amount has been returned to your withdrawable earnings balance.`, note:details.adminNote ? `Reason or update: ${escapeHtml(details.adminNote)}` : "The amount has been returned to your withdrawable earnings balance.", action:"Review your earnings balance. If you need clarification, contact ExamCompass support and include the transaction reference below." },
      earned_cash_credited: { subject:"Your ExamCompass earnings have been credited", preheader:`${amount} has been added to your withdrawable earnings balance.`, heading:"Earnings credited", intro:`${amount} has been credited to your withdrawable earnings balance on ExamCompass.`, note:"Your credited earnings are reflected in your earnings balance and can be used in line with the platform's withdrawal rules.", action:"Check your earnings activity in your account for the updated balance and transaction record." }
    };
    const template = templates[event];
    if (!template) return { skipped:true, reason:"unsupported_event" };
    const pointsRow = event === "points_purchased" ? `<div style="margin-top:7px;font-size:13px;color:#475467;">${points} credit points purchased</div>` : "";
    const note = escapeHtml(template.note), action = escapeHtml(template.action);
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(template.heading)} | ExamCompass</title></head>
<body style="margin:0;padding:0;background:#f3f6fb;color:#172033;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;"><div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(template.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fb;padding:30px 12px;"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#fff;border:1px solid #e5eaf2;border-radius:18px;overflow:hidden;">
<tr><td style="background:#153e70;padding:25px 34px;"><div style="font-size:23px;font-weight:700;color:#fff;">ExamCompass</div><div style="margin-top:7px;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#d8e6f7;">Account notification</div></td></tr>
<tr><td style="padding:32px 34px 16px;"><p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#475467;">Hello <strong style="color:#172033;">${name}</strong>,</p><span style="display:inline-block;margin-bottom:15px;padding:7px 11px;border-radius:30px;background:#ecfdf3;color:${statusColor};font-size:11px;font-weight:700;text-transform:uppercase;">${escapeHtml(statusLabel)} transaction</span><h1 style="margin:0 0 13px;font-size:25px;line-height:1.3;color:#153e70;">${escapeHtml(template.heading)}</h1><p style="margin:0;font-size:15px;line-height:1.85;color:#344054;">${template.intro}</p></td></tr>
<tr><td style="padding:12px 34px 8px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f6f8fc;border:1px solid #e8edf5;border-radius:13px;"><tr><td style="padding:20px 21px;"><div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#667085;">Transaction summary</div><div style="padding:13px 0 15px;border-bottom:1px solid #e4e9f1;"><div style="font-size:12px;color:#667085;margin-bottom:5px;">Amount</div><div style="font-size:27px;font-weight:700;color:#153e70;">${amount}</div>${pointsRow}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;line-height:1.6;"><tr><td style="padding:10px 12px 5px 0;color:#667085;width:38%;">Transaction type</td><td style="padding:10px 0 5px;color:#344054;font-weight:600;">${description}</td></tr><tr><td style="padding:5px 12px 5px 0;color:#667085;">Account</td><td style="padding:5px 0;color:#344054;font-weight:600;">${escapeHtml(balanceLabel)}</td></tr><tr><td style="padding:5px 12px 5px 0;color:#667085;">Date &amp; time</td><td style="padding:5px 0;color:#344054;">${date} (WAT)</td></tr><tr><td style="padding:5px 12px 0 0;color:#667085;vertical-align:top;">Reference</td><td style="padding:5px 0 0;color:#344054;font-weight:600;word-break:break-all;">${reference}</td></tr></table></td></tr></table></td></tr>
<tr><td style="padding:22px 34px 8px;"><h2 style="margin:0 0 8px;font-size:16px;color:#172033;">What this means</h2><p style="margin:0;font-size:14px;line-height:1.8;color:#475467;">${note}</p><div style="margin-top:17px;padding:15px 16px;border-left:3px solid #2f6fad;background:#f5f9ff;border-radius:4px 9px 9px 4px;"><div style="font-size:12px;font-weight:700;color:#153e70;margin-bottom:5px;">WHAT HAPPENS NEXT</div><p style="margin:0;font-size:13px;line-height:1.7;color:#475467;">${action}</p></div></td></tr>
<tr><td style="padding:25px 34px 30px;"><p style="margin:0 0 18px;font-size:13px;line-height:1.8;color:#667085;">If you did not initiate this activity, or if any information in this notification looks incorrect, please contact ExamCompass support. For faster assistance, include the transaction reference shown above. Never share your password or one-time verification code with anyone.</p><p style="margin:0;font-size:14px;line-height:1.7;color:#344054;">Regards,<br><strong style="color:#172033;">ExamCompass Support Team</strong></p></td></tr>
<tr><td style="padding:19px 34px;background:#f8fafc;border-top:1px solid #e9eef5;text-align:center;"><p style="margin:0;font-size:11px;line-height:1.7;color:#98a2b3;">This is an automated account notification from ExamCompass.<br>Please do not reply directly to this email.</p><p style="margin:8px 0 0;font-size:11px;color:#98a2b3;">&copy; ${new Date().getFullYear()} ExamCompass. All rights reserved.</p></td></tr></table></td></tr></table></body></html>`;
    const text = [`Hello ${rawName},`, "", template.heading, "", template.intro.replace(/<[^>]*>/g, ""), "", "TRANSACTION SUMMARY", `Amount: ${amount}`, `Type: ${details.description || "ExamCompass account activity"}`, `Account: ${balanceLabel}`, `Status: ${statusLabel}`, `Date: ${date}`, `Reference: ${details.reference || "Not available"}`, "", "WHAT THIS MEANS", template.note, "", "WHAT HAPPENS NEXT", template.action, "", "If you did not initiate this activity, contact ExamCompass support and quote the reference above.", "", "Regards,", "ExamCompass Support Team", "", "This is an automated account notification. Please do not reply directly."].join("\n");
    return await sendEmail({ to:user.email, subject:template.subject, html, text });
  } catch (error) {
    // Email delivery must never roll back a completed wallet transaction.
    console.error(`[Resend] Transaction email (${event}) failed:`, error.message);
    return { failed:true, message:error.message };
  }
}
