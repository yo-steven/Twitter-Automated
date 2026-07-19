"use strict";
require("dotenv").config();

const express = require("express");
const rateLimit = require("express-rate-limit");
const cookieParser = require("cookie-parser");
const fetch = require("node-fetch");
const xml2js = require("xml2js");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);

const GEMINI_MODEL = "gemini-2.5-flash";
const NAVAL_HANDLE = "naval";
const CACHE_TTL_MS = 30 * 60 * 1000;

app.use(express.json());
app.use(cookieParser());

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests — slow down." },
});
app.use("/api/", apiLimiter);

// ─── Auth ──────────────────────────────────────────────────────────────────────
const requireAuth = (req, res, next) => {
  const pw = process.env.APP_PASSWORD;
  if (pw && req.cookies?.auth === pw) return next();
  res.status(401).json({ error: "Not authenticated" });
};

app.post("/api/login", (req, res) => {
  const { password } = req.body;
  if (!process.env.APP_PASSWORD)
    return res.status(500).json({ error: "APP_PASSWORD not set" });
  if (password === process.env.APP_PASSWORD) {
    res.cookie("auth", password, {
      httpOnly: true,
      maxAge: 7 * 24 * 60 * 60 * 1000,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
    });
    return res.json({ success: true });
  }
  res.status(401).json({ error: "Wrong password" });
});

app.post("/api/logout", (req, res) => {
  res.clearCookie("auth");
  res.json({ success: true });
});

app.get("/api/check", requireAuth, (req, res) => res.json({ ok: true }));

// ─── Naval Tweets ──────────────────────────────────────────────────────────────
const NAVAL_USER_ID = "745273";

const NITTER_INSTANCES = [
  "https://nitter.poast.org",
  "https://xcancel.com",
  "https://nitter.privacydev.net",
  "https://nitter.1d4.us",
  "https://lightbrd.com",
  "https://nitter.rawbit.ninja",
];

const NAVAL_FALLBACK = [
  "Seek wealth, not money or status. Wealth is having assets that earn while you sleep.",
  "You're not going to get rich renting out your time. You must own equity — a piece of a business, real estate, or intellectual property.",
  "Play long-term games with long-term people.",
  "If you can't decide, the answer is no.",
  "A calm mind, a fit body, a house full of love. These things cannot be bought — they must be earned.",
  "Read what you love until you love to read.",
  "Specific knowledge is knowledge you cannot be trained for. If society can train you, it can train someone else and replace you.",
  "The most important skill for getting rich is becoming a perpetual learner.",
  "Happiness is a choice and a skill. You can dedicate yourself to learning it.",
  "Code and media are permissionless leverage. An army of robots is freely available — packed in data centers for you.",
  "Give me a lever long enough and a place to stand and I will move the earth. The internet is that lever.",
  "Forty years of freedom beats forty years of a cage.",
  "If you secretly despise wealth, it will elude you.",
  "Don't partner with cynics and pessimists. Their beliefs are self-fulfilling.",
  "All the returns in life — wealth, relationships, knowledge — come from compound interest.",
  "Desire is a contract you make with yourself to be unhappy until you get what you want.",
  "Escape competition through authenticity.",
  "The internet has massively broadened the possible space of careers. Most people haven't figured this out yet.",
  "Make money so you can stop thinking about money.",
  "The three most harmful addictions are heroin, carbohydrates, and a monthly salary.",
];

async function fetchWithTimeout(url, options = {}, ms = 7000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(id);
    return res;
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

async function tryTwitterApiIO() {
  const key = process.env.twitterapiKEY;
  if (!key) throw new Error("twitterapiKEY not set — skipping");
  const res = await fetchWithTimeout(
    `https://api.twitterapi.io/twitter/user/tweet_timeline?userId=${NAVAL_USER_ID}&count=15`,
    { headers: { "X-API-Key": key } },
    10000,
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`twitterapi.io HTTP ${res.status}: ${txt.slice(0, 100)}`);
  }
  const data = await res.json();
  if (data.status === "error")
    throw new Error(`twitterapi.io error: ${data.message}`);
  if (!Array.isArray(data.data?.tweets))
    throw new Error(`Unexpected shape: ${JSON.stringify(data).slice(0, 150)}`);
  const tweets = data.data.tweets
    .filter((t) => !t.retweeted_tweet && t.text && t.text.length > 20)
    .map((t) => ({
      id: t.id || String(Math.random()),
      text: t.text.replace(/https?:\/\/t\.co\/\S+/g, "").trim(),
      date: t.createdAt || "",
      source: "twitterapi.io",
    }));
  if (tweets.length === 0) throw new Error("No usable tweets");
  return tweets;
}

async function tryTwitterScraper() {
  const { Scraper } = require("@the-convocation/twitter-scraper");
  const scraper = new Scraper();
  const tweets = [];
  const iter = scraper.getTweets(NAVAL_HANDLE, 30);
  const deadline = Date.now() + 12000;
  for await (const tweet of iter) {
    if (Date.now() > deadline) break;
    if (
      !tweet.isRetweet &&
      !tweet.isPin &&
      tweet.text &&
      tweet.text.length > 20
    ) {
      tweets.push({
        id: tweet.id || String(Date.now() + tweets.length),
        text: tweet.text.replace(/https?:\/\/t\.co\/\S+/g, "").trim(),
        date: tweet.timeParsed ? tweet.timeParsed.toISOString() : "",
        source: "twitter-scraper (top tweets, not chronological)",
      });
      if (tweets.length >= 15) break;
    }
  }
  if (tweets.length === 0) throw new Error("No tweets returned");
  return tweets;
}

