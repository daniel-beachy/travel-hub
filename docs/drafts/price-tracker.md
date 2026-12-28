# Price tracker: worth building?

**No.** Free tools already watch the shops where most things are bought, and the shops they miss are mostly ones a program shouldn't read. The hub's page watch covers the few that are left. (Looked into on 2026-12-28; nothing was built.)

## What free tools already do

| Tool | Covers | What you get |
|---|---|---|
| [Google's Track price](https://support.google.com/googleshopping/answer/13971184) | Products with a card in Google Search or Shopping. US, Canada, Australia, Japan, India | A target price, size and color, push and email. Needs a Google account. Google doesn't list the shops |
| camelcamelcamel | Amazon | Price history and email alerts, free. Its site refused the cloud (403), so this comes from reviews |
| [Keepa](https://keepa.com/) | Amazon only | Price history, with free alerts. Also from reviews |
| [changedetection.io](https://github.com/dgtlmoon/changedetection.io) | Any page that states its price in a standard way | Free to run yourself (Apache 2.0): price limits, percent drops, back in stock, a graph, most ways of notifying |
| Travel Hub's own `watch_page` | Any page with prices in its text | A daily look, and a note when the price lines change |

The last but one is, feature for feature, the app this would be.

## What our own would add

- **One place and one phone channel** for trips and things.
- **Claude in the loop:** "is this a good price?", "tell me when any good tent under $300 is on sale".
- **"Usual price" ratings** from our own history. They need weeks of prices first, which Keepa and camelcamelcamel already have for Amazon.

`packages/watch` could be reused as it is: about 1,300 lines for watches, series, targets, alerts and schedules, with no travel in them. That was never the hard part. **Reading shops is**, and it's the part that breaks and needs care for good.

## Which shops can be read without breaking their rules

A shop's `robots.txt` says where programs may go; its terms say whether they may at all. Both count.

| Shop | `robots.txt`, product pages | Terms | Verdict |
|---|---|---|---|
| Amazon | Allowed | Exclude collecting listings or prices, and "data mining, robots" (from a search result; the page answered 503) | **No** |
| Walmart | Allowed | Forbid robots and scraping without consent (from reports) | **No** |
| Allbirds, standing for small brands | Allowed | "Any automated means", scripts and crawlers included, is on the forbidden list (read on its page) | **No**, though the price is easy to read |
| Best Buy | Didn't answer the cloud | Has a free product feed. Needs a key, which it won't give to free email addresses, and allows no lasting copies | **Not worth it** |
| Target, Costco, Home Depot, Newegg, B&H, eBay, Etsy, Nike, Uniqlo | Allowed | Not read | Unknown: read each one's terms first |
| IKEA | Allowed; the price is in the page | No line about programs found in a word search, not a full reading | Perhaps |
| Adafruit | Allowed; serves product data as JSON | Not read | Perhaps |
| Steam | Allowed; answers with the price as JSON | Not read | Perhaps, but its wishlist already sends emails |

So the shops worth the most say no, and the ones that might say yes hardly need an app.

## What to do instead

1. **Amazon:** camelcamelcamel or Keepa. **Most other things:** Google's Track price.
2. **A shop neither covers,** whose terms allow it: `watch_page` in Travel Hub, today, with nothing to build.
3. **If page watches turn out useful,** one small step helps trips as well: read the price a page states in its standard product data (JSON-LD), so a page watch gets a real price, a target and a chart. All three product pages tried had one (Adafruit, IKEA, Allbirds).

**What would change this answer:** a list of five or more things you want watched that Google and the Amazon trackers can't, at shops whose terms allow it. Keep the split between `packages/watch` and the travel code either way; it costs nothing.
