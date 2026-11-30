import Anthropic from "@anthropic-ai/sdk";

const CLAUDE_MODEL = "claude-opus-5-5";
const OPENAI_MODEL = "gpt-4o-2024-08-06";
const CLOUDFLARE_TEXT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const CLOUDFLARE_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
export const MAX_SEO_IMAGE_BYTES = Math.floor(3.5 * 1024 * 1024);
const AI_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function imageInputError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function base64ByteLength(value) {
  const clean = String(value || "").replace(/\s/g, "");
  return Math.floor((clean.length * 3) / 4) - (clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0);
}

function validateAiImage(mime, base64) {
  const normalizedMime = String(mime || "").toLowerCase();
  if (!AI_IMAGE_MIME_TYPES.has(normalizedMime)) {
    throw imageInputError("The AI image must be JPEG, PNG or WebP. HEIC/HEIF photos must be converted in the browser first.");
  }
  if (base64ByteLength(base64) > MAX_SEO_IMAGE_BYTES) {
    throw imageInputError("The processed image is too large for AI analysis. Re-select it so the browser can optimise it.");
  }
}

async function readImageBytes(response) {
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_SEO_IMAGE_BYTES) throw imageInputError("The linked image is too large for AI analysis.");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_SEO_IMAGE_BYTES) {
      await reader.cancel();
      throw imageInputError("The linked image is too large for AI analysis.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export const SEO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["youtube", "tiktok", "facebook"],
  properties: {
    youtube: {
      type: "object",
      additionalProperties: false,
      required: ["title", "description", "keywords"],
      properties: {
        title: { type: "string", minLength: 20, maxLength: 70 },
        description: { type: "string", minLength: 80, maxLength: 300 },
        keywords: { type: "string", minLength: 20, maxLength: 500 }
      }
    },
    tiktok: {
      type: "object",
      additionalProperties: false,
      required: ["allInOne"],
      properties: { allInOne: { type: "string", minLength: 20, maxLength: 150 } }
    },
    facebook: {
      type: "object",
      additionalProperties: false,
      required: ["title", "descriptionAndTags"],
      properties: {
        title: { type: "string", minLength: 15, maxLength: 70 },
        descriptionAndTags: { type: "string", minLength: 50, maxLength: 240 }
      }
    }
  }
};

const SYSTEM_PROMPT = `You create accurate social metadata from only the facts supplied by the user or visibly present in an attached image.

Write distinct copy for each platform:
- YouTube title: lead with the exact searchable subject, 45-65 characters where natural. Description: 2 concise sentences, 100-300 characters. Keywords: 8-15 comma-separated phrases ordered from precise to broader discovery terms.
- TikTok allInOne: a natural hook plus 3-5 specific hashtags, maximum 150 characters. Do not force #fyp, #viral, or #trending unless those terms are genuinely relevant.
- Facebook title: clear and shareable, 30-60 characters where natural. descriptionAndTags: 80-180 characters of factual context followed by a blank line and 3-6 specific hashtags.

Adapt to the content category. Gaming copy should name the game, platform, mode or moment supplied. Local-business copy should name the service and location supplied. Product copy should focus on stated features and use cases. Tutorials should state the outcome and method.

Accuracy and quality rules:
- Never invent locations, prices, results, product features, people, gameplay events, dates, trends, or claims.
- Never claim content is live, new, official, best, proven, or viral unless the input says so.
- Avoid filler such as exciting, amazing, must watch, game-changing, ultimate, you won't believe, and generic calls for likes or follows.
- Prefer concrete search phrases over broad social-media tags.
- Do not repeat the same opening, title, or hashtag set across platforms.
- Return only the requested JSON object.`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function text(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function hashtagCount(value) {
  return (String(value).match(/(^|\s)#[\p{L}\p{N}_]+/gu) || []).length;
}

function validateSeo(value) {
  const errors = [];
  const yt = value?.youtube;
  const tt = value?.tiktok;
  const fb = value?.facebook;
  if (!yt || !tt || !fb) errors.push("all platform objects are required");
  const fields = [
    ["youtube.title", yt?.title, 20, 70],
    ["youtube.description", yt?.description, 80, 300],
    ["youtube.keywords", yt?.keywords, 20, 500],
    ["tiktok.allInOne", tt?.allInOne, 20, 150],
    ["facebook.title", fb?.title, 15, 70],
    ["facebook.descriptionAndTags", fb?.descriptionAndTags, 50, 240]
  ];
  for (const [name, raw, min, max] of fields) {
    const valueText = text(raw);
    if (valueText.length < min || valueText.length > max) errors.push(`${name} must be ${min}-${max} characters`);
  }
  const keywords = String(yt?.keywords || "").split(",").map(text).filter(Boolean);
  if (keywords.length < 8 || keywords.length > 15) errors.push("youtube.keywords must contain 8-15 phrases");
  const tikTokTags = hashtagCount(tt?.allInOne);
  if (tikTokTags < 3 || tikTokTags > 5) errors.push("tiktok.allInOne must contain 3-5 hashtags");
  const facebookTags = hashtagCount(fb?.descriptionAndTags);
  if (facebookTags < 3 || facebookTags > 6) errors.push("facebook.descriptionAndTags must contain 3-6 hashtags");
  return errors;
}

function cleanSeo(value) {
  return {
    youtube: {
      title: text(value.youtube.title),
      description: text(value.youtube.description),
      keywords: String(value.youtube.keywords).split(",").map(text).filter(Boolean).join(", ")
    },
    tiktok: { allInOne: text(value.tiktok.allInOne) },
    facebook: {
      title: text(value.facebook.title),
      descriptionAndTags: String(value.facebook.descriptionAndTags).trim().replace(/\n{3,}/g, "\n\n")
    }
  };
}

function fillRelevantHashtags(value, input) {
  const copy = structuredClone(value);
  const topic = text(input.topic);
  if (text(copy?.youtube?.title).length < 20) copy.youtube.title = topic.slice(0, 70);
  if (text(copy?.youtube?.description).length < 80) copy.youtube.description = `${text(copy.youtube.description)} ${topic}.`.trim().slice(0, 300);
  if (text(copy?.facebook?.title).length < 15) copy.facebook.title = text(copy.youtube.title).slice(0, 70);
  const keywordTags = String(copy?.youtube?.keywords || "").split(",").map(text).filter(Boolean)
    .map((keyword) => `#${keyword.replace(/[^\p{L}\p{N}]/gu, "")}`).filter((tag) => tag.length > 2);
  for (const [platform, field, maximum, maxLength, separator] of [["tiktok", "allInOne", 5, 150, " "], ["facebook", "descriptionAndTags", 6, 240, "\n\n"]]) {
    let current = String(copy?.[platform]?.[field] || "").trim();
    const tagMap = new Map();
    for (const tag of keywordTags) {
      if (tagMap.size >= maximum) break;
      if (!tagMap.has(tag.toLowerCase())) tagMap.set(tag.toLowerCase(), tag);
    }
    const tags = [...tagMap.values()].slice(0, maximum).join(" ");
    let body = text(current.replace(/#[\p{L}\p{N}_]+/gu, ""));
    if (body.length < (platform === "tiktok" ? 10 : 30)) body = `${topic}. ${body}`.trim();
    const bodyLimit = Math.max(1, maxLength - separator.length - tags.length);
    copy[platform][field] = `${body.slice(0, bodyLimit).trim()}${separator}${tags}`.trim();
  }
  return copy;
}

function parseModelOutput(result) {
  if (result && typeof result === "object" && result.youtube) return result;
  const raw = typeof result === "string"
    ? result
    : result?.response ?? result?.result?.response ?? result?.choices?.[0]?.message?.content;
  if (raw && typeof raw === "object") return raw;
  const source = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Model returned no JSON object");
  return JSON.parse(source.slice(start, end + 1));
}

function modelText(result) {
  if (typeof result === "string") return result.trim();
  const value = result?.response ?? result?.result?.response ?? result?.choices?.[0]?.message?.content;
  return typeof value === "string" ? value.trim() : "";
}

function brandContext(input) {
  const parts = [
    input.folderName && `Brand/channel: ${input.folderName}`,
    input.youtubeChannel && `YouTube channel: ${input.youtubeChannel}`,
    input.facebookAccount && `Facebook account: ${input.facebookAccount}`,
    input.tiktokAccount && `TikTok account: ${input.tiktokAccount}`
  ].filter(Boolean);
  return parts.length ? `Account context (use only when relevant): ${parts.join("; ")}.\n\n` : "";
}

function userPrompt(input, repairErrors = []) {
  const topic = text(input.topic) || "Describe only what can be confirmed from the image.";
  const repair = repairErrors.length
    ? `\n\nYour previous result failed validation: ${repairErrors.join("; ")}. Return a corrected complete object.`
    : "";
  return `${brandContext(input)}Content supplied by the user:\n${topic}${repair}`;
}

async function retry(operation, { attempts = 2 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(200 * attempt);
    }
  }
  throw lastError;
}

// Claude structured outputs don't accept string length limits, so they are
// stripped here and enforced afterwards by validateSeo().
function withoutLengthLimits(schema) {
  if (Array.isArray(schema)) return schema.map(withoutLengthLimits);
  if (!schema || typeof schema !== "object") return schema;
  const copy = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "minLength" || key === "maxLength") continue;
    copy[key] = withoutLengthLimits(value);
  }
  return copy;
}
const CLAUDE_SEO_SCHEMA = withoutLengthLimits(SEO_SCHEMA);

async function callClaude(env, input, repairErrors) {
  if (!env.ANTHROPIC_API_KEY) throw new Error("Claude is not configured");
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 45_000 });
  const content = [{ type: "text", text: userPrompt(input, repairErrors) }];
  if (input.imageBase64) {
    content.unshift({ type: "image", source: { type: "base64", media_type: input.imageMimeType || "image/jpeg", data: input.imageBase64 } });
  }
  const response = await client.beta.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content }],
    output_config: { effort: "low", format: { type: "json_schema", schema: CLAUDE_SEO_SCHEMA } }
  });
  if (response.stop_reason === "refusal") throw new Error(`Claude declined: ${response.stop_details?.category || "refusal"}`);
  if (response.stop_reason === "max_tokens") throw new Error("Claude response was cut off");
  const textBlock = response.content.find((block) => block.type === "text");
  if (!textBlock) throw new Error("Claude returned no text");
  return parseModelOutput(textBlock.text);
}

