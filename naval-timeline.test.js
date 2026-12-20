"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const timeline = require("./naval-timeline");

const post = { id: "1", text: "A long enough sample post https://t.co/abc", createdAt: "today" };
const keys = { twitterapiKEY: "legacy", BLIPBIRD_API_KEY: "separate" };
const selected = { ...keys, NAVAL_TIMELINE_PROVIDER: "blipbird" };
const reply = (data) => ({ ok: true, json: async () => data });

test("a second key alone does not change the provider", async () => {
  const result = await timeline(async (url, options) => {
    assert.equal(new URL(url).hostname, "api.twitterapi.io");
    assert.equal(options.headers["X-API-Key"], "legacy");
    return reply({ data: { tweets: [post] } });
  }, keys);
  assert.equal(result.tweets[0].source, "twitterapi.io");
});

test("explicit selection reads the flat timeline once with its own key", async () => {
  let calls = 0;
  const result = await timeline(async (url, options) => {
    calls++;
    assert.equal(url, "https://api.blipbird.com/twitter/user/tweet_timeline?userId=745273&count=15");
    assert.equal(options.headers["X-API-Key"], "separate");
    assert.equal(options.redirect, "error");
    return reply({ tweets: [post], has_next_page: true, next_cursor: "p2" });
  }, selected);
  assert.equal(calls, 1);
  assert.deepEqual(result.tweets, [
    { id: "1", text: "A long enough sample post", date: "today", source: "Blipbird" },
  ]);
});

test("never borrows a key or treats a provider name as a URL", async () => {
  for (const env of [
    { ...selected, BLIPBIRD_API_KEY: " " },
    { BLIPBIRD_API_KEY: "separate" },
    { ...keys, NAVAL_TIMELINE_PROVIDER: "example.invalid" },
  ]) {
    await assert.rejects(timeline(assert.fail, env), /No timeline key|Unknown/);
  }
});

test("bounds usable posts after filtering short text and reposts", async () => {
  const tweets = [{ text: "short" }, { ...post, retweeted_tweet: {} },
    ...Array.from({ length: 20 }, (_, id) => ({ ...post, id: String(id) }))];
  const result = await timeline(async () => reply({ tweets }), selected);
  assert.equal(result.tweets.length, 15);
  assert.equal(result.tweets[0].id, "0");
});

test("retired endpoint errors do not include the response body", async () => {
  const gone = { ok: false, status: 410, text: () => assert.fail() };
  await assert.rejects(timeline(async () => gone, keys), /twitterapi.io HTTP 410/);
});

test("rejects failed or empty pages so the next source can run", async () => {
  for (const data of [{ status: "error", tweets: [post] }, {}, { tweets: [] }]) {
    await assert.rejects(timeline(async () => reply(data), selected), /lookup failed|Unexpected|No usable/);
  }
});
