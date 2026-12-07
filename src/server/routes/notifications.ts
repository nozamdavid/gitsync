import { Hono } from 'hono';
import type { TelegramConfigInput } from '../../shared/types.js';
import { getRequestUser, type AppEnv } from '../auth/middleware.js';
import type { Db } from '../db.js';
import {
  detectTelegramChats,
  getStoredTelegramToken,
  getTelegramConfig,
  runDriftCheck,
  sendTestTelegramAlert,
  updateTelegramConfig,
} from '../notifications/telegram.js';

export function createNotificationsRouter(db: Db): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/notifications/telegram', (c) => {
    const user = getRequestUser(c);
    return c.json({ config: getTelegramConfig(db, user.id) });
  });

  app.put('/notifications/telegram', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json()) as TelegramConfigInput;
    const config = updateTelegramConfig(db, body, user.id);
    return c.json({ config });
  });

  app.post('/notifications/telegram/detect-chat', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json().catch(() => ({}))) as { botToken?: string };
    const token = body.botToken?.trim() || getStoredTelegramToken(db, user.id);
    if (!token) {
      return c.json({ error: 'Enter a Telegram Bot Token first.' }, 400);
    }
    try {
      const chats = await detectTelegramChats(token);
      return c.json({ chats });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to detect Telegram chats.' },
        400
      );
    }
  });

  app.post('/notifications/telegram/test', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json().catch(() => ({}))) as {
      botToken?: string;
      chatId?: string;
      messageThreadId?: string;
    };
    const record = await sendTestTelegramAlert(db, body, undefined, user.id);
    if (record.status !== 'sent') {
      return c.json({ error: record.error || 'Failed to send test message.', record }, 400);
    }
    return c.json({ ok: true, record, config: getTelegramConfig(db, user.id) });
  });

  app.post('/notifications/drift-check', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json().catch(() => ({}))) as { refresh?: boolean };
    const result = await runDriftCheck(db, { userId: user.id, refresh: body.refresh !== false });
    return c.json(result);
  });

  app.get('/notifications/log', (c) => {
    const user = getRequestUser(c);
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 40) || 40));
    return c.json({ notifications: db.listNotifications(limit, user.id) });
  });

  return app;
}
