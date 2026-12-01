import express from "express";
import fetch from "node-fetch";
import authMiddleware from "../middleware/auth.js";

const router = express.Router();
const PAYSTACK_BASE = "https://api.paystack.co";

// GET /api/banks/resolve?account_number=0123456789&bank_code=057
// Requires the same authenticated student session/token used by the wallet API.
router.get("/resolve", authMiddleware, async (req, res) => {
  try {
    const accountNumber = String(req.query.account_number || "").trim();
    const bankCode = String(req.query.bank_code || "").trim();

    if (!/^\d{10}$/.test(accountNumber)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid 10-digit Nigerian account number."
      });
    }

    if (!/^[A-Za-z0-9_-]{2,20}$/.test(bankCode)) {
      return res.status(400).json({
        success: false,
        message: "Select a valid bank."
      });
    }

    const secret = process.env.PAYSTACK_SECRET_KEY;
    if (!secret) {
      console.error("[Banks] PAYSTACK_SECRET_KEY is not configured.");
      return res.status(503).json({
        success: false,
        message: "Bank verification is temporarily unavailable. Please try again later."
      });
    }

    const params = new URLSearchParams({
      account_number: accountNumber,
      bank_code: bankCode
    });

    const response = await fetch(
      `${PAYSTACK_BASE}/bank/resolve?${params.toString()}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secret}`,
          Accept: "application/json"
        }
      }
    );

    const payload = await response.json().catch(() => ({}));

    if (!response.ok || payload.status !== true || !payload.data?.account_name) {
      const paystackMessage = String(payload.message || "");
      console.warn("[Banks] Paystack account resolution failed:", {
        status: response.status,
        message: paystackMessage,
        bankCode
      });

      // Do not expose provider internals or credentials to the browser.
      const status = response.status === 400 || response.status === 422 ? 422 : 502;
      return res.status(status).json({
        success: false,
        message: paystackMessage || "Unable to verify this bank account. Check the details and try again."
      });
    }

    return res.json({
      success: true,
      account_name: String(payload.data.account_name),
      account_number: String(payload.data.account_number || accountNumber),
      bank_code: bankCode,
      bank_id: payload.data.bank_id ?? null
    });
  } catch (error) {
    console.error("[Banks] Account resolution error:", error.message);
    return res.status(502).json({
      success: false,
      message: "Bank account verification failed. Please try again."
    });
  }
});

export default router;
