# Development

Building, testing and releasing the app. Where the code is: [ARCHITECTURE.md](ARCHITECTURE.md); the rules for changing
it: [GUIDELINES.md](GUIDELINES.md).

## Build

Needs JDK 21 and Maven 3.9. `pom.xml` declares Atlassian's public Maven repository, where the dependencies are. The
first build also needs network access: the frontend-maven-plugin downloads Node 24 into `target/` and the npm packages
of the UI.

```bash
mvn -B clean package        # target/rest-api-browser-<version>.jar, with all unit tests
mvn -B package -Pfast       # the jar alone, for a quick local deploy: no npm ci, no tests (needs node_modules)
```

The UI's TypeScript sources are in `src/main/frontend` (`npm test` and `npm run build` there); the build puts its
bundle into the jar.

## Tests

Run the layer you changed; the full build runs the Java and the UI's unit tests.

| Layer | Command | Time |
|---|---|---|
| Java unit tests | `mvn -q -B test-compile -Dskip.npm -Dskip.installnodenpm && mvn -q -B surefire:test` | ~7 s |
| UI: lint, types, Vitest (`src/main/frontend`) | `npm run lint:all && npx tsc --noEmit -p . && npx vitest run` | ~3 s |
| Python client | `python -B -m unittest discover -s client -v` | ~2 s |
| The built UI in a browser, without a product (`src/test/product`) | `npm run typecheck && npm run test:mock` | ~20 s |
| In a real Jira or Confluence | `src/test/product/check.sh [confluence\|--matrix]` | ~1 min |

- The browser tests without a product load the built UI against a mock of the server
  ([src/test/harness/](../src/test/harness/index.html), [e2e-mock/](../src/test/product/e2e-mock/harness.spec.ts)).
- The real-product checks start a local Jira or Confluence with the Atlassian Plugin SDK, install the jar and run
  `smoke.py` and the Playwright suite: [src/test/product/README.md](../src/test/product/README.md). The same scripts
  check Jira 12 and Confluence 11 with `RAB_VERSION` and a JDK 25.
- Before writing Playwright tests: [PLAYWRIGHT-GUIDELINES.md](PLAYWRIGHT-GUIDELINES.md).

## Continuous integration and releases

- GitHub Actions builds every push and pull request that changes more than documentation: the unit tests, lint, the
  Python client's tests and the browser tests without a product.
- Pushing a tag that is the version in `pom.xml`, such as `4.7.3`, builds that jar and creates a draft release with
  it and `rab.py`. Check the jar, write the notes and publish the draft by hand.

## The classic UI's scripts

Outside dev mode the classic UI loads `src/main/resources/assets/rab/rest-api-browser.min.js`, a bundle of the scripts
listed in `Gruntfile.js` next to it. The Maven build does not regenerate it. After changing one of those scripts,
rebuild the bundle and commit the `.min.js` with it:

```bash
cd src/main/resources/assets/rab
npm ci && npx grunt
```

- The build tools are pinned (`package.json`, `package-lock.json`, uglify-js 3.19.3), so a rebuild gives the same
  bytes: CI rebuilds the bundle and fails when it differs from the committed one. Change those versions only together
  with a rebuilt bundle.
- In dev mode (`-Datlassian.dev.mode=true`, which the Atlassian Plugin SDK sets for the products it starts) the page
  loads the scripts one by one instead.
- `config.js` is not in the bundle: it loads before it, as a file of its own.
- Since 4.1.0 the bundle holds the same scripts as dev mode, including underscore and Atlassian's 2024 change to
  `process-wadl.js`. 4.0.5 and earlier ship a bundle built in 2020.

## Open work

[TODO.md](../TODO.md) is the short list; each item has its own file in [todo/](todo/), and
[todo/README.md](todo/README.md) has the conventions.