async function callOpenAI(env, input, repairErrors) {
  if (!env.OPENAI_API_KEY) {
    if (!env.OPENAI_BASELINE_URL) throw new Error("OpenAI is not configured");
    const response = await fetch(env.OPENAI_BASELINE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-seo-preview": "isolated-uploader-preview" },
      body: JSON.stringify({
        topic: input.topic,
        image_url: input.imageDataUrl || "",
        folder_name: input.folderName,
        youtube_channel: input.youtubeChannel,
        facebook_account: input.facebookAccount,
        tiktok_account: input.tiktokAccount
      })
    });
    const result = await response.json();
    if (!response.ok || result?.provider !== "openai" || !result?.data) {
      throw new Error(result?.error || `OpenAI preview baseline returned ${result?.provider || response.status}`);
    }
    return result.data;
  }
  const content = [{ type: "text", text: userPrompt(input, repairErrors) }];
  if (input.imageDataUrl) content.unshift({ type: "image_url", image_url: { url: input.imageDataUrl } });
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature: 0.35,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: input.imageDataUrl ? content : content[0].text }],
      response_format: {
        type: "json_schema",
        json_schema: { name: "social_seo", strict: true, schema: SEO_SCHEMA }
      }
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    const error = new Error(`OpenAI API ${response.status}: ${detail.slice(0, 180)}`);
    error.status = response.status;
    throw error;
  }
  return parseModelOutput(await response.json());
}