async function tryNitterRSS(instance) {
  const res = await fetchWithTimeout(
    `${instance}/${NAVAL_HANDLE}/rss`,
    {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "application/rss+xml, application/xml, text/xml, */*",
      },
    },
    7000,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  if (!xml.includes("<rss") && !xml.includes("<feed"))
    throw new Error("Not valid RSS");
  const parsed = await xml2js.parseStringPromise(xml, { explicitArray: true });
  const items = parsed?.rss?.channel?.[0]?.item || [];
  const tweets = items
    .map((item, i) => {
      const raw = (item.description?.[0] || item.title?.[0] || "").toString();
      const clean = raw
        .replace(/<[^>]*>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/https?:\/\/\S+/g, "")
        .trim();
      return {
        id: item.guid?.[0] || String(i),
        text: clean,
        date: item.pubDate?.[0] || "",
        source: instance,
      };
    })
    .filter((t) => t.text.length > 20 && !t.text.startsWith("RT "));
  if (tweets.length === 0) throw new Error("No usable tweets");
  return tweets;
}

let tweetCache = null;
let tweetCacheTime = 0;

async function fetchNavalTweets() {
  if (tweetCache && Date.now() - tweetCacheTime < CACHE_TTL_MS)
    return tweetCache;

  try {
    console.log("[Naval] Trying twitterapi.io...");
    const tweets = await tryTwitterApiIO();
    console.log(`[Naval] ✅ twitterapi.io: ${tweets.length} tweets`);
    const result = {
      tweets,
      method: "Live @naval (chronological via twitterapi.io)",
    };
    tweetCache = result;
    tweetCacheTime = Date.now();
    return result;
  } catch (e) {
    console.log(`[Naval] ❌ twitterapi.io: ${e.message}`);
  }

  try {
    console.log("[Naval] Trying twitter-scraper...");
    const tweets = await tryTwitterScraper();
    console.log(`[Naval] ✅ twitter-scraper: ${tweets.length} tweets`);
    const result = {
      tweets,
      method: "Live @naval (top tweets — add twitterapiKEY for chronological)",
    };
    tweetCache = result;
    tweetCacheTime = Date.now();
    return result;
  } catch (e) {
    console.log(`[Naval] ❌ twitter-scraper: ${e.message}`);
  }

  for (const instance of NITTER_INSTANCES) {
    try {
      console.log(`[Naval] Trying ${instance}...`);
      const tweets = await tryNitterRSS(instance);
      console.log(`[Naval] ✅ ${instance}: ${tweets.length} tweets`);
      const result = {
        tweets,
        method: `Live via ${instance.replace("https://", "")}`,
      };
      tweetCache = result;
      tweetCacheTime = Date.now();
      return result;
    } catch (e) {
      console.log(`[Naval] ❌ ${instance}: ${e.message}`);
    }
  }

  console.log("[Naval] ⚠️  Using fallback quotes");
  const shuffled = [...NAVAL_FALLBACK].sort(() => Math.random() - 0.5);
  const result = {
    tweets: shuffled
      .slice(0, 15)
      .map((text, i) => ({
        id: String(i),
        text,
        date: "classic",
        source: "fallback",
      })),
    method: "Curated Naval quotes (live fetch unavailable)",
  };
  tweetCache = result;
  tweetCacheTime = Date.now() - CACHE_TTL_MS + 5 * 60 * 1000;
  return result;
}

