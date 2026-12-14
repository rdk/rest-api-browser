<h1 align="center">REST API Browser</h1>

<p align="center">
  Browse and call the REST API of an Atlassian Data Center instance, and see the code behind it.
</p>

<p align="center">
  <a href="https://github.com/rdk/rest-api-browser/releases/latest"><img src="https://img.shields.io/github/v/release/rdk/rest-api-browser?label=release" alt="Latest release" /></a>
  <a href="https://github.com/rdk/rest-api-browser/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/rdk/rest-api-browser/build.yml?branch=master&label=build" alt="Build status" /></a>
  <a href="#compatibility"><img src="https://img.shields.io/badge/Jira-11%20%7C%2012-0052CC?logo=jira&logoColor=white" alt="Jira 11 and 12" /></a>
  <a href="#compatibility"><img src="https://img.shields.io/badge/Confluence-10%20%7C%2011-0052CC?logo=confluence&logoColor=white" alt="Confluence 10 and 11" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue" alt="License: Apache 2.0" /></a>
</p>

> [!NOTE]
> An unofficial, maintained fork of Atlassian's archived REST API Browser, for Jira 11 and 12, Confluence 10 and 11 and
> the other Data Center products of Platforms 8 and 9. See [About this fork](#about-this-fork).

REST API Browser is an app for **Atlassian Data Center** products: Jira, Confluence, Bitbucket, Bamboo and Crowd. It
lists the REST endpoints of the instance it is installed in, documented or not: the product's own, those of its
bundled apps and those of the apps you added. For each one you can read its parameters, send a request with your own
session and inspect the answer, without leaving the browser.

The list is built from the running product rather than from documentation, so it matches the version and the apps
you have. System administrators can also open the Java code behind an endpoint in a built-in decompiler, and scripts
and AI agents can read the same information through a REST API and a read-only MCP server.

It is meant for administrators, app developers and support engineers. It does not run on Atlassian Cloud, whose APIs
are documented on [developer.atlassian.com](https://developer.atlassian.com).

## Screenshots

<p align="center">
  <img src="docs/images/new-ui.png" width="760" alt="The UI on Jira 11: the product's REST operations grouped by module on the left; on the right an operation's form, Send under its URL, and below it the response's tabs with its JSON reply" /><br />
  <sub>The UI on Jira 11: the instance's REST operations grouped by module, an operation's form and, below it, the answer to the request.</sub>
</p>

<p align="center">
  <img src="docs/images/decompiler.png" width="760" alt="Tabbed Java decompiler window in REST API Browser 4.7.3 on Jira 11: Vineflower 1.12.0, method outline with REST verb badges, clickable class references and inline REST endpoint links" /><br />
  <sub>The decompiler window (system administrators): the class behind an endpoint, its methods with their REST verbs, and class names that open their own source.</sub>
</p>

## What it offers

- **The instance's REST API.** Operations grouped by module, with search and filters by method, origin (product,
  bundled app, installed app), access and deprecation. Each one shows the access its code declares (anonymous,
  licensed user, administrator, system administrator), whether it is public API of the product, and the
  documentation its code carries.
- **Requests from the browser.** A form for the operation's path, query and form parameters, headers, file uploads and
  JSON body. The request runs as you: the app adds no permissions.
- **Answers you can work with.** Formatted JSON whose `/rest/...` links open the matching operation, the raw text,
  headers, timings and the cluster node that answered, and a history of your requests.
- **Export.** The request as curl, HTTPie, PowerShell, Python or `fetch`; the whole exchange as HAR, HTTP text,
  Markdown or JSON; a link to an operation; an OpenAPI 3.1 document of any module.
- **The code behind an endpoint** (system administrators only). The Java class and method that handle it, their app
  and OSGi bundle, and the servlet filters the request passes. A built-in decompiler (Vineflower, CFR) opens the
  classes of the product and its apps, with an outline, implementations, callers and a text search in the compiled
  code. A Log tab shows the application log lines a request wrote.
- **An API for scripts and AI agents.** The same data over REST, `llms.txt` guides, OpenAPI 3.1, a read-only MCP
  server and a Python command-line client: see [Scripts and AI agents](#scripts-and-ai-agents).
- **The classic UI.** Atlassian's original page is still included, at its old address.

The [user guide](docs/USER-GUIDE.md) has the details.

## Compatibility

| Product | This fork (latest release) | Atlassian's 3.2.8 |
|---|---|---|
| Jira | 11.x and 12.x, tested on 11.3.13 and 12.0.0 | 9.4 – 10.x |
| Confluence | 10.x and 11.x, tested on 10.2.20 and 11.1.0 | 7.19 – 9.x |
| Bitbucket | 10.x and 11.x, untested | 8.9 – 9.x |
| Bamboo | 12.x and 13.x, untested | 9.2 – 10.x |
| Crowd | 7.x and 8.x, untested | 6.x |
| Fisheye / Crucible | not supported | 4.8 |

- One jar serves the products of Platform 8 (Java 21) and Platform 9 (Java 25). The untested products are built on the
  same platforms as the tested ones, so it should run on them too.
- On Confluence 10 and 11 the classic UI cannot read some REST modules, the core `/rest/api` among them. The main UI
  is not affected.
- For older product versions there is Atlassian's 3.2.8, its last release.

Notes per product and version, and what was tested: [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Install

1. Download `rest-api-browser-<version>.jar` from [Releases](https://github.com/rdk/rest-api-browser/releases).
2. In the product, open **Manage apps → Upload app** and upload it. Products disable uploads by default: start the
   product with `-Dupm.plugin.upload.enabled=true` to allow them.

The app keeps Atlassian's plugin key, so it replaces Atlassian's REST API Browser where that is installed. To build
the jar yourself, run `mvn -B package` with JDK 21 and Maven 3.9 ([docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)).

## Use

**REST API Browser** in the product's administration menu opens a start page with a button for the UI and the
addresses and configuration for agents. The pages, after the product's base URL:

| Page | Address | Who can open it |
|---|---|---|
| Start page | `/plugins/servlet/rest-api-browser/admin` | administrators |
| UI | `/plugins/servlet/rest-api-browser` | users with a product license |
| Classic UI | `/plugins/servlet/restbrowser` | users with a product license |

Every licensed user sees the list of endpoints; what a request returns depends on that user's permissions. The Java
view, the decompiler and the Log tab need a system administrator, and `-Drest.api.browser.decompile=false` turns
decompilation off for everyone.

## Scripts and AI agents

The app serves what the UI shows as an API under `/rest/restbrowser/1`, for a session cookie, Basic auth or a
Personal Access Token:

- Guides for agents at `/plugins/servlet/rest-api-browser/llms.txt` and `llms-full.txt`, and an OpenAPI 3.1 document
  at `/rest/restbrowser/1/openapi.json`.
- A read-only [MCP](https://modelcontextprotocol.io) server at `/rest/restbrowser/1/mcp`. Licensed users get the
  catalog tools (search the operations, match a URL, summarize the catalog, export OpenAPI); system administrators
  also get the code tools (classes, decompiled source, callers, apps, servlet filters, the environment).
- [`client/rab.py`](client/rab.py), a command-line client in one file for Python 3.9+ without dependencies, also
  attached to each release.

```json
{
  "mcpServers": {
    "rest-api-browser": {
      "url": "https://your-instance/rest/restbrowser/1/mcp",
      "headers": { "Authorization": "Bearer <PERSONAL_ACCESS_TOKEN>" }
    }
  }
}
```

Reference: [docs/AGENT-API.md](docs/AGENT-API.md). How to investigate an instance with it:
[docs/AGENT-PLAYBOOK.md](docs/AGENT-PLAYBOOK.md).

## About this fork

Atlassian archived [its repository](https://bitbucket.org/atlassian/rest-api-browser) at 4.0.0, a milestone for
Platform 8 that was never released. Its last release, 3.2.8 (July 2024), is for the products of Platform 7. This fork
starts from that 4.0.0:

- It builds against the released Platform 8 and is tested on Jira 11 and 12 and Confluence 10 and 11, clusters of
  Jira 11 and Confluence 10 included.
- It adds the current UI (4.2.0), the code view with its decompiler (4.3.0), the API for agents with the MCP server,
  and fixes for the classic UI on these products.
- It keeps Atlassian's plugin key and the Apache License 2.0.
- It is not an Atlassian product, and Atlassian does not support it. Problems and questions go to this repository's
  [issues](https://github.com/rdk/rest-api-browser/issues).

## Documentation

| Document | What it covers |
|---|---|
| [User guide](docs/USER-GUIDE.md) | The UI in detail, who can do what, links to share, settings, the classic UI |
| [Compatibility](docs/COMPATIBILITY.md) | Products, platforms and versions, with the notes for each |
| [Agent API](docs/AGENT-API.md) and [playbook](docs/AGENT-PLAYBOOK.md) | The REST endpoints, the MCP server and how an agent uses them |
| [Development](docs/DEVELOPMENT.md) | Building, testing and releasing |
| [Architecture](docs/ARCHITECTURE.md) and [guidelines](docs/GUIDELINES.md) | Where the code is and the rules for changing it |
| [TODO](TODO.md) | Open work and known limitations |

All documents are listed in [docs/README.md](docs/README.md).

## License

Apache License 2.0, see [LICENSE](LICENSE). The original code is © Atlassian.