async function callCloudflare(env, input, repairErrors, model = CLOUDFLARE_TEXT_MODEL) {
  if (!env.AI?.run) throw new Error("Cloudflare Workers AI is not configured");
  const hasImage = Boolean(input.imageBase64);
  let effectiveInput = input;
  if (hasImage) {
    const visionResult = await env.AI.run(CLOUDFLARE_VISION_MODEL, {
      messages: [
        { role: "system", content: "Describe only facts visibly present in the image. Do not infer names, places, brands, events, or claims that cannot be seen." },
        { role: "user", content: "Give a concise factual description for a social SEO writer, including visible subjects, setting, colours, composition, and any readable text." }
      ],
      image: input.imageDataUrl || `data:${input.imageMimeType || "image/jpeg"};base64,${input.imageBase64}`,
      temperature: 0.1,
      max_tokens: 350
    });
    const description = modelText(visionResult);
    if (!description) throw new Error("Cloudflare vision returned no image description");
    effectiveInput = { ...input, topic: `${text(input.topic)}\nVisible image content: ${description}`.trim() };
  }
  const request = {
    messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userPrompt(effectiveInput, repairErrors) }],
    temperature: 0.35,
    max_tokens: 850,
    response_format: { type: "json_schema", json_schema: SEO_SCHEMA }
  };
  return parseModelOutput(await env.AI.run(model, request));
}

async function generateValidated(provider, env, input, options = {}) {
  const startedAt = Date.now();
  let validationErrors = [];
  let attempts = 0;
  const data = await retry(async () => {
    attempts += 1;
    const rawCandidate = provider === "claude"
      ? await callClaude(env, input, validationErrors)
      : provider === "openai"
        ? await callOpenAI(env, input, validationErrors)
        : await callCloudflare(env, input, validationErrors, options.cloudflareModel);
    // Only rebuild hashtags when the model's own output breaks a rule; running
    // the repair on valid output replaced good hashtags and truncated captions.
    const candidate = validateSeo(rawCandidate).length ? fillRelevantHashtags(rawCandidate, input) : rawCandidate;
    validationErrors = validateSeo(candidate);
    if (validationErrors.length) throw new Error(`Invalid SEO output: ${validationErrors.join("; ")}`);
    return cleanSeo(candidate);
  });
  return { data, attempts, durationMs: Date.now() - startedAt };
}

