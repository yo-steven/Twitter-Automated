"use strict";

const NAVAL_USER_ID = "745273";
// Only the authenticated Naval tab uses this lookup. Keep each key on its own host.
module.exports = async function fetchNavalTimeline(fetchWithTimeout, env) {
  const provider = env.NAVAL_TIMELINE_PROVIDER || "twitterapi.io";
  if (provider !== "twitterapi.io" && provider !== "blipbird")
    throw new Error("Unknown NAVAL_TIMELINE_PROVIDER");

  const useBlipbird = provider === "blipbird";
  const key = (useBlipbird ? env.BLIPBIRD_API_KEY : env.twitterapiKEY)?.trim();
  if (!key) throw new Error("No timeline key configured");

  const host = useBlipbird ? "api.blipbird.com" : "api.twitterapi.io";
  const source = useBlipbird ? "Blipbird" : "twitterapi.io";
  const res = await fetchWithTimeout(
    `https://${host}/twitter/user/tweet_timeline?userId=${NAVAL_USER_ID}&count=15`,
    { headers: { "X-API-Key": key }, redirect: "error" },
    10000,
  );
  if (!res.ok) throw new Error(`${source} HTTP ${res.status}`);
  const data = await res.json();
  if (data?.status === "error") throw new Error(`${source} lookup failed`);

  // tweet_timeline returns tweets at the top level. Keep the nested form too.
  const rows = data?.tweets ?? data?.data?.tweets;
  if (!Array.isArray(rows)) throw new Error("Unexpected timeline response");
  const tweets = rows
    .filter((t) => t && !t.retweeted_tweet && typeof t.text === "string" && t.text.length > 20)
    .slice(0, 15)
    .map((t) => ({
      id: t.id || String(Math.random()),
      text: t.text.replace(/https?:\/\/t\.co\/\S+/g, "").trim(),
      date: t.createdAt || "",
      source,
    }));
  if (!tweets.length) throw new Error("No usable tweets");
  return { tweets, method: `Live @naval (chronological via ${source})` };
};
