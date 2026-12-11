/**
 * The AI model both edge functions call (bug hunt v4, V4-07, 10 Dec 2026).
 *
 * OpenAI switches gpt-4o-mini off on 14 January 2027. Both functions now take
 * the model from the OPENAI_MODEL setting (default gpt-6-luna) and build the
 * request options through supabase/functions/_shared/model.ts, so the old model
 * still works as a way back. These tests run the real handlers with a pretend
 * OpenAI (no network, no key) and a pretend Supabase.
 */
import { vi } from "vitest";
import {
  DEFAULT_MODEL,
  modelOptions,
  resolveModel,
} from "../../supabase/functions/_shared/model";

type Handler = (req: Request) => Promise<Response>;
type OpenAiCall = { model: string; [key: string]: unknown };

const handlers: Record<string, Handler> = {};
const env: Record<string, string> = {};
let current = "";

// ── Pretend Supabase ─────────────────────────────────────────────────────────
const rpc = vi.fn();
const checkinRows = [{ checkin_date: "2026-12-09", readiness: 7 }];

function query(result: { data: unknown; error: null }) {
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "gte", "lte", "order", "limit"]) {
    chain[name] = () => chain;
  }
  chain.maybeSingle = () => Promise.resolve(result);
  chain.then = (resolve: (value: unknown) => unknown) => resolve(result);
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "athlete-1" } }, error: null }) },
    rpc,
    from: (table: string) =>
      table === "daily_checkins"
        ? query({ data: checkinRows, error: null })
        : query({ data: table === "profiles" ? { name: "Test", primary_sport: "tennis" } : [], error: null }),
  }),
}));

// ── Pretend OpenAI ───────────────────────────────────────────────────────────
const openAiCalls: OpenAiCall[] = [];
let openAiScript: Array<() => Response> = [];

function reply(content: string | null, finish = "stop") {
  return () =>
    new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: finish }] }), {
      status: 200,
    });
}

function toolCall(id: string) {
  return () =>
    new Response(
      JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id,
              type: "function",
              function: { name: "get_checkins", arguments: JSON.stringify({ from: "2026-12-01", to: "2026-12-10" }) },
            }],
          },
          finish_reason: "tool_calls",
        }],
      }),
      { status: 200 },
    );
}

function failure(status: number) {
  return () =>
    new Response(JSON.stringify({ error: { message: "Incorrect API key provided: sk-secret", type: "x" } }), { status });
}

beforeAll(async () => {
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => env[name] },
    serve: (handler: Handler) => {
      handlers[current] = handler;
    },
  });
  // The path is a variable on purpose: tsconfig covers src only, and the
  // functions are Deno code that tsc cannot check (npm run check:functions does).
  for (const name of ["ai-chat", "ai-complete"]) {
    current = name;
    await import(/* @vite-ignore */ `../../supabase/functions/${name}/index.ts`);
  }
});

