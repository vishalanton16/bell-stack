import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleScopeContext } from "eve/schedules";
import { inMemoryScheduleProvider } from "eve/schedules/testing";
import reminders from "../agent/schedules/reminders";
import linq from "../agent/channels/linq";
import { createScheduleCollectionClient } from "../node_modules/eve/dist/src/schedules/runtime/collection-client.js";

const destination = { chat: "private-chat", sender: "+12025550123", line: "+12025550100" };
const principal = { type: "user", authenticator: "linq-message", issuer: "linq", principalId: "linq:sender", subject: "sender" };
const auth = {
  principalType: principal.type, ...principal,
  attributes: { bell_watch_chat: destination.chat, bell_watch_sender: destination.sender, bell_watch_line: destination.line },
};
const context: ScheduleScopeContext = {
  session: { id: "creating-session", auth: { current: auth, initiator: auth } },
  channel: { kind: "channel:linq", metadata: {} }, abortSignal: new AbortController().signal,
};
const occurrence = { collection: "reminders", name: "morning", scheduleId: "schedule-id", executionId: "execution-id", scheduledAt: "2026-11-18T03:00:00Z" };

const schedule = { disable: vi.fn(async () => {}), delete: vi.fn(async () => {}) };
const expression = { type: "delay", minutes: 10 } as const;

beforeEach(() => {
  vi.stubEnv("TZ", "America/New_York");
  vi.stubEnv("BELL_LINQ_PHONE_NUMBER", destination.line);
  vi.stubEnv("BELL_LINQ_ALLOWED_SENDERS", destination.sender);
});
afterEach(() => vi.unstubAllEnvs());

describe("Native Eve schedules", () => {
  it("captures the verified chat instead of accepting model-supplied recipients", async () => {
    const saved = await reminders.preparePayload!({ task: "Read my Notion priorities" }, { ...context, operation: "create", expression, name: "morning" });
    expect(saved).toEqual({ task: "Read my Notion priorities", destination, timezone: "America/New_York" });
    expect((await reminders.inputSchema["~standard"].validate({ task: "Hello", destination })).issues).toBeDefined();
  });

  it("rejects creation outside a private Linq identity", async () => {
    expect(() => reminders.preparePayload!({ task: "Hello" }, {
      ...context, operation: "create", expression, name: "test", session: { ...context.session, auth: { current: null, initiator: null } },
    })).toThrow("private Linq");
  });

  it("rechecks the creator and current sender allowlist before a run", async () => {
    const payload = { task: "Hello", destination, timezone: "America/New_York" };
    expect(await reminders.auth({ principal, payload, occurrence, schedule })).toMatchObject({ attributes: { bell_watch_chat: destination.chat } });
    expect(await reminders.auth({ principal: { ...principal, issuer: "other" }, payload, occurrence, schedule })).toBeNull();
    vi.stubEnv("BELL_LINQ_ALLOWED_SENDERS", "");
    expect(await reminders.auth({ principal, payload, occurrence, schedule })).toBeNull();
  });

  it("hands the task to the existing Linq channel as a fresh scheduled run", async () => {
    const send = vi.fn(async () => ({} as never));
    const to = vi.fn(() => ({ send }));
    await reminders.run({ payload: { task: "Read fresh Notion plans", destination, timezone: "America/New_York" }, occurrence, auth, schedule, to, waitUntil: () => {} });
    expect(to).toHaveBeenCalledWith(linq, { adapterName: "linq", threadId: `linq:${destination.chat}` });
    expect(send).toHaveBeenCalledWith(expect.stringContaining("Read fresh Notion plans"));
    expect(send).toHaveBeenCalledWith(expect.stringContaining(occurrence.scheduledAt));
  });

  it("keeps a relative reminder pending until its due time", async () => {
    const definition = { ...reminders, provider: inMemoryScheduleProvider() };
    const client = createScheduleCollectionClient(definition, { ...context, application: "bell-test", collection: "reminders" });
    const record = await client.create({ name: "milk", expression, payload: { task: "Buy milk" } });
    expect(record.expression.type).toBe("single");
    expect((await client.get(record.name))?.state).toBe("active");
  });

  it("uses Eve's CRUD and per-user scope for recurring reminders", async () => {
    const cron = "30 8 * * *";
    const definition = { ...reminders, provider: inMemoryScheduleProvider() };
    const client = createScheduleCollectionClient(definition, { ...context, application: "bell-test", collection: "reminders" });
    const payload = { task: "Read Notion plans" };
    const initial = { type: "cron", cron, timezone: "Europe/Paris" } as const;
    const record = await client.create({ name: "morning", expression: initial, payload });
    expect(record.expression).toEqual(initial);
    expect((await client.list()).data).toHaveLength(1);
    const other = createScheduleCollectionClient(definition, {
      ...context, application: "bell-test", collection: "reminders",
      session: { ...context.session, auth: { current: { ...auth, principalId: "linq:other" }, initiator: auth } },
    });
    expect((await other.list()).data).toHaveLength(0);
    expect(await other.delete(record.name)).toBe(false);
    expect((await client.disable(record.name)).state).toBe("inactive");
    expect((await client.enable(record.name)).state).toBe("active");
    const patch = { expression: { ...initial, cron: "0 10 * * *", timezone: "Asia/Tokyo" }, payload };
    const prepared = await client.prepareUpdate(record.name, patch);
    await client.update(record.name, patch, prepared);
    expect((await client.get(record.name))?.expression).toEqual(patch.expression);
    const updated = prepared.envelope!.payload;
    expect(await reminders.auth({ principal, payload: updated, occurrence, schedule })).toMatchObject({
      attributes: { bell_timezone: "America/New_York" },
    });
    const send = vi.fn(async () => ({} as never));
    await reminders.run({ payload: updated, occurrence, auth, schedule, to: () => ({ send }), waitUntil: () => {} });
    expect(send).toHaveBeenCalledWith(expect.stringContaining("Schedule timezone: Asia/Tokyo"));
    expect(await client.delete(record.name)).toBe(true);
  });
});
