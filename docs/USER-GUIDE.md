# User guide

How to use REST API Browser in a product: its pages, who can do what, and what each part of the UI does. For scripts
and AI agents see [AGENT-API.md](AGENT-API.md); for products and versions, [COMPATIBILITY.md](COMPATIBILITY.md).

The app has two UIs. This guide calls the current one, added in 4.2.0, **the UI**; the code and the other documents
call it the *new UI*. The **classic UI** is Atlassian's original page.

## Pages

After the product's base URL:

| Page | Address | Notes |
|---|---|---|
| Start page | `/plugins/servlet/rest-api-browser/admin` | **REST API Browser** in the administration menu opens it: a button for the UI, this instance's addresses for agents, an MCP client configuration and prompts to copy. |
| UI | `/plugins/servlet/rest-api-browser` | Full screen. The older address `/plugins/servlet/restbrowser/next` redirects here. |
| Classic UI | `/plugins/servlet/restbrowser` | Also at `/restbrowser`. |

## Who can do what

| Who | What |
|---|---|
| Not logged in | Sent to the login page. |
| A user with a product license | Both UIs: the whole list of endpoints, and requests with that user's own session and permissions. |
| An administrator | The start page as well. |
| A system administrator | The Java view, the decompiler, the Log tab, generated example bodies, the instance's details and a rebuild of the catalog as well. |

The app adds no permissions: a request you send is checked by the product like any other request of yours.

## The list of operations

The server builds a catalog of the product's REST API from Jersey's runtime model, the same data the product uses to
route requests. The browser fetches and parses no WADL, which is why the UI also works where the classic UI cannot
read a module (see [Confluence 10](COMPATIBILITY.md#confluence-10)).

- **Modules and operations.** The left side lists the REST modules and, under each, its operations. A module is the
  product's public API (*Supported*), an internal API that may change, or an app's.
- **Search** by path, app, URL or method. The search also takes tokens: `method:POST`, `origin:user`,
  `access:anonymous`, `is:deprecated`.
- **Quick filters**: **Supported only**, **User apps** (apps you installed), **Anon** (callable without a login) and
  the HTTP method.
- **Marks and hover cards.** Hover a module or an operation for a card that explains its marks and, for a module that
  could not be read, the reason.
- **Documentation.** Summaries, descriptions and parameter hints come from the OpenAPI / Swagger annotations in the
  code (`@Operation`, `@Parameter`), where the code has them.

### Modules that have not started

Confluence and Jira 11 start a REST module only on the first request to it, on each node of a cluster. Right after a
node starts, most of its modules cannot be read yet, the product's own core REST API included. The list shows them as
*not started · start*.

- **Selecting one starts it.** The UI sends an OPTIONS request to a path the module does not have, which starts the
  module on that node (Jersey usually answers it with a 404; the request passes the module's filters like any other).
  The app then reads that module alone, without rebuilding the catalog.
- **Modules that other requests started appear by themselves**, within about a minute: an open page asks again every
  30 seconds while modules wait.
- **Some modules only start for their own kind of login**, such as token-auth endpoints that answer 401 or 403. The
  list marks them *needs its own login* and does not offer to start them again.

## Sending a request

- **The form.** Path, query and URL-encoded form parameters, file uploads (multipart) and your own headers. A JSON
  body goes on the **Body** tab; for a system administrator, **Generate example** fills it with an example made from
  the endpoint's Java type.
- **Send** runs the request as you. `Ctrl` + `Enter` sends from anywhere, and `/` moves to the search.
- **History.** The start screen lists your recent requests, and each operation keeps its own history.

## The answer

The answer's tabs:

| Tab | What it shows |
|---|---|
| **Stats** | Status, timings, size, the cluster node that answered and the response headers. |
| **Reply** | Formatted JSON. Same-origin `/rest/...` links open the matching operation with its form filled in, without sending it. **Wrap** wraps long lines, and **View full** opens a long value. |
| **Raw** | The body as it arrived. |
| **Request** | What was sent, with secrets redacted. |
| **Log** | For system administrators: the application log lines the request wrote, with stack frames and class names that open in the decompiler. |
| **Export** | The request or the whole exchange in another format: see below. |

Hover the status code for what it means and what to try.

## Sharing and export

- **Copy as curl**, with a Personal Access Token (`$PAT`) or with Basic auth (`$USER:$PASSWORD`).
- **Copy link**: a link that opens the operation with the form filled in. Secrets are left out, and a link only fills
  the form: nothing is sent until you press Send.
- **Export** tab: the request as curl, HTTPie, PowerShell, Python, JavaScript `fetch` or a `rab.py` command; the
  exchange as HAR, an HTTP message, Markdown or JSON.
- **OpenAPI**: an OpenAPI 3.1 document of the operation's module (with the schemas of its Java types for a system
  administrator).

Links you can write yourself:

| Link | Opens |
|---|---|
| `?op=<key>` | An operation. |
| `?supportedOnly=1` | The list with **Supported only** on. |
| `?class=<name>&method=<name>&line=<n>` | For system administrators: a class in the decompiler, at a method or a line of the original source. |

## The code behind an endpoint

For system administrators.

- **Java types.** An operation's input, output and parameter types are links. Hovering one shows where the class
  comes from: its app, OSGi bundle and wiring, class loader and bytecode details.
- **Java tab.** The class and method that handle the operation, and under **Filters** the servlet filters that match
  its URL, in the order they run.
- **Decompiler.** A window you can move, resize and maximize, with a tab per class; it keeps its tabs and settings
  across reloads, and a closed tab can be brought back.
  - Two decompilers, Vineflower and CFR, switchable in the window.
  - A method outline with the REST verbs of handler methods, and links from class names to their source.
  - The original source line of each decompiled line (`orig :N`), and links to a line.
  - **Impls**, **Callers**, **Grep** and **Files**: implementations and registered services, callers across the
    bundles, a text search in the compiled code, and the bundle's text files (`atlassian-plugin.xml`, templates).
  - Quick open by class name, and a ZIP of the open sources.
- **Log tab.** See [The answer](#the-answer). On a cluster it reads the log of the node that served the request
  ([known limitation](todo/cluster-request-log.md)).

## The instance

The address in the title bar opens details of the instance, the node and the cluster; a system administrator also
sees the JVM, the paths and the other nodes. They include a check of the base URL: a mismatch with the address in the
browser usually points to a reverse proxy setting.

The **⋯** menu resets the layout, rebuilds the catalog (system administrators), changes the colour mode (light, dark
or the system's) and the header's skin, and opens a new issue for this repository.

When the Live Scalpel app is installed too, system administrators get a **Trace in Scalpel** link on each operation,
with its path and method filled in.

## The classic UI

Atlassian's original page, kept as it was apart from fixes. Its sidebar lists the REST resources of the product and
its apps from their WADL documents; **Show only public APIs**, on by default, limits it to public APIs, and **Send**
runs the request as the logged-in user. Where it cannot read a module, the sidebar links to that module in the UI.

## Settings

JVM system properties, set when the product starts:

| Property | Effect |
|---|---|
| `-Drest.api.browser.decompile=false` | Turns decompilation off for everyone. |
| `-Drest.api.browser.anonymous=true` | Lets users who are not logged in open the classic UI, so anyone who can reach the product can. The UI ignores it: it lists every endpoint and app, so it always needs a licensed user. |
| `-Drest.api.browser.log.file=<path>` | The application log the Log tab reads, when it is not in the product's usual place. |