beforeEach(() => {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, {
    SUPABASE_URL: "http://supabase.test",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    OPENAI_API_KEY: "sk-test",
  });
  openAiCalls.length = 0;
  openAiScript = [];
  rpc.mockReset();
  rpc.mockImplementation((name: string) =>
    Promise.resolve({ data: name === "consume_ai_quota" ? [{ used: 1, allowed: true }] : null, error: null })
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      if (!String(url).startsWith("https://api.openai.com/")) throw new Error(`unexpected request to ${url}`);
      openAiCalls.push(JSON.parse(init.body));
      const next = openAiScript.shift();
      if (!next) throw new Error("the pretend OpenAI ran out of answers");
      return next();
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function post(name: string, body: unknown) {
  return handlers[name](
    new Request("http://functions.test", {
      method: "POST",
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

const refunds = () => rpc.mock.calls.filter(([name]) => name === "refund_ai_quota");

describe("the model helper", () => {
  it("defaults to gpt-6-luna and reads the setting", () => {
    expect(DEFAULT_MODEL).toBe("gpt-6-luna");
    expect(resolveModel(undefined)).toBe("gpt-6-luna");
    expect(resolveModel("  ")).toBe("gpt-6-luna");
    expect(resolveModel(" gpt-4o-mini ")).toBe("gpt-4o-mini");
  });

  it("asks gpt-6-luna for no thinking, the new token limit and no temperature", () => {
    const options = modelOptions("gpt-6-luna", { maxOutputTokens: 1200, temperature: 0.6 });
    expect(options).toEqual({ model: "gpt-6-luna", reasoning_effort: "none", max_completion_tokens: 1200 });
    expect(options).not.toHaveProperty("temperature");
    expect(options).not.toHaveProperty("max_tokens");
  });

  it.each(["gpt-4o-mini", "gpt-4o-mini-2024-07-18", "gpt-4o", "gpt-4.1-mini", "gpt-3.5-turbo"])(
    "keeps the old options for %s",
    (model) => {
      expect(modelOptions(model, { maxOutputTokens: 900, temperature: 0.4 })).toEqual({
        model,
        temperature: 0.4,
        max_tokens: 900,
      });
    },
  );
});

describe("ai-chat", () => {
  const ask = (extra: Record<string, unknown> = {}) => post("ai-chat", { message: "How is my recovery?", ...extra });

  it("answers a plain chat with gpt-6-luna and the new options", async () => {
    openAiScript = [reply("Rest well.")];
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ reply: "Rest well.", toolsUsed: [] });
    expect(openAiCalls[0]).toMatchObject({
      model: "gpt-6-luna",
      reasoning_effort: "none",
      max_completion_tokens: 1200,
      tool_choice: "auto",
    });
    expect(openAiCalls[0]).not.toHaveProperty("temperature");
    expect(openAiCalls[0]).not.toHaveProperty("max_tokens");
    expect(refunds()).toHaveLength(0);
  });

  it("uses the model named in OPENAI_MODEL, with the old options for gpt-4o-mini", async () => {
    env.OPENAI_MODEL = "gpt-4o-mini";
    openAiScript = [reply("Rest well.")];
    expect((await ask()).status).toBe(200);
    expect(openAiCalls[0]).toMatchObject({ model: "gpt-4o-mini", temperature: 0.6, max_tokens: 1200 });
    expect(openAiCalls[0]).not.toHaveProperty("reasoning_effort");
    expect(openAiCalls[0]).not.toHaveProperty("max_completion_tokens");
  });

  it("runs a tool round and sends the tool result back", async () => {
    openAiScript = [toolCall("call-1"), reply("Your readiness was 7.")];
    const body = await (await ask()).json();
    expect(body).toMatchObject({ reply: "Your readiness was 7.", toolsUsed: ["get_checkins"] });
    expect(openAiCalls).toHaveLength(2);
    const toolMessage = (openAiCalls[1].messages as Array<{ role: string; content: string }>).find(
      (message) => message.role === "tool",
    );
    expect(toolMessage?.content).toContain("2026-12-09");
    expect(openAiCalls[1]).toMatchObject({ tool_choice: "auto", reasoning_effort: "none" });
  });

  it("forces a final answer with tool_choice none after the last tool round", async () => {
    openAiScript = [toolCall("a"), toolCall("b"), toolCall("c"), reply("Here is the comparison.")];
    const body = await (await ask()).json();
    expect(body.reply).toBe("Here is the comparison.");
    expect(openAiCalls.map((call) => call.tool_choice)).toEqual(["auto", "auto", "auto", "none"]);
    expect(openAiCalls[3]).toMatchObject({ model: "gpt-6-luna", reasoning_effort: "none" });
  });

  it("sends a photo with low detail", async () => {
    openAiScript = [reply("That looks like a salad.")];
    const image = "data:image/jpeg;base64,AAAA";
    const response = await ask({ image });
    expect(await response.json()).toMatchObject({ reply: "That looks like a salad.", imageReceived: true });
    const user = (openAiCalls[0].messages as Array<{ role: string; content: unknown }>).at(-1)!;
    expect(user.content).toEqual([
      { type: "text", text: "How is my recovery?" },
      { type: "image_url", image_url: { url: image, detail: "low" } },
    ]);
  });

  it("answers an empty reply that stopped on the length limit with a friendly message and a refund", async () => {
    openAiScript = [reply("", "length")];
    const response = await ask();
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatch(/could not finish that request/i);
    expect(refunds()).toEqual([["refund_ai_quota", { p_user_id: "athlete-1" }]]);
  });

  it.each([
    [400, 502, /could not answer that just now/i],
    [429, 503, /busy right now/i],
    [500, 502, /could not answer that just now/i],
  ])("turns an OpenAI %i into a friendly %i and refunds once", async (upstream, status, message) => {
    openAiScript = [failure(upstream)];
    const response = await ask();
    const text = await response.text();
    expect(response.status).toBe(status);
    expect(JSON.parse(text).error).toMatch(message);
    expect(text).not.toContain("sk-secret");
    expect(refunds()).toHaveLength(1);
  });
});

describe("ai-complete", () => {
  const generate = (extra: Record<string, unknown> = {}) =>
    post("ai-complete", { prompt: "Make a plan.", task: "workout_plan", maxTokens: 1800, temperature: 0.4, ...extra });

  it("generates a plan with gpt-6-luna and the new options", async () => {
    openAiScript = [reply("The plan.")];
    const response = await generate();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "The plan." });
    expect(openAiCalls[0]).toMatchObject({
      model: "gpt-6-luna",
      reasoning_effort: "none",
      max_completion_tokens: 1800,
    });
    expect(openAiCalls[0]).not.toHaveProperty("temperature");
    expect(openAiCalls[0]).not.toHaveProperty("max_tokens");
    expect(refunds()).toHaveLength(0);
  });

  it("uses the model named in OPENAI_MODEL, with the old options for gpt-4o-mini", async () => {
    env.OPENAI_MODEL = "gpt-4o-mini";
    openAiScript = [reply("The plan.")];
    expect((await generate()).status).toBe(200);
    expect(openAiCalls[0]).toMatchObject({ model: "gpt-4o-mini", temperature: 0.4, max_tokens: 1800 });
    expect(openAiCalls[0]).not.toHaveProperty("max_completion_tokens");
  });

  it("answers an empty reply that stopped on the length limit with a friendly message and a refund", async () => {
    openAiScript = [reply("", "length")];
    const response = await generate();
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatch(/empty response/i);
    expect(refunds()).toEqual([["refund_ai_quota", { p_user_id: "athlete-1" }]]);
  });

  it.each([
    [400, 502, /failed to generate/i],
    [429, 503, /busy right now/i],
    [500, 502, /failed to generate/i],
  ])("turns an OpenAI %i into a friendly %i and refunds once", async (upstream, status, message) => {
    openAiScript = [failure(upstream)];
    const response = await generate();
    const text = await response.text();
    expect(response.status).toBe(status);
    expect(JSON.parse(text).error).toMatch(message);
    expect(text).not.toContain("sk-secret");
    expect(refunds()).toHaveLength(1);
  });
});
