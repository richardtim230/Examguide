// OneSignal Web Push service (REST API v1).
// Uses the REST API key only on the server; never expose it to the browser.

const API_URL = "https://onesignal.com/api/v1/notifications";

function getConfig() {
  const appId = process.env.ONESIGNAL_APP_ID;
  const apiKey = process.env.ONESIGNAL_APP_AUTH_KEY || process.env.ONESIGNAL_API_KEY;
  if (!appId || !apiKey) return null;
  return { appId: appId.trim(), apiKey: apiKey.trim() };
}

export function isOneSignalEnabled() {
  return Boolean(getConfig());
}

async function createPush(payload) {
  const config = getConfig();
  if (!config) {
    console.warn("[Push] OneSignal is not configured; notification skipped.");
    return null;
  }

  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Authorization": `Basic ${config.apiKey}`
    },
    body: JSON.stringify({ app_id: config.appId, ...payload })
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = result.errors ? JSON.stringify(result.errors) : `OneSignal HTTP ${response.status}`;
    throw new Error(message);
  }
  return result;
}

function buildContent(data = {}) {
  const title = String(data.title || "ExamGuard notification").slice(0, 120);
  const message = String(data.message || "You have a new update.").slice(0, 2000);
  const customData = { ...(data.data || {}) };
  if (data.url) customData.url = data.url;
  if (data.type) customData.type = data.type;

  const payload = {
    headings: { en: title },
    contents: { en: message },
    data: customData,
    priority: 10
  };
  if (data.url) payload.url = data.url;
  if (data.image) payload.chrome_web_image = data.image;
  if (data.icon) payload.chrome_web_icon = data.icon;
  return payload;
}

export async function sendNotificationToUser(userId, notificationData = {}) {
  if (!userId) throw new Error("A user ID is required for a targeted push notification.");
  return createPush({
    ...buildContent(notificationData),
    include_external_user_ids: [String(userId)],
    channel_for_external_user_ids: "push"
  });
}

export async function sendNotificationToUsers(userIds, notificationData = {}) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : []).map(String).filter(Boolean))];
  if (!ids.length) throw new Error("At least one user ID is required.");
  return createPush({
    ...buildContent(notificationData),
    include_external_user_ids: ids,
    channel_for_external_user_ids: "push"
  });
}

export async function sendNotificationToSegment(segment, notificationData = {}) {
  if (!segment) throw new Error("A OneSignal segment is required.");
  return createPush({
    ...buildContent(notificationData),
    included_segments: [String(segment)]
  });
}

export async function sendNotificationToAllUsers(notificationData = {}) {
  return sendNotificationToSegment("Subscribed Users", notificationData);
}
