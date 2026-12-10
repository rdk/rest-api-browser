# Export tab for the whole exchange

Status: next · Area: new UI · Effort: M (3–4 days) · Added: 2026-12-10

## Goal

An **Export** tab in the response panel saves or copies the full request and response in the format the next step
needs, and stays safe with huge answers: nothing freezes, nothing silently cut, no secret leaks by default.

## Why

Requested by the maintainer (2026-12-10). Today the pieces are spread out: Copy as curl (two buttons) and Copy link
in the operation header, Copy and Download of the open tab in the response toolbar
(`src/main/frontend/src/ui/response/ResponseToolbar.tsx`). There is no way to hand over the whole exchange (request,
status, headers and body together) to a colleague, a ticket, an agent or another tool.

## Approach

1. Formats, each a pure function in `core/export/` with a unit test:
   - **HAR 1.2** (opens in browser dev tools, Postman, Insomnia);
   - **HTTP message**: the raw request and response as text;
   - **Markdown** for a ticket or an AI agent: request line, status, chosen headers, body in a fenced block;
   - **JSON bundle** (request, response, timings, node);
   - **commands**: curl (PAT or Basic, as today), HTTPie, PowerShell `Invoke-RestMethod`, Python `requests`,
     JavaScript `fetch`, `rab.py`.
2. The tab: a format list, a preview of the first lines (never the whole output), and **Copy** and **Download**.
3. Big answers:
   - the body is included up to a cap per format (proposed 1 MiB for text formats, 5 MiB for HAR and JSON), and the
     output says where and why it was cut;
   - output is built as `Blob` parts from the body's own Blob, never as one big string; above about 10 MiB of output,
     only Download is offered (the clipboard is not meant for it);
   - a truncated read (the 20 MiB cap) is marked in every format;
   - binary bodies only as base64 in HAR and JSON, within the cap, else left out with a note.
4. Secrets: `Authorization`, cookies and tokens are left out by default, as Copy link does; an explicit "include
   credentials" switch, off every time the tab opens.
5. Move Copy as curl here or keep both: decide (below).

## Risks and open questions

- Keep the curl buttons in the header (fast path) and also list curl here? Proposed: yes, both.
- Which formats first: HAR, Markdown and the HTTP message cover most needs; the language snippets can follow.

## Done when

- Unit tests per format: GET, JSON POST, form POST, multipart, binary answer, truncated answer, redaction on and off,
  the caps.
- A test that exporting a 20 MiB answer stays within the page's long-task budget and the output is marked as cut.
- Mock E2E downloads a HAR and checks it parses; the product Playwright suite passes on both products.