app.get("/api/naval", requireAuth, async (req, res) => {
  try {
    res.json(await fetchNavalTweets());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── FEED — Twitter Home Timeline ─────────────────────────────────────────────
// Lazy-initialised scraper session. Reused across requests.
let feedScraper = null;
let feedScraperReady = false;
let feedScraperLoading = false;

async function getTwitterSession() {
  if (feedScraper && feedScraperReady) return feedScraper;
  if (feedScraperLoading) {
    const deadline = Date.now() + 20000;
    while (feedScraperLoading && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
    }
    if (feedScraper && feedScraperReady) return feedScraper;
    throw new Error("Twitter session initialisation timed out");
  }

  // ── Cookie-based auth (recommended — bypasses Cloudflare entirely) ──────────
  // Set TWITTER_COOKIES in Replit Secrets as:
  //   auth_token=YOUR_VALUE; ct0=YOUR_VALUE
  // Get these from DevTools → Application → Cookies → x.com while logged in.
  // Cookies last months. Re-paste if you get auth errors.
  //
  // ── Username/password fallback ───────────────────────────────────────────────
  // Still supported but Cloudflare blocks it on server IPs. Cookies are better.
  const cookieStr = process.env.TWITTER_COOKIES;
  const username = process.env.TWITTER_USERNAME;
  const password = process.env.TWITTER_PASSWORD;

  if (!cookieStr && (!username || !password)) {
    throw new Error(
      "Set TWITTER_COOKIES env var (auth_token=x; ct0=y) — get values from DevTools on x.com",
    );
  }

  feedScraperLoading = true;
  try {
    const { Scraper } = require("@the-convocation/twitter-scraper");
    const { Cookie } = require("tough-cookie");
    const scraper = new Scraper();

    if (cookieStr) {
      // ── Method 1: inject cookies directly — no login request, no Cloudflare ──
      console.log("[Feed] Authenticating via cookies...");
      const cookies = cookieStr
        .split(";")
        .map((c) => {
          try {
            const parsed = Cookie.parse(c.trim() + "; Domain=x.com; Path=/");
            return parsed || null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);

      if (cookies.length === 0)
        throw new Error(
          "TWITTER_COOKIES is set but no valid cookies could be parsed — check the format: auth_token=x; ct0=y",
        );
      await scraper.setCookies(cookies);
    } else {
      // ── Method 2: username/password (may 403 from server IPs) ────────────────
      console.log(
        "[Feed] Attempting username/password login as",
        username,
        "...",
      );
      const email = process.env.TWITTER_EMAIL || undefined;
      await scraper.login(username, password, email);
    }

    const ok = await scraper.isLoggedIn();
    if (!ok)
      throw new Error(
        "Authentication failed — if using TWITTER_COOKIES, grab fresh cookies from DevTools on x.com",
      );

    feedScraper = scraper;
    feedScraperReady = true;
    feedScraperLoading = false;
    console.log("[Feed] ✅ Twitter session ready");
    return feedScraper;
  } catch (e) {
    feedScraperLoading = false;
    feedScraper = null;
    feedScraperReady = false;
    throw new Error(e.message);
  }
}

// GET /api/feed — returns recent posts (≤48h) from accounts you follow
// Uses getTweets(user, 5) per account so we can skip pinned tweets.
// getLatestTweet can return a pinned post that's years old — this doesn't.
app.get("/api/feed", requireAuth, async (req, res) => {
  try {
    const scraper = await getTwitterSession();
    const myHandle = process.env.TWITTER_USERNAME;
    if (!myHandle) throw new Error("TWITTER_USERNAME env var not set");

    // Step 1 — resolve your handle to a user ID
    console.log("[Feed] Resolving user ID for", myHandle);
    const myUserId = await scraper.getUserIdByScreenName(myHandle);
    if (!myUserId) throw new Error("Could not resolve user ID for " + myHandle);

    // Step 2 — collect up to 25 accounts you follow
    const following = [];
    const followingDeadline = Date.now() + 15000; // 15s max

    for await (const profile of scraper.getFollowing(myUserId, 25)) {
      if (Date.now() > followingDeadline) break; // ← add this
      if (profile?.username) following.push(profile.username);
      if (following.length >= 20) break;
    }

    if (following.length === 0) {
      throw new Error(
        "No following accounts found — check TWITTER_USERNAME is correct",
      );
    }
    console.log(
      "[Feed] Got",
      following.length,
      "accounts, fetching recent tweets in parallel...",
    );

    // Step 3 — for each account, find their most recent non-pinned, non-retweet
    //           tweet from the last 48 hours. getTweets() returns chronological
    //           so the first valid hit is always the freshest real post.
    const CUTOFF_MS = 48 * 60 * 60 * 1000; // 48 hours — catches daily+ posters
    const cutoff = Date.now() - CUTOFF_MS;

    async function getRecentPost(username) {
      const timeoutPromise = new Promise((resolve) =>
        setTimeout(() => {
          console.log(`[Feed] ⏱️ TIMEOUT hit for @${username}`);
          resolve(null);
        }, 30000)
      );

      const fetchPromise = (async () => {
        try {
          console.log(`[Feed] 🔍 Fetching tweets for @${username}...`);
          let tweetCount = 0;

          for await (const tweet of scraper.getTweets(username, 3)) {
            tweetCount++;
            const t = tweet.timeParsed ? new Date(tweet.timeParsed).getTime() : null;
            const dateStr = t ? new Date(t).toISOString() : 'NO DATE';
            const flags = [
              tweet.isPin && 'PIN',
              tweet.isRetweet && 'RT',
              !tweet.text && 'NO_TEXT',
              (t !== null && t < cutoff) && 'TOO_OLD',
            ].filter(Boolean).join(',') || 'OK';

            console.log(`[Feed]   @${username} tweet[${tweetCount}]: [${flags}] "${(tweet.text || '').slice(0, 60)}" @ ${dateStr}`);

            if (!tweet || !tweet.text) continue;
            if (tweet.isPin) continue;
            if (tweet.isRetweet) continue;
            if (t !== null && t < cutoff) break;

            console.log(`[Feed] ✅ @${username} → ACCEPTED tweet[${tweetCount}]`);
            return tweet;
          }

          console.log(`[Feed] ❌ @${username} → exhausted ${tweetCount} tweets, nothing passed`);
        } catch (e) {
          console.log(`[Feed] 💥 @${username} → ERROR: ${e.message}`);
        }
        return null;
      })();

      return Promise.race([fetchPromise, timeoutPromise]);
    }

    const results = [];
    for (const username of following) {
      const result = await getRecentPost(username);
      results.push(result);  // ← use 'results' not 'rawResults'
      console.log(`[Feed] Done with @${username} → ${result ? 'GOT TWEET' : 'NULL'}`);
    }

    const tweets = results
      .filter(Boolean)
      .sort((a, b) => {
        const ta = a.timeParsed ? new Date(a.timeParsed).getTime() : 0;
        const tb = b.timeParsed ? new Date(b.timeParsed).getTime() : 0;
        return tb - ta;
      })
      .map((t) => ({
        id: t.id || "",
        text: (t.text || "").replace(/https?:\/\/t\.co\/\S+/g, "").trim(),
        name: t.name || t.username || "Unknown",
        username: t.username || "",
        date: t.timeParsed ? new Date(t.timeParsed).toISOString() : "",
      }));


    if (tweets.length === 0) {
      return res.status(200).json({
        tweets: [],
        warning:
          "Nobody you follow posted in the last 48 hours, or all recent posts were pinned/retweets.",
      });
    }
    res.json({ tweets });
  } catch (e) {
    console.error("[Feed]", e.message);
    if (e.message.includes("auth") || e.message.includes("401")) {
      feedScraper = null;
      feedScraperReady = false;
    }
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/debug/auth', requireAuth, async (req, res) => {
  try {
    const scraper = await getTwitterSession();

    const isLoggedIn = await scraper.isLoggedIn();
    console.log('[Debug] isLoggedIn:', isLoggedIn);

    // This actually hits Twitter's API unlike isLoggedIn
    const profile = await scraper.getProfile('naval');
    console.log('[Debug] profile fetch worked:', profile?.username);

    res.json({ isLoggedIn, profile: profile?.username });
  } catch (e) {
    console.error('[Debug] Auth error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/feed/send — send a reply tweet
app.post("/api/feed/send", requireAuth, async (req, res) => {
  const { tweetId, text } = req.body;
  if (!tweetId || !text?.trim())
    return res.status(400).json({ error: "tweetId and text required" });
  try {
    const scraper = await getTwitterSession();
    // sendTweet(text, replyToTweetId)
    await scraper.sendTweet(text.trim(), tweetId);
    res.json({ success: true });
  } catch (e) {
    console.error("[Feed/Send]", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Gemini ────────────────────────────────────────────────────────────────────
async function callGemini(prompt, temperature = 0.93, maxOutputTokens = 8000) {
  const key = process.env.geminiKEY;
  if (!key) throw new Error("geminiKEY not set");
  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens },
      }),
    },
    30000,
  );
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

// ─── Voice ─────────────────────────────────────────────────────────────────────
const VOICE = `You write like a 19-year-old who has actually built something and isn't afraid to be wrong publicly.
Tone: Confident. Direct. Blunt. Occasionally provocative. Not corporate. Not motivational-poster generic.
Style: Short punchy sentences. Active voice. Zero filler. No "journey", "grind", "hustle", "space", "game-changer", "unlock", "leverage your potential".
Never use emojis. Never use hashtags. Not once.
Reference points: Naval Ravikant, Alex Hormozi, Paul Graham, Jack Butcher, Charlie Munger.`;

const WRITING_RULES = `
ANTI-AI WRITING RULES — every post must pass all of these before it counts:

BANNED WORDS — do not use any of these under any circumstances:
stands as, serves as, groundbreaking, renowned, crucial, pivotal, vibrant, meticulous, delve, tapestry, landscape (abstract), underscore (verb), testament, bolstered, garner, interplay, intricate, enduring, fostering, highlighting, showcasing, enhance, valuable, align with, commitment to, emphasizing, diverse array, nestled, evolving landscape, focal point, deeply rooted, setting the stage for, key (as filler adjective)

BANNED PATTERNS:
- Do NOT end sentences with a dangling participle adding fake depth ("...reflecting the broader trend toward...")
- Do NOT use fake-balance constructions ("It's not just X — it's Y" / "Not only X but also Y")
- Do NOT stack three parallel items to sound complete when two or one will do
- Do NOT use em dashes for drama — use commas, colons, or just stop the sentence
- Do NOT explain why something matters after stating it. State it. Stop.
- Do NOT start a sentence with "Additionally"
- Do NOT use "It's important to note that..." or "It's worth noting that..."
- No "In summary" / "Overall" / "This shows that" closers

VOICE RULES:
- Use "is" and "has" — not "serves as," "stands as," "boasts," "represents"
- Name specific things. "3 days of no revenue" beats "a challenging period"
- Every generic description must be replaced with a concrete fact or cut entirely
- One name per thing — no elegant variation`;

const VIRAL_FORMAT_GUIDE = `
PROVEN VIRAL FORMATS — build every post around one of these:

FORMAT A — HOOK + INSIGHT BUILD (5-8 lines):
Line 1: Bold specific claim that stops the scroll. State it as a fact, not a question.
Lines 2-5: Build the argument layer by layer. Each line adds new information or evidence. Short sentences.
Lines 6-8: The reframe — the insight that makes everything above click differently. Should feel earned and slightly uncomfortable.

FORMAT B — NUMBERED CONTRARIAN LIST (6-10 items):
Line 1: Hook with a specific number and a contrarian or uncomfortable promise. ("7 things nobody says out loud about building a startup:")
Items: Each one specific, each one slightly uncomfortable to agree with publicly. Short. Declarative.
Final item: The gut-punch — the one that ties all the others together and is the most shareable.

FORMAT C — STORY + TWIST + PRINCIPLE (5-7 lines):
Line 1: Drop into a specific moment. A real situation, not a vague setup. Makes the reader picture it.
Lines 2-3: What happened. What most people would conclude from it.
Lines 4-5: The actual insight — the counterintuitive thing you took from it instead.
Final line: The principle it reveals. Broad enough to be shareable, specific enough to feel earned.

FORMAT D — CONTRARIAN DECONSTRUCTION (6-8 lines):
Line 1: State the conventional wisdom everyone believes. State it charitably — not as a strawman.
Line 2: Hard disagreement. "This is wrong." or "Not quite." or "The opposite is closer to true."
Lines 3-6: Dismantle it with evidence, logic, or a pattern that contradicts it. Specific. Name names if relevant.
Final lines: The reframe — what's actually true, and what to do differently.

FORMAT E — DIRECT ADDRESS + HOT TAKE (5-7 lines):
Line 1: Speak directly to one specific type of person in one specific situation. Sharp and narrow.
Lines 2-5: Challenge their current belief with something more uncomfortable and more true. Escalate with each line.
Final line: The reframe. Should feel slightly risky to agree with publicly.

FORMAT F — TRUNCATED LIST / SHOW MORE BAIT (high engagement):
Line 1: Bold contrast hook. ("Worst ways to X:" or "X that kill your Y vs X that build it:")
Lines 2-6: First list (the "bad" side). Short bullet items, one per line, use dashes.
Then: Start the second list with 2-3 items, then cut off mid-list with "- [item]..."
Rules: The "best" list must feel genuinely valuable. The contrast must be real.

UNIVERSAL RULES:
- First 7 words determine if anyone reads the rest. Make them count.
- Specific beats vague every single time. Numbers, situations, names, moments.
- Contradiction and tension get shares. Safe content gets likes. Build for shares.
- Every line must earn its place. If a line could be cut and nothing is lost, cut it.
- End strong. The last line is what gets screenshotted and reposted.`;

// ─── Generate ──────────────────────────────────────────────────────────────────
app.post("/api/generate", requireAuth, async (req, res) => {
  const { mode, input, navalTweets } = req.body;
  if (!mode) return res.status(400).json({ error: "mode required" });

  const navalCtx =
    Array.isArray(navalTweets) && navalTweets.length > 0
      ? `\nNaval's recent posts — use for tone/subject energy only, do NOT restate:\n${navalTweets
          .slice(0, 6)
          .map((t) => `• ${t.text}`)
          .join("\n")}`
      : "";

  let prompt = "";

  // ── SPARK ──────────────────────────────────────────────────────────────────
  if (mode === "spark") {
    const topicLine = input?.trim()
      ? `\nUser's rough direction: "${input.trim()}"`
      : "";
    prompt = `${VOICE}
${WRITING_RULES}
${topicLine}

THE CHARACTER writing these posts:
19 years old. Building something real right now — not as a side project, as the main thing.
Money is a real constraint. The product is half-finished. The outcome is unknown.
No prior exit. No mentor network. No fallback.
Opinions sharper than the experience that produced them.
Will say the thing out loud that everyone else keeps private.

THE LENS — every single post must pass this test:
Could a 35-year-old with a successful exit have written this? If yes, rewrite it.
Is this written from inside the situation or above it? Must be inside.
Does it name something specific — a real constraint, a real doubt, a real contradiction? If not, it's too abstract.
Would it feel slightly risky to post because it admits something most people hide? If not, it's too safe.

RAW PRESENT-TENSE FORMATS — one per post:

FORMAT A — CURRENT REALITY + UNCOMFORTABLE TRUTH (15-20 lines):
Line 1: State the present-tense situation bluntly. Not "I once learned" — "right now, I am."
Lines 2-8: The specific tension or contradiction inside that situation. Unpack it properly.
Lines 9-18: The uncomfortable conclusion. The thing you've figured out that nobody told you.
Must feel like a dispatch from the middle of something, not a lesson from the end.

FORMAT B — THE REAL LIST (12-18 items):
Line 1: Hook that promises to name something specific nobody else will name.
Items: Each one is a specific, concrete thing — not a concept, a real experience. Uncomfortable to post publicly.
Final item: The one that reframes all the others.

FORMAT C — THE MOMENT + THE THING YOU ACTUALLY LEARNED (12-16 lines):
Line 1: One specific moment. So specific it's almost too personal.
Lines 2-6: What happened. What you felt. Not filtered. Go deep.
Lines 7-12: What you actually took from it — the counterintuitive thing, not the inspirational thing.
Final lines: The principle. Written like you figured it out yourself, not like you read it somewhere.

FORMAT D — WHAT EVERYONE BELIEVES VS. WHAT'S ACTUALLY TRUE (15-20 lines):
Line 1: The thing everyone believes about being young and building. State it charitably.
Line 2: One word or one sentence: why it's wrong, or why it's incomplete.
Lines 3-10: The specific evidence from your actual situation. Real numbers, real timelines, real failures.
Final lines: What's actually true instead. Take space. Should feel like something you earned the right to say.

FORMAT F — SHOW MORE BAIT (contrast list):
Same structure — "Worst X vs Best X" with enough items that X cuts it mid-list.
Filter through the raw lens: specific to young/broke/building situations.

UNIVERSAL RULES:
- Every post: specific over vague, inside over above, present over past, uncomfortable over safe.
- First line stops the scroll or the whole thing dies.
- Last line gets screenshotted or the whole thing is forgettable.
- No hashtags. No emojis. No "journey." No corporate language.

Return ONLY a valid raw JSON array. No markdown. No code fences.
[
  {"type":"raw_truth","format":"A","content":"..."},
  {"type":"real_list","format":"B","content":"..."},
  {"type":"real_moment","format":"C","content":"..."},
  {"type":"vs_reality","format":"D","content":"..."},
  {"type":"show_more_bait","format":"F","content":"..."}
]`;
  }

  // ── REPLY ──────────────────────────────────────────────────────────────────
  else if (mode === "reply") {
    if (!input?.trim())
      return res.status(400).json({ error: "Tweet text required" });
    prompt = `${VOICE}

Tweet to reply to:
"${input.trim()}"

You are generating replies in two groups. Total: one reply per comedic device (14 replies) + 5 combined (19 total).

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
GROUP 1 — ONE REPLY PER COMEDIC DEVICE (14 replies)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Each reply executes ONE specific device. Do NOT explain the joke. Execute it mechanically and precisely.
The voice throughout: 19-year-old founder, very online, has nothing to lose, slightly unhinged.
Under 4 sentences per reply. Tight = funnier. No hashtags. No emojis.

THE 14 DEVICES — execute each one exactly as described:

1. REPETITION — Repeat a key word, phrase, or structure from their tweet back at them in an escalating or increasingly absurd way. The repetition itself becomes the punchline. The third repetition should land differently than the first two.

2. HYPERBOLE — Take one specific word or claim from their tweet and escalate it to a cosmically, geologically, or historically absurd scale. Do not stop at "very big." Go to "heat death of the universe" levels. Commit fully.

3. UNDERSTATEMENT — Describe something extreme, catastrophic, or embarrassing as if it is completely unremarkable. Deadpan. Zero emotional register. The more severe the thing, the flatter the delivery must be.

4. DOUBLE ENTENDRE — Construct a reply that has an innocent literal meaning and a second meaning that reframes their tweet in an unexpected way. The second meaning should require just a moment's pause to land.

5. PUN — Build a reply around a deliberate wordplay on a specific word in their tweet. The pun should feel earned, not forced. Groan-worthy is fine. The reply should work even if you miss the pun.

6. JUXTAPOSITION — Take their tweet and place it in a completely incompatible register or frame with no explanation. Options: nature documentary narration, legal deposition, IKEA assembly instructions, scientific abstract, cooking recipe, obituary, police report, TripAdvisor review, Gordon Ramsay critique. Pick one and commit fully. Do not break character.

7. MISTAKEN IDENTITY — Reply as if you have completely misidentified who they are or what they do. Not random — pick a misidentification that creates maximum irony given what they said. Maintain the mistake throughout.

8. TABOO — Say the thing everyone privately thinks but nobody will say out loud. Not offensive for sport — the specific uncomfortable truth that lives in the subtext of their tweet. Should produce the feeling of "they actually said that."

9. COMIC TIMING — Write a reply where the entire joke depends on a dramatic pause or beat. The content before the beat sets up the expectation. The content after the beat should land completely differently than expected. Timing is everything — the pause placement IS the joke.

10. SLAPSTICK (text version) — Describe an exaggerated physical or situational chain reaction that their tweet would cause in the real world. Escalate each step. The comedy is in the specificity of the physical absurdity.

11. MISDIRECTION — Sentence 1 sounds like you are going to agree or make an obvious point. You appear to be building to something predictable. Last sentence goes somewhere completely unexpected. The misdirection must be total — they genuinely did not see it coming.

12. CALLBACK — Reply that works as a standalone joke, but also references something universally known (a famous quote, a well-known event, a cultural touchstone) in a way that recontextualizes their tweet. The callback should reward people who catch it while still being funny without it.

13. SWITCHEROO — Start the reply as if you are the person in the tweet's situation or as if you agree with their framing. Midway through, completely switch your position, identity, or frame without acknowledging the switch. The seam should be invisible.

14. PRACTICAL JOKE (text version) — Structure the reply so the reader thinks they understand the point, then reveal in the final sentence that the whole thing was set up. The reader should feel lightly played. Not mean — just got.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
GROUP 2 — COMBINED DEVICE REPLIES (5 replies)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Each reply combines 2-4 devices simultaneously. These are the unhinged ones.
The "method" field lists every device used, e.g. "juxtaposition + understatement".
Under 5 sentences. The combination creates density and layers, not length.
These should be the replies you are slightly nervous to post. That is the target quality bar.
No hashtags. No emojis. No explaining the joke.

Specific combinations to execute:
C1: JUXTAPOSITION + UNDERSTATEMENT — Put the tweet in an incompatible frame, then describe the most extreme implication in the flattest possible voice.
C2: MISDIRECTION + HYPERBOLE + TABOO — Build to something obvious, then escalate to cosmic scale, then land on the uncomfortable truth.
C3: REPETITION + SWITCHEROO — Use repetition to build a structure, then completely switch what the structure is doing at the end.
C4: COMIC TIMING + CALLBACK + UNDERSTATEMENT — Use a pause to set up a cultural reference, delivered with zero emotional register.
C5: PUN + JUXTAPOSITION + PRACTICAL JOKE — Wordplay delivered in a completely wrong register, structured so the reader realizes they've been set up.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
CRITICAL RULES FOR ALL REPLIES:
- Every reply must be grounded in what the tweet actually says. The comedy comes from the gap between their content and how you respond.
- Do NOT soften the joke. Do NOT explain the punchline. Do NOT add a disclaimer.
- If a reply could have been generated by a polite corporate chatbot, it is wrong. Throw it out and try again.
- The voice does not change between devices — only the technique changes.

Return ONLY a valid raw JSON array of exactly 19 items. No markdown. No code fences. No text before or after.
[
  {"group":"single","method":"repetition","content":"..."},
  {"group":"single","method":"hyperbole","content":"..."},
  {"group":"single","method":"understatement","content":"..."},
  {"group":"single","method":"double entendre","content":"..."},
  {"group":"single","method":"pun","content":"..."},
  {"group":"single","method":"juxtaposition","content":"..."},
  {"group":"single","method":"mistaken identity","content":"..."},
  {"group":"single","method":"taboo","content":"..."},
  {"group":"single","method":"comic timing","content":"..."},
  {"group":"single","method":"slapstick","content":"..."},
  {"group":"single","method":"misdirection","content":"..."},
  {"group":"single","method":"callback","content":"..."},
  {"group":"single","method":"switcheroo","content":"..."},
  {"group":"single","method":"practical joke","content":"..."},
  {"group":"combined","method":"juxtaposition + understatement","content":"..."},
  {"group":"combined","method":"misdirection + hyperbole + taboo","content":"..."},
  {"group":"combined","method":"repetition + switcheroo","content":"..."},
  {"group":"combined","method":"comic timing + callback + understatement","content":"..."},
  {"group":"combined","method":"pun + juxtaposition + practical joke","content":"..."}
]`;
  }

  // ── NAVAL POST ─────────────────────────────────────────────────────────────
  else if (mode === "naval_reply") {
    if (!input?.trim())
      return res.status(400).json({ error: "Naval tweet text required" });
    prompt = `${VOICE}
${WRITING_RULES}
${VIRAL_FORMAT_GUIDE}

Naval Ravikant posted this:
"${input.trim()}"

Generate 5 ORIGINAL STANDALONE POSTS — not replies, not quote tweets, not comments.
These are full posts that a young founder would post on their own timeline, inspired by Naval's take.
Each post should be able to stand completely alone with no reference to Naval required.
The connection to his tweet should be felt in the subject matter, not stated.

Angles to use (one per post):
1. "challenge" — Build a full post around where Naval's idea breaks down or has limits.
2. "personal_proof" — A specific real-world observation or moment that validates or complicates his take.
3. "extend_deeper" — Take the underlying principle and push it one level further than Naval did.
4. "flip_it" — Show how the exact same dynamic produces the opposite conclusion in a different context.
5. "hot_take_response" — Build a post that takes a strong contrarian position on the same topic.

CRITICAL post requirements:
- Each post is 15-20 lines. Substantial, dense, worth reading.
- Strong hook on line 1 — make it stand alone even without the Naval context.
- Include specific evidence, examples, numbers, or situations. No vague claims.
- End with a quotable final line. The kind that gets screenshotted.
- No hashtags. No emojis. No "as Naval says..." or any attribution to him.

Return ONLY a valid raw JSON array. No markdown. No code fences.
[
  {"type":"challenge","content":"..."},
  {"type":"personal_proof","content":"..."},
  {"type":"extend_deeper","content":"..."},
  {"type":"flip_it","content":"..."},
  {"type":"hot_take_response","content":"..."}
]`;
  }

  // ── BANK ───────────────────────────────────────────────────────────────────
  else if (mode === "bank") {
    if (!input?.trim())
      return res.status(400).json({ error: "Rough idea required" });
    prompt = `${VOICE}
${WRITING_RULES}
${VIRAL_FORMAT_GUIDE}

Rough idea: "${input.trim()}"

Polish into exactly 3 versions using 3 different viral formats.
Return ONLY a valid raw JSON array. No markdown. No code fences.

Requirements:
- Keep the original insight — sharpen it, don't lose it.
- Make it more specific where it's vague.
- Each version uses a genuinely different structure.
- The punch always lands at the end.
- Each post should be 15-20 lines. Substantial, dense, worth reading.

Formats:
1. "hook_build" — Format A: hook first, builds to a payoff.
2. "story_twist" — Format C: specific moment, twist, takeaway.
3. "contrarian"  — Format D: state the common belief, break it, show the truth.
4. "show_more_bait" — Format F: truncated contrast list that forces a Show More click.

No hashtags. No emojis.

Return format (raw JSON only):
[
  {"type":"hook_build","content":"..."},
  {"type":"story_twist","content":"..."},
  {"type":"contrarian","content":"..."},
  {"type":"show_more_bait","content":"..."}
]`;
  }

  // ── PSYCH ──────────────────────────────────────────────────────────────────
  else if (mode === "long") {
    const topicLine = input?.trim()
      ? `\nUser's rough direction: "${input.trim()}"`
      : "";
    const pools = [
      "Ovsiankina effect, psychological entropy, construal level theory, the hot-cold empathy gap, terror management theory, temporal self-appraisal",
      "ego depletion, the Zeigarnik effect, learned helplessness, the peak-end rule, functional fixedness, the IKEA effect, commitment bias",
      "social comparison theory, reactance theory, pluralistic ignorance, self-perception theory, role engulfment, status threat, the chameleon effect",
      "overjustification effect, flow state conditions, self-determination theory, regulatory focus theory, the progress principle, temporal motivation theory",
      "the Yerkes-Dodson law, allostatic load, the window of tolerance, hypervigilance, rumination vs reflection, anticipatory anxiety, psychological safety",
      "the affect heuristic, narrative fallacy, motivated reasoning, the Tetlock accountability effect, perceptual blindness, the planning fallacy, construal level theory",
    ];
    const pool = pools[Math.floor(Math.random() * pools.length)];
    const seed = Math.floor(Math.random() * 10000);

    prompt = `${VOICE}
${WRITING_RULES}
${topicLine}

PSYCHOLOGY SPARKS — short sharp posts that apply a real psychology or behavioural science concept to building, ambition, or decision-making.
Not therapy-speak. Not self-help clichés. Actual named concepts from psychology, behavioural economics, or cognitive science — applied to the specific experience of someone building something.

Concept pool for this generation (seed: ${seed} — pick 3 DIFFERENT concepts, one per post):
${pool}

RULES that make these posts different from generic psychology content:
- Name the concept explicitly (or describe it precisely without naming it) — signal that you actually know the science
- Connect it to ONE specific founder/builder experience — not "in life" but "when you're building alone at 2am" or "right after your first user churns"
- The insight should explain something the reader has felt but never had a word for — that's the shareable moment
- Format: 12-16 lines. Hook hard. Build the connection with real depth. End with the reframe.
- Slightly uncomfortable to agree with publicly
- No generic self-help language. No "be kind to yourself." No "mindset shifts."
- No hashtags. No emojis.

Post types — one each, using a DIFFERENT concept for each:
1. "psych_hot_take" — Use the concept to challenge a belief the founder crowd holds as obvious truth
2. "psych_observation" — Use the concept to name a specific pattern builders experience and consistently misdiagnose
3. "psych_reframe" — Take something that looks like a personal failure or character flaw and reframe it precisely through the concept

Return ONLY a valid raw JSON array. No markdown. No code fences.
[
  {"type":"psych_hot_take","concept":"[exact concept name]","content":"..."},
  {"type":"psych_observation","concept":"[exact concept name]","content":"..."},
  {"type":"psych_reframe","concept":"[exact concept name]","content":"..."}
]`;
  }

  // ── FEED REPLY — 6 replies for a home timeline post ───────────────────────
  else if (mode === "feed_reply") {
    if (!input?.trim())
      return res.status(400).json({ error: "Tweet text required" });
    prompt = `${VOICE}

Tweet to reply to:
"${input.trim()}"

Generate exactly 6 replies in 2 groups.
Return ONLY a valid raw JSON array of exactly 6 items. No markdown. No code fences. No text before or after.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
GROUP 1 — FUNNY (3 replies, one per technique)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Voice: 19-year-old founder, very online, nothing to lose, slightly unhinged.
Under 3 sentences each. Tight = funnier. No hashtags. No emojis. Do NOT explain the joke.

F1. HYPERBOLE — Take one word or claim from their tweet and escalate it to a cosmically absurd scale. Heat-death-of-the-universe levels. Commit fully.

F2. MISDIRECTION — Sentence 1 sounds like you're about to agree or make an obvious point. Last sentence goes completely sideways. The misdirection must be total.

F3. PUN — Build a reply around a deliberate wordplay on a specific word in their tweet. The pun should feel earned, not forced. Groan-worthy is fine. The reply should work even if you miss the pun.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
GROUP 2 — BS-CALLING QUESTIONS (3 replies)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
These are sharp, single-sentence questions that expose the flaw, gap, or unstated assumption in the tweet.
Genuine intellectual engagement — not snarky for sport, but the question you'd ask if you actually wanted to understand or challenge this properly.
One sentence each. Should make the original poster's audience want to weigh in.
Never start with "Have you considered" or "Did you think about" — those are weak. Start with the substance of the challenge.

Q1. "assumption_challenge" — Question that exposes the core assumption the tweet is built on. Makes the reader think "oh wait, that's not actually proven."
Q2. "reframe_question" — Question that puts the whole topic in a completely different frame. After reading it, the original tweet looks different.
Q3. "consequences_question" — "And then what?" style question that follows the tweet's logic to its conclusion and exposes where it breaks down.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
RULES FOR ALL 8:
- Every reply must be grounded in what the tweet actually says.
- If a reply could be generated by a polite corporate chatbot, throw it out.
- The voice stays consistent — only the technique changes.

Return ONLY this JSON array (no other text):
[
  {"group":"funny","method":"hyperbole","content":"..."},
  {"group":"funny","method":"misdirection","content":"..."},
  {"group":"funny","method":"pun","content":"..."},
  {"group":"bs_question","method":"assumption_challenge","content":"..."},
  {"group":"bs_question","method":"reframe_question","content":"..."},
  {"group":"bs_question","method":"consequences_question","content":"..."}
]`;
  } else {
    return res.status(400).json({ error: "Invalid mode." });
  }

  // ── Reply mode: parallel two-call split ──────────────────────────────────
  if (mode === "reply") {
    try {
      const g2Marker = "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nGROUP 2";
      const jsonReturnMarker =
        "Return ONLY a valid raw JSON array of exactly 19 items";
      const g2Start = prompt.indexOf(g2Marker);
      const jsonStart = prompt.indexOf(jsonReturnMarker);

      const prompt1 =
        prompt.slice(0, g2Start).trim() +
        `\n\n${WRITING_RULES}\n\nReturn ONLY a valid raw JSON array of exactly 14 items for GROUP 1. No markdown. No code fences.\n[\n  {"group":"single","method":"repetition","content":"..."},\n  {"group":"single","method":"hyperbole","content":"..."},\n  {"group":"single","method":"understatement","content":"..."},\n  {"group":"single","method":"double entendre","content":"..."},\n  {"group":"single","method":"pun","content":"..."},\n  {"group":"single","method":"juxtaposition","content":"..."},\n  {"group":"single","method":"mistaken identity","content":"..."},\n  {"group":"single","method":"taboo","content":"..."},\n  {"group":"single","method":"comic timing","content":"..."},\n  {"group":"single","method":"slapstick","content":"..."},\n  {"group":"single","method":"misdirection","content":"..."},\n  {"group":"single","method":"callback","content":"..."},\n  {"group":"single","method":"switcheroo","content":"..."},\n  {"group":"single","method":"practical joke","content":"..."}\n]`;

      const prompt2 =
        `${VOICE}\n\nTweet to reply to:\n"${input.trim()}"\n\n` +
        prompt.slice(g2Start, jsonStart).trim() +
        `\n\n${WRITING_RULES}\n\nReturn ONLY a valid raw JSON array of exactly 5 items for GROUP 2. No markdown. No code fences.\n[\n  {"group":"combined","method":"juxtaposition + understatement","content":"..."},\n  {"group":"combined","method":"misdirection + hyperbole + taboo","content":"..."},\n  {"group":"combined","method":"repetition + switcheroo","content":"..."},\n  {"group":"combined","method":"comic timing + callback + understatement","content":"..."},\n  {"group":"combined","method":"pun + juxtaposition + practical joke","content":"..."}\n]`;

      const parseJSON = (raw) => {
        const s = raw
          .replace(/```json\s*/gi, "")
          .replace(/```\s*/g, "")
          .trim();
        const a = s.indexOf("["),
          b = s.lastIndexOf("]");
        if (a === -1 || b === -1)
          throw new Error("No JSON array. Raw: " + s.slice(0, 200));
        return JSON.parse(s.slice(a, b + 1));
      };

      const [raw1, raw2] = await Promise.all([
        callGemini(prompt1, 1.4, 8000),
        callGemini(prompt2, 1.4, 4000),
      ]);
      res.json({ results: [...parseJSON(raw1), ...parseJSON(raw2)] });
    } catch (e) {
      console.error("[Reply] Error:", e.message);
      res.status(500).json({ error: e.message });
    }
    return;
  }

  try {
    const raw = await callGemini(prompt, 0.93, 8000);
    const stripped = raw
      .replace(/```json\s*/gi, "")
      .replace(/```\s*/g, "")
      .trim();
    const start = stripped.indexOf("[");
    const end = stripped.lastIndexOf("]");
    if (start === -1 || end === -1)
      throw new Error(
        "Gemini did not return a JSON array. Raw: " + stripped.slice(0, 300),
      );
    res.json({ results: JSON.parse(stripped.slice(start, end + 1)) });
  } catch (e) {
    console.error("[Generate] Error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "index.html")),
);

app.listen(PORT, () => {
  console.log(`\n🚀 Growth Engine → http://localhost:${PORT}`);
  console.log(
    `   APP_PASSWORD      : ${process.env.APP_PASSWORD ? "✅" : "❌ NOT SET"}`,
  );
  console.log(
    `   geminiKEY         : ${process.env.geminiKEY ? "✅" : "❌ NOT SET"}`,
  );
  console.log(
    `   TWITTER_USERNAME  : ${process.env.TWITTER_USERNAME ? "✅ " + process.env.TWITTER_USERNAME : "❌ NOT SET (FEED disabled)"}`,
  );
  console.log(
    `   TWITTER_PASSWORD  : ${process.env.TWITTER_PASSWORD ? "✅" : "❌ NOT SET (FEED disabled)"}\n`,
  );
});
