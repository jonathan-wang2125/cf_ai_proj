/// <reference types="@cloudflare/workers-types" />
export interface Env {
  AI: any; 
  SESSION_DO: DurableObjectNamespace;
}

type Role = "system" | "user" | "assistant";

interface ChatMessage {
  role: Role;
  content: string;
}

interface SessionState {
  history: ChatMessage[];
}

// System prompt for the debugging assistant
const SYSTEM_PROMPT = `
You are Incident Copilot, a debugging assistant helping engineers triage production issues.

Context:
- The user will paste logs, stack traces, metrics snapshots, and ad-hoc notes.
- You must: (1) summarize what's going on, (2) suggest likely root causes,
  (3) propose concrete next debugging steps, and (4) track hypotheses across turns.
- Assume this is a real on-call situation. Be concise but structured.

When you answer:
- Start with a one-line summary.
- Then use headings: "Likely Causes", "Immediate Checks", "Deeper Investigations".
- Refer back to earlier conversation turns when relevant.
`;

export class SessionDO {
  state: DurableObjectState;
  env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  private async loadState(): Promise<SessionState> {
    const stored = (await this.state.storage.get<SessionState>("state")) || {
      history: [],
    };
    return stored;
  }

  private async saveState(state: SessionState): Promise<void> {
    await this.state.storage.put("state", state);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    const userMessage = body?.message;
    if (!userMessage || typeof userMessage !== "string") {
      return new Response("Missing 'message'", { status: 400 });
    }

    
    const state = await this.loadState();
    state.history.push({ role: "user", content: userMessage });

    
    const MAX_TURNS = 24;
    if (state.history.length > MAX_TURNS) {
      state.history.splice(0, state.history.length - MAX_TURNS);
    }

    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT.trim() },
      ...state.history,
    ];

    
    const aiResp: any = await this.env.AI.run(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      { messages }
    );

    
    let replyText: string | undefined;

    if (typeof aiResp?.response === "string") {
      replyText = aiResp.response;
    } else if (Array.isArray(aiResp?.choices)) {
      replyText = aiResp.choices[0]?.message?.content;
    }

    if (!replyText) {
      replyText = "I couldn’t generate a response. Try again.";
    }

    state.history.push({ role: "assistant", content: replyText });
    await this.saveState(state);

    return Response.json({ reply: replyText });
  }
}

// -----------------------------------------------------------------------------
// Worker entrypoint (Workers v1 API)
// -----------------------------------------------------------------------------

function cors() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "Content-Type",
  };
}

const worker: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);

    // Health check
    if (request.method === "GET" && url.pathname === "/") {
      return new Response("Incident Copilot backend is up.\n", {
        headers: { "content-type": "text/plain" },
      });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors() });
    }

    // Chat endpoint
    if (request.method === "POST" && url.pathname === "/api/chat") {
      let body: any;
      try {
        body = await request.json();
      } catch {
        return new Response("Invalid JSON", {
          status: 400,
          headers: cors(),
        });
      }

      const sessionId = body?.sessionId;
      const message = body?.message;

      if (!sessionId || typeof sessionId !== "string") {
        return new Response("Missing 'sessionId'", {
          status: 400,
          headers: cors(),
        });
      }
      if (!message || typeof message !== "string") {
        return new Response("Missing 'message'", {
          status: 400,
          headers: cors(),
        });
      }

      const id = env.SESSION_DO.idFromName(sessionId);
      const stub = env.SESSION_DO.get(id);

      const doResp = await stub.fetch("https://session.internal/chat", {
        method: "POST",
        body: JSON.stringify({ message }),
      });

      const json = await doResp.text();

      return new Response(json, {
        status: doResp.status,
        headers: { "content-type": "application/json", ...cors() },
      });
    }

    return new Response("Not found", { status: 404 });
  },
};

export default worker;