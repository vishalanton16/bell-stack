"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useEveAgent } from "eve/react";
import { Client, ClientError, SessionNotActiveError } from "eve/client";
import { activeTurn, openInteractions, type Answer } from "eve/events";
import { browserPreview } from "../app/projection";

function sessionEnded(error: unknown) {
  return (
    (SessionNotActiveError.is(error) && !error.retryable) ||
    (ClientError.is(error) && error.code === "session_expired")
  );
}

export function useBellConversation(sessionId?: string) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [retiring, setRetiring] = useState(false);
  const sending = useRef(false);
  const agent = useEveAgent({
    initialSession: sessionId ? { sessionId, streamIndex: 0 } : undefined,
    resume: Boolean(sessionId),
    onSessionChange(session) {
      if (session && !sessionId)
        window.history.replaceState(
          null,
          "",
          `/s/${encodeURIComponent(session.sessionId)}`,
        );
    },
  });
  // Eve can retain a busy projection after the session stream expires.
  const ended = sessionEnded(agent.error);
  const busy = !ended && agent.status === "busy";
  const waiting = ended || retiring || agent.status !== "idle";
  const canRestart = !retiring && (ended || agent.status === "idle");
  const canStop = !ended && activeTurn(agent.view) !== undefined;
  const pending = openInteractions(agent.view).filter(
    ({ request }) => request.kind !== "sign-in",
  );

  async function send(demoPrompt?: string) {
    const message = (demoPrompt ?? input).trim();
    if (!message || waiting || sending.current) return;
    sending.current = true;
    setError("");
    if (!demoPrompt) setInput("");
    try {
      await agent.send(message);
    } catch {
      if (!demoPrompt) setInput((draft) => draft || input);
      setError(
        "Your message couldn't be sent. If the development server restarted, start a fresh conversation.",
      );
    } finally {
      sending.current = false;
    }
  }

  async function newConversation() {
    if (!canRestart || (!ended && sending.current)) return;
    setRetiring(true);
    setError("");
    try {
      if (!ended) {
        try {
          if (agent.session) await agent.end();
          else if (sessionId)
            await new Client({ baseUrl: "" }).sessions.attach(sessionId).end();
        } catch (error) {
          if (!sessionEnded(error)) throw error;
        }
      }
      agent.newSession();
      setInput("");
      router.push("/");
    } catch {
      setError("Couldn't close this conversation. Please try again.");
    } finally {
      setRetiring(false);
    }
  }

  async function respond(answer: Answer) {
    if (ended) return;
    await agent.respond([answer]);
  }

  async function stop() {
    if (!canStop) return;
    try {
      await agent.cancel();
    } catch {
      setError("Couldn't stop this request. Please try again.");
    }
  }

  return {
    input,
    setInput,
    busy,
    ended,
    canRestart,
    canStop,
    waiting,
    pending,
    messages: agent.messages,
    preview: browserPreview(agent.events),
    status: ended
      ? "Conversation ended"
      : retiring
        ? "Closing conversation"
        : agent.status === "resuming"
          ? "Reconnecting"
          : busy
            ? "Working…"
            : "",
    error:
      error ||
      (agent.error
        ? "Bell couldn't finish this request. If the development server restarted, start a fresh conversation."
        : ""),
    send,
    respond,
    stop,
    newConversation,
  };
}
