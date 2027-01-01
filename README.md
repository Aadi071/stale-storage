# stale-storage

Test your new version with the browser data that returning users already have.

Your tests start with an empty browser. Your users do not: they have carts, settings and drafts that older versions saved. When the format changes, the new version can crash for them only, and somebody writes "it works after I clear the cache".

```
$ npx stale-storage check

Data from v2.0.0   ok
Data from v1.0.0   FAILED
  /cart       TypeError: Cannot read properties of undefined (reading 'map')
              Works with an empty browser and with new data, so old data is the likely cause
  /settings   Your check fails: expect(locator).toBeChecked() failed, Locator: getByLabel('Dark theme'), Expected: checked, Received: unchecked
              The same check passes with new data, so old data is the likely cause
  Changed since v1.0.0: localStorage "cart" was a list, is now an object
                        localStorage "settings", at "theme", is new
                        localStorage "settings", at "dark", is not saved anymore

New data           ok
Empty browser      ok

This version fails with the data of 1 of 2 older versions.
```

## Use it

You need Node 22.12 or newer, and [Playwright](https://playwright.dev) 1.51 or newer in your project:

```sh
npm install -D @playwright/test
npx playwright install chromium
```

Write `stale-storage.config.json`:

```json
{
  "start": "npm run preview",
  "baseUrl": "http://localhost:4173",
  "seed": "tests/seed.ts",
  "pages": ["/", "/cart", "/settings"]
}
```

The **seed script** uses your app like a customer does, so that there is something to save. A Playwright test that you already have is a good start:

```ts
import type { Page } from "@playwright/test";

export default async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add to cart" }).first().click();
  await page.goto("/settings");
  await page.getByLabel("Dark theme").check();
};
```

**Once per release**, save what the app has stored, and commit the file:

```sh
npx stale-storage save          # the version in package.json, into snapshots/v1.2.0.json
```

**On each pull request**, open the new version with all saved data:

```sh
npx stale-storage check
```

While you work on one old version, check only the snapshots you need by naming them:

```sh
npx stale-storage check v1.2.0
npx stale-storage check v1.2.0 v1.3.0
```

The report then says that only some snapshots were checked. A name with no snapshot stops the check with exit code 2, and the message lists the snapshots that exist.

To look at a problem yourself, open the app with old data:

```sh
npx stale-storage open v1.2.0 /cart
```

### Start with versions that are already released

If your old versions have a git tag and can still be built, you do not have to wait for the next releases:

```sh
npx stale-storage save --tag v1.0.0 --tag v1.1.0
```

This puts the files of the tag into a temporary folder, runs `prepare` there (such as `"npm ci && npm run build"`), and then `start`. Your own folder stays as it is. The seed script is the one of today, so it has to fit the old version too.

### Check more than errors

A page can open without an error and still have lost the cart. Set `"checks": "tests/checks.ts"`, with a function for each page that needs it:

```ts
import { expect, type Page } from "@playwright/test";

export default {
  "/cart": async (page: Page) => {
    await expect(page.getByRole("listitem")).toHaveCount(2);
  },
};
```

Each check also runs with new data from the seed script. When it fails there too, old data is not blamed.

### In GitHub Actions

```yaml
name: Old browser data
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  stale-storage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npm run build
      - run: npx playwright install --with-deps chromium
      - run: npx stale-storage check --format github
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

One comment is kept up to date, and none is made when nothing is wrong. Pull requests from forks may not write comments, so for those the result is in the job summary only. Use the `pull_request` trigger; `pull_request_target` is refused.

## What it does

Every page is opened in a new browser, with the data of each old version, with new data from the seed script, and with an empty browser.

| Empty browser and new data | Old data | Result |
|---|---|---|
| work | works | `ok` |
| work | fails, twice | `FAILED`: old data is the likely cause |
| one of them fails too | fails | `could not check`: old data is not blamed |

A page fails when it does not load, throws an error that nobody caught, hangs, shows nothing, or when your own check fails. An error in the console, or a page that never finishes loading, only counts when it comes with old data alone.

The exit code is 0 when there is no problem with old data, 1 when a page fails with old data only, and 2 when something could not be checked. JSON output follows [`schema/report.schema.json`](schema/report.schema.json).

| Option | Meaning |
|---|---|
| `-c, --config` | Another config file |
| `--base-url`, `--start`, `--seed` | Use this instead of the setting |
| `--tag` | For `save`: an older version, from its git tag. Can be given several times |
| `--force` | For `save`: replace a snapshot that is there |
| `--allow-host` | Also use this host, such as a test server |
| `-f, --format` | For `check`: `text`, `json`, or `github` (job summary and pull request comment) |
| names after `check` | Check only these snapshots, such as `npx stale-storage check v1.2.0 v1.3.0` |
| `--headed` | Show the browser |

## Config

| Setting | Meaning |
|---|---|
| `baseUrl` | Such as `http://localhost:4173` |
| `start` | The command that starts the app. Without it, the app has to be running |
| `prepare` | What to run in an old version before it starts. Only for `save --tag` |
| `seed` | A module that uses the app |
| `login` | A module that signs in, before the seed script and before each page |
| `checks` | A module with your own checks |
| `pages` | The pages to open. Default: `["/"]` |
| `folder` | Where the snapshots are. Default: `snapshots` |
| `keep` | How many snapshots are enough. The report names older ones that you can delete. Default: 5 |
| `clock` | The date that the browser shows: a fixed one, or `"saved"` for the day of the snapshot. For data that expires |
| `secrets`, `notSecrets` | Names that must not get into a snapshot, and names that look like a login but are not |
| `ignoreErrors` | Errors that contain one of these texts do not count |
| `hints` | [Hints for more storage libraries](docs/hints.md). Zustand and Redux Persist are built in |
| `browser` | `chromium` (default), `chrome` or `msedge` |
| `timeout` | How long to wait for a page, in milliseconds. Default: 15000 |
| `startTimeout` | How long the app may take to start, in milliseconds. Default: 60000 |

## Safety

- **Use a test account.** A snapshot has everything that the app stored, and it is kept in git. Look through it before you commit it.
- Cookies are never saved. Tokens, passwords and other values that look like a login are taken out, also inside of JSON and in copies under another name. `save` lists what it took out. It goes by names and by known forms, so a secret with a harmless name can be missed: name it in `secrets`.
- The seed script really uses your app. Only `localhost`, `127.x.x.x`, `0.0.0.0` and `[::1]` are allowed, unless you name another host with `--allow-host`.

## Limits

- It finds what your pages and checks show. A setting that is silently lost needs a check.
- localStorage and IndexedDB only. sessionStorage ends with the tab, so returning users do not have it. Cookies, service workers and the browser cache are not covered.
- Playwright cannot save some values, such as a Blob or a CryptoKey. Those records are left out, and `save` names them.
- The page has to show that it is loading, with `aria-busy`, a progress bar or a text such as "Loading…". Otherwise it counts as finished when nothing has moved for a second.
- It does not check an older version with newer data, and it does not write migrations.
- Only browsers that are built on Chromium.

## Other tools

Playwright can save and load browser data by itself, with [`storageState`](https://playwright.dev/docs/api/class-browsercontext#browser-context-storage-state), and stale-storage uses that. It adds one file per release, taking out logins, and the comparison that tells old data from other mistakes.

[chaosbringer](https://github.com/mizchi/chaosbringer) crawls an app and can wipe or change stored data on the way. Use it to see whether the app survives broken data. stale-storage uses data that your older versions really made.

## Try it on the sample app

[`sample-app`](sample-app/server.mjs) is a small shop in three versions. The third one no longer understands what the first one saved:

```sh
git clone https://github.com/Aadi071/stale-storage && cd stale-storage
npm ci && npx playwright install chromium
npm run sample
```

## Contributing

Bug reports, ideas and hints are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
