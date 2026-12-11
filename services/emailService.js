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

function escapeHtml(value = "") {
  return String(value).replace(/[&<>\"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[ch]);
}

export async function sendUserTransactionEmail(userId, event, details = {}) {
  try {
    const user = await User.findById(userId).select("email fullname username").lean();
    if (!user?.email) return { skipped: true, reason: "user_email_missing" };
    const name = escapeHtml(user.fullname || user.username || "there");
    const amount = money(details.amount);
    const reference = escapeHtml(details.reference || "Not available");
    const description = escapeHtml(details.description || "ExamCompass account activity");
    const points = Number(details.points || 0).toLocaleString("en-NG");

    const templates = {
      wallet_funded: {
        subject: "Wallet funding successful - ExamCompass",
        heading: "Your wallet has been funded",
        message: `We have successfully received ${amount} into your ExamCompass personal wallet.`
      },
      points_purchased: {
        subject: "Credit points purchase successful - ExamCompass",
        heading: "Credit points purchased",
        message: `Your purchase of ${amount} was successful. ${points} credit points have been added to your account.`
      },
      withdrawal_requested: {
        subject: "Withdrawal request received - ExamCompass",
        heading: "Withdrawal request received",
        message: `Your withdrawal request for ${amount} has been received and is awaiting processing.`
      },
      withdrawal_paid: {
        subject: "Withdrawal paid - ExamCompass",
        heading: "Your withdrawal has been paid",
        message: `Your withdrawal of ${amount} has been marked as paid.`
      },
      withdrawal_rejected: {
        subject: "Withdrawal update - ExamCompass",
        heading: "Your withdrawal could not be completed",
        message: `Your withdrawal of ${amount} was not paid. The reserved amount has been returned to your withdrawable earnings balance.`
      },
      earned_cash_credited: {
        subject: "Earnings credited - ExamCompass",
        heading: "Earnings credited to your account",
        message: `${amount} has been credited to your withdrawable earnings balance.`
      }
    };
    const template = templates[event];
    if (!template) return { skipped: true, reason: "unsupported_event" };

    const html = `<!doctype html><html><body style="margin:0;background:#f4f7fb;font-family:Arial,sans-serif;color:#172033;padding:24px"><div style="max-width:560px;margin:auto;background:#fff;border:1px solid #e6ebf2;border-radius:14px;overflow:hidden"><div style="background:#123b70;color:#fff;padding:22px 28px;font-size:20px;font-weight:700">ExamCompass</div><div style="padding:28px"><p>Hello ${name},</p><h2 style="margin:0 0 14px;color:#123b70">${template.heading}</h2><p style="line-height:1.7">${template.message}</p><div style="background:#f5f8fc;border-radius:10px;padding:16px;margin:22px 0"><div style="font-size:12px;color:#667085;margin-bottom:6px">REFERENCE</div><strong style="word-break:break-all">${reference}</strong>${details.description ? `<p style="margin:10px 0 0;color:#667085">${description}</p>` : ""}</div><p style="color:#667085;font-size:13px;line-height:1.6">If you did not initiate this activity or believe this message is incorrect, please contact ExamCompass support.</p><p style="margin-top:26px">Regards,<br><strong>ExamCompass Team</strong></p></div></div></body></html>`;
    return await sendEmail({ to: user.email, subject: template.subject, html });
  } catch (error) {
    // Email delivery must never roll back a completed wallet transaction.
    console.error(`[Resend] Transaction email (${event}) failed:`, error.message);
    return { failed: true, message: error.message };
  }
}
