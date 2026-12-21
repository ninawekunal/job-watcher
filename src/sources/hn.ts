import { fetchJson, htmlToText } from "../http.js";
import { locationMatches } from "../filter.js";
import type { Job, Source } from "../types.js";

interface HnItem {
  id: number;
  created_at: string;
  text?: string | null;
  children?: HnItem[];
}

/**
 * Hacker News "Ask HN: Who is hiring?" (monthly, posted by `whoishiring`). Each top-level comment is one company's
 * post, and by convention its first line is "Company | Role(s) | Location | ...". The whole first line becomes the
 * title and location, so the regular title and location filters apply to it; the full post is the description.
 */
export function hnWhoIsHiring(): Source {
  return {
    company: "HN Who is hiring",
    category: "startup",
    async list() {
      const search = await fetchJson<{ hits: { objectID: string; title: string }[] }>(
        "https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=5",
      );
      const thread = search.hits.find((h) => /who is hiring\?/i.test(h.title));
      if (!thread) throw new Error("No recent 'Who is hiring?' thread found");
      const item = await fetchJson<HnItem>(`https://hn.algolia.com/api/v1/items/${thread.objectID}`);

      const jobs: Job[] = [];
      for (const post of item.children ?? []) {
        if (!post.text) continue;
        const header = htmlToText(post.text.split(/<p>/i)[0] ?? "").replace(/\s+/g, " ").trim();
        if (!header.includes("|")) continue; // not following the header convention
        const [company, ...rest] = header.split("|").map((part) => part.trim());
        jobs.push({
          id: String(post.id),
          company: company || "HN startup",
          // Everything after the company name; the filters need the role and location words, the email shows it.
          title: rest.filter(Boolean).join(" | ").slice(0, 160),
          // Header segments that read as a location we want (e.g. "Remote (US)", "San Francisco"), else the whole header
          // so the location filter can still judge it.
          locations: rest.filter((part) => locationMatches([part])).slice(0, 2).concat(rest.some((part) => locationMatches([part])) ? [] : [header]),
          url: `https://news.ycombinator.com/item?id=${post.id}`,
          postedAt: post.created_at,
          description: htmlToText(post.text.replace(/<p>/gi, "\n\n")),
        });
      }
      return jobs;
    },
  };
}
