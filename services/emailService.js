import User from "../models/User.js";

const DEFAULT_FROM_NAME = "ExamCompass";
const RESEND_ENDPOINT = "https://api.resend.com/emails";

function senderConfig(input = {}) {
  const email = String(process.env.RESEND_FROM_EMAIL || input.from || input.From || "").trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("RESEND_FROM_EMAIL is not configured with a valid sender address.");
  }
  return `${String(process.env.RESEND_FROM_NAME || DEFAULT_FROM_NAME).trim()} <${email}>`;
}

function normalizeRecipients(rawTo) {
  const list = Array.isArray(rawTo) ? rawTo : String(rawTo || "").split(",");
  return list.map(item => typeof item === "string" ? item.trim() : String(item?.email || "").trim()).filter(Boolean);
}

export async function sendEmail(input = {}) {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) throw new Error("RESEND_API_KEY is not configured.");
  const recipients = normalizeRecipients(input.to ?? input.To);
  if (!recipients.length) throw new Error("A valid email recipient is required.");
  const subject = String(input.subject ?? input.Subject ?? "").trim();
  const html = input.html ?? input.HtmlBody ?? input.htmlContent;
  const text = input.text ?? input.TextBody ?? input.textContent;
  if (!subject || (!html && !text)) throw new Error("Email subject and HTML or text content are required.");

  const payload = {
    from: senderConfig(input), to: recipients, subject,
    ...(html ? { html: String(html) } : {}), ...(text ? { text: String(text) } : {})
  };

  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000)
      });
      const body = await response.text();
      let result = {};
      try { result = body ? JSON.parse(body) : {}; } catch { result = { message: body }; }
      if (response.ok) {
        console.info("[Resend] Transactional email accepted:", { id: result.id || null, recipientCount: recipients.length, subject });
        return result;
      }
      const error = new Error(result.message || result.name || `Resend request failed (${response.status})`);
      error.status = response.status;
      error.providerResponse = result;
      lastError = error;
      if (!(response.status === 429 || response.status >= 500) || attempt === 3) break;
    } catch (error) {
      lastError = error;
      const status = Number(error?.status || 0);
      if ((status && status !== 429 && status < 500) || attempt === 3) break;
    }
    await new Promise(resolve => setTimeout(resolve, attempt * 1000));
  }
  console.error("[Resend] Email delivery failed:", { status: lastError?.status || null, message: lastError?.message || "Unknown email delivery error" });
  throw lastError || new Error("Resend email delivery failed.");
}