export function makeLocalFallback(topic) {
  const subject = text(topic) || "Short video";
  const title = subject.length > 62 ? `${subject.slice(0, 59).trim()}…` : subject;
  const terms = [...new Set(subject.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter((word) => word.length > 2))].slice(0, 10);
  const tags = terms.slice(0, 4).map((word) => `#${word.replace(/-/g, "")}`).join(" ") || "#video #creator #content";
  return {
    youtube: {
      title,
      description: `${subject}. This description uses only the details supplied and can be edited before publishing.`,
      keywords: [...terms, "video guide", "creator video"].slice(0, 10).join(", ")
    },
    tiktok: { allInOne: `${title} ${tags}`.slice(0, 150) },
    facebook: { title, descriptionAndTags: `${subject}.\n\n${tags}` }
  };
}

export async function generateSeo(env, input, options = {}) {
  // Claude first; OpenAI stays as a paid backup while it is still configured;
  // Cloudflare Workers AI is the free emergency fallback.
  const order = options.provider ? [options.provider] : ["claude", "openai", "cloudflare"];
  const failures = [];
  for (const provider of order) {
    try {
      const result = await generateValidated(provider, env, input, options);
      return {
        success: true,
        data: result.data,
        provider,
        fallbackUsed: provider !== "claude",
        telemetry: { provider, model: provider === "claude" ? CLAUDE_MODEL : provider === "openai" ? OPENAI_MODEL :(input.imageBase64 ? `${CLOUDFLARE_VISION_MODEL} + ${options.cloudflareModel || CLOUDFLARE_TEXT_MODEL}` : (options.cloudflareModel || CLOUDFLARE_TEXT_MODEL)), attempts: result.attempts, durationMs: result.durationMs, failures }
      };
    } catch (error) {
      failures.push({ provider, reason: String(error?.message || error).slice(0, 240) });
      console.error("SEO provider failed", { provider, reason: failures.at(-1).reason });
    }
  }
  if (options.provider) throw new Error(`${options.provider} failed: ${failures[0]?.reason || "unknown error"}`);
  return {
    success: true,
    data: makeLocalFallback(input.topic),
    provider: "local",
    fallbackUsed: true,
    telemetry: { provider: "local", model: "deterministic-v2", attempts: 0, durationMs: 0, failures }
  };
}

export async function normalizeSeoInput(payload = {}) {
  const imageBase64 = payload.image_base64 || "";
  const extension = String(payload.image_filename || "").toLowerCase().split(".").pop();
  const imageMimeType = extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : "image/jpeg";
  const normalized = {
    topic: payload.topic ?? payload.prompt ?? "",
    folderName: payload.folder_name || "",
    youtubeChannel: payload.youtube_channel || "",
    facebookAccount: payload.facebook_account || "",
    tiktokAccount: payload.tiktok_account || "",
    imageBase64,
    imageMimeType,
    imageDataUrl: payload.image_url || (imageBase64 ? `data:${imageMimeType};base64,${imageBase64}` : "")
  };
  if (!normalized.imageBase64 && normalized.imageDataUrl && !normalized.imageDataUrl.startsWith("data:")) {
    let remoteUrl;
    try {
      remoteUrl = new URL(normalized.imageDataUrl);
    } catch (_) {
      throw imageInputError("The linked image URL is invalid.");
    }
    if (!['http:', 'https:'].includes(remoteUrl.protocol)) throw imageInputError("The linked image URL must use HTTP or HTTPS.");
    const response = await fetch(normalized.imageDataUrl);
    if (!response.ok) throw new Error(`Image download failed with status ${response.status}`);
    const mime = (response.headers.get("content-type") || "image/jpeg").split(";")[0];
    const declaredSize = Number(response.headers.get("content-length") || 0);
    if (declaredSize > MAX_SEO_IMAGE_BYTES) throw imageInputError("The linked image is too large for AI analysis.");
    if (!AI_IMAGE_MIME_TYPES.has(mime.toLowerCase())) throw imageInputError("The linked image must be JPEG, PNG or WebP.");
    const bytes = await readImageBytes(response);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    normalized.imageBase64 = btoa(binary);
    normalized.imageMimeType = mime;
    normalized.imageDataUrl = `data:${mime};base64,${normalized.imageBase64}`;
  } else if (normalized.imageDataUrl.startsWith("data:") && !normalized.imageBase64) {
    const match = normalized.imageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw imageInputError("The processed image data is invalid. Re-select the photo and try again.");
    normalized.imageMimeType = match[1];
    normalized.imageBase64 = match[2];
  }
  if (normalized.imageBase64) validateAiImage(normalized.imageMimeType, normalized.imageBase64);
  return normalized;
}

export const SEO_MODELS = { claude: CLAUDE_MODEL, openai: OPENAI_MODEL, cloudflareText: CLOUDFLARE_TEXT_MODEL, cloudflareVision: CLOUDFLARE_VISION_MODEL };
