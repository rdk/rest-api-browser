# Fast Reply and Raw tabs

Status: next · Area: new UI · Effort: L (about a week) · Added: 2026-12-10

## Goal

**Reply** shows any text answer formatted and coloured (JSON, XML, HTML, plain text), and stays fast on big ones.
**Raw** shows the body exactly as received, with what is needed to trust it (charset, bytes, line endings), and a
hex view for binary answers.

## Why

Requested by the maintainer (2026-12-10). Today *Pretty* formats JSON only (`buildLines` in
`src/main/frontend/src/lib/json-lines`, `ui/response/JsonView.tsx`, virtualized). XML and HTML fall back to plain
text (`ui/response/TextView.tsx`), and JSON over 5 MiB (`PRETTY_MAX`) is not formatted at all. The formatting runs on
the main thread, so a big answer freezes the page while it is parsed. Binary answers show only "Download it".

## Approach

1. Measure first: a bench (vitest) of `buildLines` and the first render on generated JSON of 100 KiB, 1 MiB and
   5 MiB, and the same for XML, to set the budgets below.
2. **Reply**:
   - one line model for every kind: JSON (today's `buildLines`), XML (a streaming tokenizer that indents and colours
     tags, attributes, text and comments without `DOMParser`), HTML source (the XML tokenizer, forgiving), text
     (lines as is);
   - formatting off the main thread above about 1 MiB (a Web Worker that returns the line model; cancelled when a
     new answer arrives), with a progress state and the raw text meanwhile;
   - colour only the visible lines (tokenize per line in `VirtualList`'s render), so the cost follows the screen,
     not the body;
   - keep folding, Wrap, the find box, View full, the HATEOAS links, Copy and Download.
3. **Raw**: the decoded body as received in `TextView`, a line with charset, byte count, line endings and BOM, a
   Wrap toggle; for binary, a hex and ASCII view of the first 64 KiB plus Download.
4. Raise `PRETTY_MAX` to whatever the measurements allow (aim: the 20 MiB read cap).

## Risks and open questions

- Budgets to agree after step 1. Proposed: Reply paints within 100 ms for 1 MiB and 500 ms for 5 MiB, scrolling stays
  at 60 fps, the page never blocks for more than 50 ms at a time.
- Workers from a plugin page: the worker script has to be a web resource of the plugin served from the same origin;
  check that both products' resource batching serves it (Vite builds it as a separate chunk).
- Tab labels: "Reply" and "Raw", or "Reply" and "Reply raw" as written in the request?

## Done when

- Unit tests for the XML tokenizer and the line model of each kind; the bench numbers in the commit message.
- `JsonView.test.tsx` / a new `ReplyView.test.tsx` cover folding, find and links on each kind.
- The mock E2E opens a 5 MiB JSON and an XML answer in the harness without a long task over the budget.
- The product Playwright suite passes on Jira and Confluence.