const money = value => `₦${Number(value || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const escapeHtml = value => String(value ?? "").replace(/[&<>\"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[ch]);
const dateLabel = value => {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toLocaleString("en-NG") : date.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
};

function transactionTemplate(event, details) {
  const direction = details.direction || (["points_purchased", "withdrawal_paid"].includes(event) ? "debit" : "credit");
  const status = details.status || (event === "withdrawal_requested" ? "pending" : "successful");
  const amount = money(details.amount);
  const points = Number(details.points || 0).toLocaleString("en-NG");
  const map = {
    wallet_funded: { subject: "Wallet credit confirmed", title: "Your wallet has been funded", message: `We have successfully received ${amount} into your ExamCompass personal wallet.` },
    points_purchased: { subject: "Credit points purchase confirmed", title: "Credit points purchased", message: `Your wallet was debited ${amount} and ${points} credit points have been added to your account.` },
    withdrawal_requested: { subject: "Withdrawal request received", title: "Withdrawal request received", message: `Your withdrawable earnings balance has been debited ${amount} to reserve your withdrawal request. It is awaiting review.` },
    withdrawal_paid: { subject: "Withdrawal payment confirmed", title: "Your withdrawal has been paid", message: `Your withdrawal of ${amount} has been processed successfully.` },
    withdrawal_rejected: { subject: "Withdrawal update: funds returned", title: "Your funds have been returned", message: `Your withdrawal could not be completed. ${amount} has been returned to your withdrawable earnings balance.` },
    earned_cash_credited: { subject: "Earnings credited to your account", title: "You have received earnings", message: `${amount} has been credited to your withdrawable earnings balance.` },
    wallet_credit: { subject: "Wallet credit notification", title: "A credit was added to your account", message: `${amount} has been credited to your ${details.balanceLabel || "ExamCompass account"}.` },
    wallet_debit: { subject: "Wallet debit notification", title: "A debit was made to your account", message: `${amount} has been debited from your ${details.balanceLabel || "ExamCompass account"}.` }
  };
  const template = map[event];
  if (!template) return null;

  const isCredit = direction === "credit";
  const accent = isCredit ? "#087443" : "#b54708";
  const amountPrefix = isCredit ? "+" : "−";
  const statusText = String(status).toUpperCase();
  const statusColor = status === "successful" ? "#067647" : status === "pending" ? "#b54708" : "#b42318";
  const reference = escapeHtml(details.reference || "Not available");
  const description = escapeHtml(details.description || "ExamCompass account activity");
  const balanceLabel = escapeHtml(details.balanceLabel || (details.balanceType === "earned_cash" ? "Withdrawable earnings" : details.balanceType === "credit_points" ? "Credit points" : "Personal wallet"));
  const name = escapeHtml(details.name || "there");
  const date = escapeHtml(dateLabel(details.date || details.completedAt));
  const safeSubject = escapeHtml(template.subject);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#172033;-webkit-text-size-adjust:100%">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f3f6fb;padding:30px 12px"><tr><td align="center">
<table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #e5eaf2;border-radius:16px;overflow:hidden">
<tr><td style="background:#102f57;padding:25px 32px"><div style="font-size:21px;line-height:28px;font-weight:700;letter-spacing:.2px;color:#ffffff">ExamCompass</div><div style="margin-top:4px;font-size:12px;letter-spacing:1.4px;text-transform:uppercase;color:#c8d8ec">Account notification</div></td></tr>
<tr><td style="padding:32px 32px 12px"><p style="margin:0 0 10px;font-size:14px;color:#667085">Hello ${name},</p><h1 style="margin:0 0 13px;font-size:24px;line-height:32px;color:#142b49">${escapeHtml(template.title)}</h1><p style="margin:0;font-size:15px;line-height:25px;color:#475467">${escapeHtml(template.message)}</p></td></tr>
<tr><td style="padding:22px 32px 8px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f8fafc;border:1px solid #e7edf5;border-radius:12px"><tr><td style="padding:20px 20px 16px"><div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#667085">${escapeHtml(isCredit ? "Amount credited" : "Amount debited")}</div><div style="margin-top:7px;font-size:30px;line-height:38px;font-weight:700;color:${accent}">${amountPrefix}${amount}</div><div style="margin-top:7px;font-size:12px;color:#667085">${balanceLabel}</div></td><td align="right" valign="top" style="padding:20px 20px 16px"><span style="display:inline-block;padding:7px 10px;border-radius:20px;background:${status === "successful" ? "#ecfdf3" : status === "pending" ? "#fffaeb" : "#fef3f2"};color:${statusColor};font-size:10px;font-weight:700;letter-spacing:.7px">${statusText}</span></td></tr></table></td></tr>
<tr><td style="padding:12px 32px 28px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td style="padding:11px 0;border-bottom:1px solid #edf0f4;font-size:12px;color:#667085">Description</td><td align="right" style="padding:11px 0;border-bottom:1px solid #edf0f4;font-size:13px;font-weight:600;color:#344054">${description}</td></tr><tr><td style="padding:11px 0;border-bottom:1px solid #edf0f4;font-size:12px;color:#667085">Transaction reference</td><td align="right" style="padding:11px 0;border-bottom:1px solid #edf0f4;font-size:12px;font-weight:600;color:#344054;word-break:break-all">${reference}</td></tr><tr><td style="padding:11px 0;font-size:12px;color:#667085">Date</td><td align="right" style="padding:11px 0;font-size:12px;color:#344054">${date}</td></tr></table></td></tr>
<tr><td style="padding:0 32px 28px"><div style="border-top:1px solid #edf0f4;padding-top:20px;font-size:12px;line-height:20px;color:#667085">If you do not recognise this activity or believe this notification is incorrect, please contact ExamCompass Support. Never share your password or verification codes with anyone.</div><p style="margin:18px 0 0;font-size:13px;line-height:21px;color:#344054">Regards,<br><strong>ExamCompass Team</strong></p></td></tr>
<tr><td style="background:#f8fafc;padding:17px 32px;text-align:center;font-size:11px;line-height:18px;color:#98a2b3">This is an automated account notification from ExamCompass.<br>Please do not reply directly to this email.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${template.title}\n\nHello ${name},\n${template.message}\n\n${isCredit ? "Amount credited" : "Amount debited"}: ${amountPrefix}${amount}\nStatus: ${statusText}\nDescription: ${description}\nReference: ${reference}\nDate: ${date}\n\nExamCompass Team`;
  return { subject: `${template.subject} - ExamCompass`, html, text };
}

export async function sendUserTransactionEmail(userId, event, details = {}) {
  try {
    const user = await User.findById(userId).select("email fullname username").lean();
    if (!user?.email) return { skipped: true, reason: "user_email_missing" };
    const template = transactionTemplate(event, { ...details, name: user.fullname || user.username || "there" });
    if (!template) return { skipped: true, reason: "unsupported_event" };
    return await sendEmail({ to: user.email, ...template });
  } catch (error) {
    // A notification failure must never undo or interrupt a committed wallet movement.
    console.error(`[Resend] Wallet transaction email (${event}) failed:`, error.message);
    return { failed: true, message: error.message };
  }
}
