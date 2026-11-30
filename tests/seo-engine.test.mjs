import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { generateSeo, makeLocalFallback, normalizeSeoInput, SEO_MODELS, SEO_SCHEMA, MAX_SEO_IMAGE_BYTES } from "../services/seoEngine.mjs";

const validSeo = {
  youtube: {
    title: "FIFA Street 2 PS2 Skills and Match Gameplay",
    description: "Watch FIFA Street 2 gameplay on PS2, featuring street football matches and skill moves. See how the classic game plays on original hardware.",
    keywords: "FIFA Street 2, FIFA Street 2 PS2, PS2 gameplay, street football game, FIFA gameplay, retro football games, PlayStation 2 games, EA Sports Big"
  },
  tiktok: { allInOne: "FIFA Street 2 skills on PS2 ⚽ #FIFAStreet2 #PS2Gaming #RetroGaming" },
  facebook: {
    title: "FIFA Street 2 Gameplay on PS2",
    descriptionAndTags: "Street football matches and skill moves from FIFA Street 2 on PlayStation 2.\n\n#FIFAStreet2 #PS2Gaming #RetroFootball"
  }
};

function openAiResponse(data = validSeo, status = 200) {
  return new Response(JSON.stringify(status === 200
    ? { choices: [{ message: { content: JSON.stringify(data) } }] }
    : { error: { message: "failed" } }), { status, headers: { "content-type": "application/json" } });
}

