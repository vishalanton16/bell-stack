import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClientError, SessionNotActiveError } from "eve/client";
import { emptySessionView } from "eve/events";
import { expect, it, vi } from "vitest";
import BellWorkspace from "../components/bell-workspace";

const agent = vi.hoisted(() => vi.fn());
vi.mock("eve/react", () => ({ useEveAgent: agent }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

it.each([
  [new ClientError(410, '{"code":"session_expired"}'), true],
  [new SessionNotActiveError(), true],
  [new SessionNotActiveError({ retryable: true }), false],
  [new ClientError(503, "Unavailable"), false],
] as const)("gates restart while Eve is busy after %s", (error, canRestart) => {
  agent.mockReturnValue({ status: "busy", error, view: emptySessionView(), events: [], messages: [] });
  const html = renderToStaticMarkup(createElement(BellWorkspace, { demoUrl: "https://example.com" }));
  for (const label of ["New conversation", "Start a fresh conversation"]) {
    const button = html.match(new RegExp(`<button([^>]*)>(?:(?!</button>).)*${label}</button>`));
    expect(button).not.toBeNull();
    expect(button![1].includes(" disabled=")).toBe(!canRestart);
  }
  expect(html.includes("Conversation ended")).toBe(canRestart);
  expect(html).toMatch(/<textarea[^>]* disabled=/);
  expect(html).toMatch(/<button[^>]* disabled=[^>]*>Open demo<\/button>/);
  expect(html.includes("typing-dot")).toBe(!canRestart);
});
