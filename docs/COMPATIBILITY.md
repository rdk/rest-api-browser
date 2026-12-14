# Compatibility

Which release runs on which product, and what to know about each. The short version: on the products in the first
column of the table, install the latest release of this fork.

| Product | This fork (latest release) | Atlassian's 3.2.8 |
|---|---|---|
| Jira | 11.x and 12.x, tested on 11.3.13 and 12.0.0 | 9.4 – 10.x |
| Confluence | 10.x and 11.x, tested on 10.2.20 and 11.1.0 | 7.19 – 9.x |
| Bitbucket | 10.x and 11.x, untested | 8.9 – 9.x |
| Bamboo | 12.x and 13.x, untested | 9.2 – 10.x |
| Crowd | 7.x and 8.x, untested | 6.x |
| Fisheye / Crucible | not supported | 4.8 |

Atlassian Cloud is not supported: Cloud apps are built differently.

## Platforms

Data Center products are built on a shared Atlassian platform, and the app depends on the platform more than on the
product:

| Platform | Stack | Products |
|---|---|---|
| [Platform 8](https://developer.atlassian.com/platform/marketplace/dc-apps-platform-8) | Spring 6, Jakarta EE 10, Java 21 | Jira 11, Confluence 10, Bitbucket 10, Bamboo 12, Crowd 7 |
| Platform 9 | Spring 7, Jakarta EE 11, Java 25 | Jira 12, Confluence 11, Bitbucket 11, Bamboo 13, Crowd 8 |

- **One jar runs on both.** It is built against Platform 8 for Java 21, and its OSGi imports carry no version ranges.
- **Untested products** are built on the same platforms as the tested Jira and Confluence versions, so the app should
  run on them too. Nobody has checked it there yet: reports are welcome.
- **Fisheye and Crucible** were not moved to either platform.

## What was tested

Releases are checked on a local Jira 11.3.13 and Confluence 10.2.20, and since 4.7.2 on Jira 12.0.0 and Confluence
11.1.0 as well, with the scripts in [src/test/product/](../src/test/product/README.md). Its *Last verified* section
has the results, and each release's notes say what that release was checked on. Releases are also run on clusters of
Jira 11 and Confluence 10.

## Jira 11 and 12

No known problems. Jira 11 starts a REST module only on the first request to it, so right after a start the list shows
most modules as *not started*: see [Modules that have not started](USER-GUIDE.md#modules-that-have-not-started).

## Confluence 10

- **Needs 4.1.1 or later.** 4.0.5 and 4.1.0 answer 500 there.
- **The classic UI cannot read 26 REST modules**, the core `/rest/api` among them. Confluence 10.2.20 does not ship
  JAXB's `txw2`, so these modules cannot render the WADL documents the classic UI reads, and fail with 500. The main
  UI does not use WADL and lists them. Since 4.4.0 the classic UI's sidebar shows the modules it could not read, with
  a link to each in the main UI.
- **To get the classic UI's full list back**, copy `txw2-4.0.5.jar` (`org.glassfish.jaxb:txw2:4.0.5` on Maven Central)
  into `confluence/WEB-INF/lib` and restart. Atlassian does not support this change.
- Like Jira 11, it starts REST modules on their first request.

## Confluence 11

- **Use 4.7.3 or later for the classic UI.** Confluence 11 sends a Content Security Policy that blocks inline scripts
  and `eval`. Before 4.7.2 the classic UI lists nothing there. In 4.7.2 it works, but shows text that should stay
  hidden ("Wait...", "Link to filtered results"). 4.7.3 fixes both.
- The main UI is not affected.
- Confluence 11.1.0 lacks `txw2` too, with the same effect on the classic UI as on Confluence 10.

## Content Security Policy

Confluence 11 enforces a policy; Confluence 10 and Jira 12 send one that only reports. Since 4.7.3 the app's pages
break neither: no inline script, and the classic UI's AngularJS runs in its CSP mode. With earlier releases the
classic UI causes reports to the product under the policies that only report.

## Clusters

The app runs on Data Center clusters. Each node builds its own list of operations, and the UI shows which node
answered. One known limitation: the Log tab reads the log of the node that served the request, so a client that is
not held to one node may get no lines ([details](todo/cluster-request-log.md)).

## Atlassian's REST API Browser

- **This fork replaces it.** Both use the same plugin key, so installing one replaces the other; they cannot run side
  by side.
- **3.2.8** (July 2024) is Atlassian's last release. It is in Atlassian's Maven repository but no longer on the
  Marketplace.
- **Its range in the table** starts at the oldest versions its build declares as supported and ends at the Platform 7
  versions, which Atlassian's archived repository assigns to its `3.2.x` branch.
- Atlassian never released a final 4.0.0, the version this fork is based on: see
  [About this fork](../README.md#about-this-fork).
