/** The few Telegram Bot API calls setup and file sending need. Message traffic goes through the Think adapter. */

const api = (token: string, method: string) => `https://api.telegram.org/bot${token}/${method}`;

interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

async function call<T>(token: string, method: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(api(token, method), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = (await res.json().catch(() => ({ ok: false }))) as TelegramResponse<T>;
  if (!data.ok) {
    // Never echo the token: Telegram's errors do not contain it, but the URL does.
    throw new Error(data.description ? `Telegram: ${data.description}` : `Telegram ${method} failed (${res.status})`);
  }
  return data.result as T;
}

/** A bot token looks like "123456789:AA…". Checked before it is sent anywhere. */
export const looksLikeBotToken = (token: string) => /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token);

export const getMe = (token: string) => call<{ id: number; username: string; first_name: string }>(token, "getMe");

export const setWebhook = (token: string, url: string, secretToken: string) =>
  call<boolean>(token, "setWebhook", {
    url,
    secret_token: secretToken,
    allowed_updates: ["message", "edited_message", "callback_query"],
    drop_pending_updates: true,
  });

/** What Telegram itself knows about delivering to the webhook: the URL, its last error, the queue. */
export const getWebhookInfo = (token: string) =>
  call<{ url: string; pending_update_count: number; last_error_date?: number; last_error_message?: string }>(token, "getWebhookInfo");

export interface InlineButton {
  text: string;
  callback_data: string;
}

/** Telegram opens links to make a preview, and an address can carry something private (links.ts). */
export const NO_PREVIEW = { link_preview_options: { is_disabled: true } };

/** Send a text message, optionally with a row of buttons. Returns the sent message's id. */
export const sendMessage = async (token: string, chatId: string, text: string, buttons?: InlineButton[]) =>
  (
    await call<{ message_id: number }>(token, "sendMessage", {
      chat_id: chatId,
      text: text.slice(0, 4096),
      ...NO_PREVIEW,
      ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
    })
  ).message_id;

/** Replace a message's text; without buttons, its buttons go away. */
export const editMessageText = (token: string, chatId: string, messageId: number, text: string) =>
  call<unknown>(token, "editMessageText", { chat_id: chatId, message_id: messageId, text: text.slice(0, 4096), ...NO_PREVIEW });

/** Stop the spinner on a pressed button, with an optional short toast. */
export const answerCallbackQuery = (token: string, callbackQueryId: string, text?: string) =>
  call<boolean>(token, "answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text ? { text: text.slice(0, 200) } : {}) });

/** A private chat's id from a Think thread id ("telegram:<chat id>[:…]"). */
export const telegramChatId = (threadId: string) => /^telegram:(-?\d+)/.exec(threadId)?.[1] ?? null;

/** The "/" menu Telegram shows in the chat with the bot. */
export const setMyCommands = (token: string, commands: readonly { name: string; description: string }[]) =>
  call<boolean>(token, "setMyCommands", { commands: commands.map((c) => ({ command: c.name, description: c.description.slice(0, 256) })) });

export const deleteWebhook = (token: string) => call<boolean>(token, "deleteWebhook", { drop_pending_updates: true });

export const telegramWebhookPath = "/messengers/telegram/webhook";

/** Send a voice message (OGG/Opus shows as a playable voice bubble). */
export async function sendVoice(token: string, chatId: string, bytes: Uint8Array): Promise<void> {
  const form = new FormData();
  form.set("chat_id", chatId);
  form.set("voice", new File([bytes], "reply.ogg", { type: "audio/ogg" }));
  const res = await fetch(api(token, "sendVoice"), { method: "POST", body: form });
  const data = (await res.json().catch(() => ({ ok: false }))) as TelegramResponse<unknown>;
  if (!data.ok) throw new Error(data.description ? `Telegram: ${data.description}` : `Telegram sendVoice failed (${res.status})`);
}

/** A picture, shown inline in Telegram (it re-compresses it; fine for chat). */
export async function sendPhoto(token: string, chatId: string, photo: { bytes: Uint8Array; fileName: string; type: string }, caption?: string): Promise<void> {
  const form = new FormData();
  form.set("chat_id", chatId);
  if (caption) form.set("caption", caption.slice(0, 1024));
  form.set("photo", new File([photo.bytes], photo.fileName, { type: photo.type }));
  const res = await fetch(api(token, "sendPhoto"), { method: "POST", body: form });
  const data = (await res.json().catch(() => ({ ok: false }))) as TelegramResponse<unknown>;
  if (!data.ok) throw new Error(data.description ? `Telegram: ${data.description}` : `Telegram sendPhoto failed (${res.status})`);
}

/** Send a file to a chat (a private chat's id is the user's id). Telegram caps captions at 1024 characters. */
export async function sendDocument(
  token: string,
  chatId: string,
  file: { bytes: Uint8Array; fileName: string; type: string },
  caption?: string,
): Promise<void> {
  const form = new FormData();
  form.set("chat_id", chatId);
  if (caption) form.set("caption", caption.slice(0, 1024));
  form.set("document", new File([file.bytes], file.fileName, { type: file.type }));
  const res = await fetch(api(token, "sendDocument"), { method: "POST", body: form });
  const data = (await res.json().catch(() => ({ ok: false }))) as TelegramResponse<unknown>;
  if (!data.ok) throw new Error(data.description ? `Telegram: ${data.description}` : `Telegram sendDocument failed (${res.status})`);
}