function claudeResponse(data = validSeo, { stopReason = "end_turn" } = {}) {
  return new Response(JSON.stringify({
    id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5",
    content: stopReason === "refusal" ? [] : [{ type: "text", text: JSON.stringify(data) }],
    stop_reason: stopReason, stop_details: stopReason === "refusal" ? { type: "refusal", category: null, explanation: null } : null,
    usage: { input_tokens: 10, output_tokens: 10 }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

test("uses Claude structured output first, before OpenAI and Cloudflare", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), headers: new Headers(init.headers) });
    return claudeResponse();
  };
  let cloudflareCalls = 0;
  try {
    const result = await generateSeo({ ANTHROPIC_API_KEY: "test", OPENAI_API_KEY: "test", AI: { run: async () => { cloudflareCalls += 1; } } }, { topic: "FIFA Street 2 PS2 gameplay" });
    assert.equal(result.provider, "claude");
    assert.equal(result.fallbackUsed, false);
    assert.equal(result.telemetry.model, SEO_MODELS.claude);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /api\.anthropic\.com\/v1\/messages/);
    assert.equal(calls[0].body.model, "claude-opus-5-5");
    assert.equal(calls[0].body.output_config.format.type, "json_schema");
    assert.ok(!JSON.stringify(calls[0].body.output_config.format.schema).includes("Length"), "length limits are stripped for Claude");
    assert.equal(calls[0].body.fallbacks, "default");
    assert.equal(cloudflareCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sends the uploaded image to Claude as a base64 image block", async () => {
  const input = await normalizeSeoInput({ topic: "Phone photo", image_url: "data:image/jpeg;base64,/9j/2Q==" });
  const originalFetch = globalThis.fetch;
  let content;
  globalThis.fetch = async (_url, init) => { content = JSON.parse(init.body).messages[0].content; return claudeResponse(); };
  try {
    const result = await generateSeo({ ANTHROPIC_API_KEY: "test" }, input, { provider: "claude" });
    assert.equal(result.provider, "claude");
    assert.deepEqual(content[0], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/2Q==" } });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("falls back to OpenAI when Claude declines", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => String(url).includes("anthropic") ? claudeResponse(validSeo, { stopReason: "refusal" }) : openAiResponse();
  try {
    const result = await generateSeo({ ANTHROPIC_API_KEY: "test", OPENAI_API_KEY: "test" }, { topic: "FIFA Street 2 PS2 gameplay" });
    assert.equal(result.provider, "openai");
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.telemetry.failures[0].provider, "claude");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uses pinned GPT-4o structured output before Cloudflare", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (_url, init) => {
    requestBody = JSON.parse(init.body);
    return openAiResponse();
  };
  let cloudflareCalls = 0;
  try {
    const result = await generateSeo({ OPENAI_API_KEY: "test", AI: { run: async () => { cloudflareCalls += 1; } } }, { topic: "FIFA Street 2 PS2 gameplay" });
    assert.equal(result.provider, "openai");
    assert.equal(result.telemetry.model, SEO_MODELS.openai);
    assert.equal(requestBody.response_format.type, "json_schema");
    assert.equal(requestBody.response_format.json_schema.strict, true);
    assert.deepEqual(requestBody.response_format.json_schema.schema, SEO_SCHEMA);
    assert.equal(cloudflareCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("falls back to Cloudflare and supplies its JSON schema", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => openAiResponse({}, 429);
  let cloudflareRequest;
  try {
    const result = await generateSeo({ OPENAI_API_KEY: "test", AI: { run: async (_model, request) => {
      cloudflareRequest = request;
      return { response: JSON.stringify(validSeo) };
    } } }, { topic: "FIFA Street 2 PS2 gameplay" });
    assert.equal(result.provider, "cloudflare");
    assert.equal(result.fallbackUsed, true);
    assert.deepEqual(result.telemetry.failures.map(({ provider }) => provider), ["claude", "openai"]);
    assert.equal(cloudflareRequest.response_format.type, "json_schema");
    assert.deepEqual(cloudflareRequest.response_format.json_schema, SEO_SCHEMA);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("retries output that fails complete-field validation", async () => {
  let attempts = 0;
  const result = await generateSeo({ AI: { run: async () => {
    attempts += 1;
    return { response: JSON.stringify(attempts === 1 ? { youtube: { title: "partial" } } : validSeo) };
  } } }, { topic: "FIFA Street 2 PS2 gameplay" }, { provider: "cloudflare" });
  assert.equal(attempts, 2);
  assert.equal(result.telemetry.attempts, 2);
});

test("repairs a short Facebook caption from supplied facts", async () => {
  const shortFacebook = structuredClone(validSeo);
  shortFacebook.facebook.descriptionAndTags = "#FIFAStreet2 #PS2Gaming";
  const result = await generateSeo({ AI: { run: async () => ({ response: JSON.stringify(shortFacebook) }) } }, { topic: "FIFA Street 2 PS2 gameplay featuring street football skills and matches" }, { provider: "cloudflare" });
  assert.equal(result.telemetry.attempts, 1);
  assert.match(result.data.facebook.descriptionAndTags, /FIFA Street 2 PS2 gameplay/);
  assert.ok((result.data.facebook.descriptionAndTags.match(/#/g) || []).length >= 3);
});

test("uses deterministic local output only after every provider fails", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => openAiResponse({}, 500);
  try {
    const result = await generateSeo({ OPENAI_API_KEY: "test", AI: { run: async () => { throw new Error("AI unavailable"); } } }, { topic: "Bicycle inner tube tutorial" });
    assert.equal(result.provider, "local");
    assert.deepEqual(result.telemetry.failures.map(({ provider }) => provider), ["claude", "openai", "cloudflare"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes uploaded image input without exposing credentials", async () => {
  const input = await normalizeSeoInput({ prompt: "Product demo", image_base64: "YWJj", image_filename: "demo.png" });
  assert.equal(input.topic, "Product demo");
  assert.equal(input.imageMimeType, "image/png");
  assert.equal(input.imageDataUrl, "data:image/png;base64,YWJj");
});

test("passes an AI-compatible image to both OpenAI and Cloudflare vision", async () => {
  const dataUrl = "data:image/jpeg;base64,/9j/2Q==";
  const input = await normalizeSeoInput({ topic: "Phone photo", image_url: dataUrl });
  const originalFetch = globalThis.fetch;
  let openAiImage;
  globalThis.fetch = async (_url, init) => {
    openAiImage = JSON.parse(init.body).messages[1].content[0].image_url.url;
    return openAiResponse();
  };
  try {
    const openAi = await generateSeo({ OPENAI_API_KEY: "test" }, input, { provider: "openai" });
    assert.equal(openAi.provider, "openai");
    assert.equal(openAiImage, dataUrl);
  } finally {
    globalThis.fetch = originalFetch;
  }
  let cloudflareModel;
  let cloudflareImage;
  let cloudflareCalls = 0;
  const cloudflare = await generateSeo({ AI: { run: async (model, request) => {
    cloudflareCalls += 1;
    cloudflareModel = model;
    if (request.image) {
      cloudflareImage = request.image;
      return { response: "A colourful abstract landscape with diagonal textured lines." };
    }
    return { response: JSON.stringify(validSeo) };
  } } }, input, { provider: "cloudflare" });
  assert.equal(cloudflare.provider, "cloudflare");
  assert.equal(cloudflareCalls, 2);
  assert.equal(cloudflareModel, SEO_MODELS.cloudflareText);
  assert.equal(cloudflareImage, dataUrl);
  assert.match(cloudflare.telemetry.model, /llama-3\.2-11b-vision-instruct.*llama-3\.3-70b/s);
});

test("isolated preview can use the production OpenAI baseline without a copied API key", async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async (url, init) => {
    forwarded = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ success: true, provider: "openai", data: validSeo }), {
      headers: { "content-type": "application/json" }
    });
  };
  try {
    const result = await generateSeo({ OPENAI_BASELINE_URL: "https://example.test/api/generate-premium-seo" }, {
      topic: "Phone photo",
      imageDataUrl: "data:image/jpeg;base64,/9j/2Q==",
      imageBase64: "/9j/2Q==",
      imageMimeType: "image/jpeg"
    }, { provider: "openai" });
    assert.equal(result.provider, "openai");
    assert.equal(forwarded.url, "https://example.test/api/generate-premium-seo");
    assert.equal(forwarded.body.image_url, "data:image/jpeg;base64,/9j/2Q==");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("production configuration does not enable provider overrides", async () => {
  const config = fs.readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const productionSection = config.split("[env.preview]")[0];
  assert.doesNotMatch(productionSection, /ALLOW_SEO_PROVIDER_OVERRIDE/);
});

test("rejects oversized, malformed and HEIC image payloads before calling AI", async () => {
  await assert.rejects(
    normalizeSeoInput({ image_url: `data:image/jpeg;base64,${"A".repeat(Math.ceil((MAX_SEO_IMAGE_BYTES + 1) * 4 / 3))}` }),
    /too large/i
  );
  await assert.rejects(normalizeSeoInput({ image_url: "data:image/heic;base64,YWJj" }), /converted in the browser/i);
  await assert.rejects(normalizeSeoInput({ image_url: "data:image/jpeg,not-base64" }), /invalid/i);
});

test("stops downloading a linked image when streaming exceeds the SEO limit", async () => {
  const originalFetch = globalThis.fetch;
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
    },
    cancel() { cancelled = true; }
  }), { headers: { "content-type": "image/jpeg" } });
  try {
    await assert.rejects(normalizeSeoInput({ image_url: "https://images.example/photo.jpg" }), /too large/i);
    assert.equal(cancelled, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects linked-image URL schemes that cannot be safely fetched", async () => {
  await assert.rejects(normalizeSeoInput({ image_url: "file:///private/photo.jpg" }), /HTTP or HTTPS/);
});

test("local fallback avoids generic viral and engagement filler", () => {
  const output = JSON.stringify(makeLocalFallback("Handmade jewellery phone photography tutorial")).toLowerCase();
  for (const phrase of ["must watch", "viral", "trending", "fyp", "like and follow"]) assert.equal(output.includes(phrase), false);
});

test("keeps the model's own hashtags and caption when output is already valid", async () => {
  const result = await generateSeo({ AI: { run: async () => ({ response: JSON.stringify(validSeo) }) } }, { topic: "FIFA Street 2 PS2 gameplay" }, { provider: "cloudflare" });
  assert.equal(result.data.tiktok.allInOne, validSeo.tiktok.allInOne);
  assert.equal(result.data.facebook.descriptionAndTags, validSeo.facebook.descriptionAndTags);
});
